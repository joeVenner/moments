import { APP_BUNDLE_ID } from "./appleApp";
import { type AppleSubscription, type AppleTransaction, type AppStoreEnv, getSubscription, getTransaction } from "./appStoreApi";
import { sqlTimestamp } from "./events";
import { planAccess } from "./plans";
import { insertPlan, loadLivePlan, PlanConflictError, updatePlan } from "./plansRepo";
import { reconcilePlan, type SubscriptionSnapshot, type TierRanks } from "./storeReconcile";

/**
 * Brings our records in line with Apple's for one transaction. The app
 * reporting a purchase and an App Store notification both end here, so a
 * replay, a duplicate or two arriving at once all converge on what Apple
 * says now.
 */

export type SyncOutcome =
  /** Our records now match Apple's for this owner. */
  | { result: "synced"; userId: string }
  /** Apple knows no such transaction for this app (or sandbox purchases are refused). */
  | { result: "not_found" }
  /** Not one of our products. */
  | { result: "unknown_product" }
  /** The purchase carries no host we know: nothing is granted. */
  | { result: "unowned" }
  /** It belongs to another host than the one reporting it. */
  | { result: "not_yours" }
  /** An Extra event bought without a plan that can take it. */
  | { result: "plan_required"; userId: string };

interface ProductRow {
  id: string;
  kind: "subscription" | "consumable";
  tier_rank: number | null;
  app_store_product_id: string | null;
}

interface Catalog {
  /** Apple's product id -> our product. */
  byAppleId: Map<string, ProductRow>;
  ranks: TierRanks;
}

async function loadCatalog(db: D1Database): Promise<Catalog> {
  const { results } = await db.prepare("SELECT id, kind, tier_rank, app_store_product_id FROM products").all<ProductRow>();
  const byAppleId = new Map<string, ProductRow>();
  const ranks = new Map<string, number>();
  for (const row of results) {
    if (row.app_store_product_id) byAppleId.set(row.app_store_product_id, row);
    if (row.tier_rank !== null) ranks.set(row.id, row.tier_rank);
  }
  return { byAppleId, ranks };
}

/** The active host with this id, or null (the operator never owns a purchase). */
async function activeHost(db: D1Database, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const row = await db
    .prepare("SELECT id FROM users WHERE id = ? AND role = 'host' AND status = 'active'")
    .bind(userId)
    .first<{ id: string }>();
  return row?.id ?? null;
}

/**
 * Who a subscription belongs to: whoever was recorded first, else the host
 * the app attached to the purchase. A purchase with no host attached is
 * never handed to whoever asks: transaction ids are guessable numbers.
 */
async function subscriptionOwner(db: D1Database, transaction: AppleTransaction): Promise<string | null> {
  const recorded = await db
    .prepare("SELECT user_id FROM store_subscriptions WHERE original_transaction_id = ?")
    .bind(transaction.originalTransactionId)
    .first<{ user_id: string }>();
  return recorded?.user_id ?? (await activeHost(db, transaction.appAccountToken));
}

function snapshotOf(subscription: AppleSubscription, catalog: Catalog): SubscriptionSnapshot | null {
  const product = catalog.byAppleId.get(subscription.latest.appleProductId);
  if (!product || product.kind !== "subscription" || !subscription.latest.expiresAt) return null;
  const renewal = subscription.renewalAppleProductId ? catalog.byAppleId.get(subscription.renewalAppleProductId) : undefined;
  return {
    status: subscription.status,
    productId: product.id,
    purchasedAt: subscription.latest.purchasedAt,
    expiresAt: subscription.latest.expiresAt,
    revokedAt: subscription.latest.revokedAt,
    autoRenew: subscription.autoRenew,
    renewalProductId: renewal?.kind === "subscription" ? renewal.id : null,
    graceEndsAt: subscription.graceEndsAt,
  };
}

/**
 * Stores the plan the snapshot calls for. Two syncs at once (the app's
 * report and Apple's notification) can both try: the loser of an insert or
 * of a versioned update reads again and finds nothing left to do.
 */
async function storePlan(
  db: D1Database,
  userId: string,
  first: SubscriptionSnapshot,
  ranks: TierRanks,
  now: Date,
  refresh: () => Promise<SubscriptionSnapshot | null>
): Promise<void> {
  let snapshot = first;
  let isFresh = false;
  for (let attempt = 0; ; attempt++) {
    const stored = await loadLivePlan(db, userId);
    // Reviving a refunded plan is the one step a stale answer could get
    // wrong (a refund landing between our question and this write): ask
    // Apple once more before believing the host is paying again.
    if (stored?.plan.state === "revoked" && !isFresh) {
      const again = await refresh();
      if (!again) return;
      snapshot = again;
      isFresh = true;
    }
    const next = reconcilePlan(stored?.plan ?? null, snapshot, ranks, now);
    if (!next || next === stored?.plan) return;
    try {
      if (stored) await updatePlan(db, { ...stored, plan: next });
      else await insertPlan(db, userId, next);
      return;
    } catch (error) {
      const isRace = error instanceof PlanConflictError || /UNIQUE/i.test(String(error));
      if (!isRace || attempt >= 2) throw error;
    }
  }
}

async function syncSubscription(
  db: D1Database,
  env: AppStoreEnv,
  transaction: AppleTransaction,
  catalog: Catalog,
  claimant: string | null,
  now: Date,
  fetcher: typeof fetch
): Promise<SyncOutcome> {
  const owner = await subscriptionOwner(db, transaction);
  if (!owner) return { result: "unowned" };
  if (claimant && claimant !== owner) return { result: "not_yours" };
  // The transaction named in a notice can be an old one (an upgrade refunds
  // the tier it replaces): the subscription's own status decides.
  const subscription = await getSubscription(env, transaction.environment, transaction.originalTransactionId, now, fetcher);
  if (!subscription || subscription.latest.bundleId !== APP_BUNDLE_ID) return { result: "not_found" };
  const snapshot = snapshotOf(subscription, catalog);
  if (!snapshot) return { result: "unknown_product" };
  const id = transaction.originalTransactionId;
  const expiresAt = sqlTimestamp(snapshot.expiresAt);
  const at = sqlTimestamp(now);
  await db.batch([
    db
      .prepare(
        // Only for a host who still exists: an account deleted while Apple
        // was answering must not get its subscription row back.
        `INSERT INTO store_subscriptions (original_transaction_id, user_id, environment, product_id, status, expires_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE EXISTS (SELECT 1 FROM users WHERE id = ?2 AND role = 'host' AND status = 'active')
         ON CONFLICT (original_transaction_id) DO UPDATE SET
           product_id = excluded.product_id, status = excluded.status, expires_at = excluded.expires_at,
           updated_at = datetime('now')`
      )
      .bind(id, owner, transaction.environment, snapshot.productId, snapshot.status, expiresAt),
    // One subscription decides the plan. This one takes that place when the
    // host has none, or when it is paying and the current one no longer is;
    // a second subscription never overrides one that is still paying.
    db
      .prepare(
        `UPDATE store_subscriptions SET drives_plan = 0
         WHERE user_id = ?1 AND drives_plan = 1 AND original_transaction_id != ?2
           AND ?3 IN (1, 4) AND ?4 > ?5 AND NOT (status IN (1, 4) AND expires_at > ?5)`
      )
      .bind(owner, id, snapshot.status, expiresAt, at),
    db
      .prepare(
        `UPDATE store_subscriptions SET drives_plan = 1
         WHERE original_transaction_id = ?1
           AND NOT EXISTS (SELECT 1 FROM store_subscriptions WHERE user_id = ?2 AND drives_plan = 1)`
      )
      .bind(id, owner),
  ]);
  const drives = await db
    .prepare("SELECT drives_plan FROM store_subscriptions WHERE original_transaction_id = ?")
    .bind(id)
    .first<{ drives_plan: number }>();
  if (drives?.drives_plan === 1) {
    await storePlan(db, owner, snapshot, catalog.ranks, now, async () => {
      const again = await getSubscription(env, transaction.environment, id, now, fetcher);
      return again && again.latest.bundleId === APP_BUNDLE_ID ? snapshotOf(again, catalog) : null;
    });
    // The deciding subscription stopped paying. If the host holds another
    // one that still does (a second Apple ID, sandbox next to production),
    // it takes over now: otherwise the plan would end, and its photos with
    // it, while the host is paying.
    const isPaying = (snapshot.status === 1 || snapshot.status === 4) && snapshot.expiresAt > now;
    if (!isPaying) {
      const other = await db
        .prepare(
          `SELECT original_transaction_id AS id FROM store_subscriptions
           WHERE user_id = ?1 AND original_transaction_id != ?2 AND status IN (1, 4) AND expires_at > ?3
           ORDER BY expires_at DESC LIMIT 1`
        )
        .bind(owner, id, at)
        .first<{ id: string }>();
      // It becomes the driver in its own sync; if Apple says it isn't
      // paying either, its record says so afterwards and this ends here.
      if (other) await syncPurchase(db, env, other.id, null, now, fetcher);
    }
  }
  return { result: "synced", userId: owner };
}

/**
 * An Extra event: one more main event on the buyer's plan, once per
 * transaction. A refund takes it back while it is still unused; an event
 * already created with it stays (it ends with the plan like the others).
 */
async function syncExtraEvent(db: D1Database, transaction: AppleTransaction, claimant: string | null, now: Date): Promise<SyncOutcome> {
  const owner = await activeHost(db, transaction.appAccountToken);
  if (!owner) return { result: "unowned" };
  if (claimant && claimant !== owner) return { result: "not_yours" };
  if (transaction.revokedAt) {
    const removed = await db
      .prepare("DELETE FROM event_allowances WHERE transaction_id = ? AND consumed_event_id IS NULL")
      .bind(transaction.transactionId)
      .run();
    // Refunded after its event was created: the event stays. Logged so a
    // host who makes a habit of it can be found (ids only, nothing personal).
    if (removed.meta.changes === 0) {
      console.warn(JSON.stringify({ scope: "store", event: "extra_event_refund_kept", user_id: owner }));
    }
    return { result: "synced", userId: owner };
  }
  const stored = await loadLivePlan(db, owner);
  const alreadyGranted = await db
    .prepare("SELECT 1 AS found FROM event_allowances WHERE transaction_id = ?")
    .bind(transaction.transactionId)
    .first<{ found: number }>();
  if (alreadyGranted) return { result: "synced", userId: owner };
  if (!stored || !planAccess(stored.plan, now).hostCanEdit) return { result: "plan_required", userId: owner };
  // OR IGNORE: a second sync of the same purchase must not add a second event.
  await db
    .prepare("INSERT OR IGNORE INTO event_allowances (id, plan_id, kind, source, transaction_id) VALUES (?, ?, 'main', 'addon', ?)")
    .bind(crypto.randomUUID(), stored.id, transaction.transactionId)
    .run();
  return { result: "synced", userId: owner };
}

/**
 * Asks Apple about `transactionId` and stores what follows. `claimant` is
 * the signed-in host reporting it (null for a notification): a purchase
 * that isn't theirs changes nothing. Throws AppStoreError when Apple can't
 * be asked.
 */
export async function syncPurchase(
  db: D1Database,
  env: AppStoreEnv,
  transactionId: string,
  claimant: string | null,
  now: Date = new Date(),
  fetcher: typeof fetch = fetch
): Promise<SyncOutcome> {
  const transaction = await getTransaction(env, transactionId, now, fetcher);
  // Another app's transaction answers like one that doesn't exist.
  if (!transaction || transaction.bundleId !== APP_BUNDLE_ID) return { result: "not_found" };
  const catalog = await loadCatalog(db);
  const product = catalog.byAppleId.get(transaction.appleProductId);
  if (!product) return { result: "unknown_product" };
  if (product.kind === "subscription" && transaction.kind === "subscription") {
    return syncSubscription(db, env, transaction, catalog, claimant, now, fetcher);
  }
  if (product.kind === "consumable" && transaction.kind === "consumable") {
    return syncExtraEvent(db, transaction, claimant, now);
  }
  return { result: "unknown_product" };
}
