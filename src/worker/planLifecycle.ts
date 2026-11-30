import { AppStoreError, isAppStoreConfigured } from "./appStoreApi";
import { fromSqlTimestamp, sqlTimestamp } from "./events";
import { applyStoreEvent, overdueEvent, RENEWAL_LAG_DAYS, type Plan, type PlanState } from "./plans";
import { PlanConflictError, updatePlan } from "./plansRepo";
import { syncPurchase } from "./storeSync";
import type { Env } from "./types";

/**
 * The hourly upkeep of hosting plans, for what no notification will bring:
 *  1. a cancelled plan past its end lapses; a download window that is over
 *     ends the plan for good (`overdueEvent`), once Apple confirms nobody
 *     is paying for it;
 *  2. a plan Apple should have renewed or ended by now, with no word from
 *     Apple, is checked with Apple again;
 *  3. the events of a plan that ended for good are handed to the purge job.
 */

/** Plans settled per run: each is one small write. */
export const OVERDUE_PLANS_PER_RUN = 50;
/** Plans ended for good per run: each may cost two calls to Apple first. */
export const ENDED_PLANS_PER_RUN = 5;
/** Subscriptions asked about before one plan ends (a host rarely has more than one). */
const SUBSCRIPTIONS_CHECKED_PER_PLAN = 3;
/** Plans re-checked with Apple per run: each costs two calls to Apple. */
export const STALE_PLANS_PER_RUN = 5;
const DAY_MS = 86_400_000;
/** Handled notifications are kept this long (Apple retries for about three days). */
const NOTIFICATION_RETENTION_DAYS = 90;

interface PlanRow {
  id: string;
  user_id: string;
  state: PlanState;
  product_id: string;
  pending_product_id: string | null;
  started_at: string;
  test_window_ends_at: string;
  period_ends_at: string;
  grace_ends_at: string | null;
  readonly_until: string | null;
  version: number;
}

function toPlan(row: PlanRow): Plan {
  return {
    state: row.state,
    productId: row.product_id,
    pendingProductId: row.pending_product_id,
    startedAt: fromSqlTimestamp(row.started_at),
    testWindowEndsAt: fromSqlTimestamp(row.test_window_ends_at),
    periodEndsAt: fromSqlTimestamp(row.period_ends_at),
    graceEndsAt: row.grace_ends_at ? fromSqlTimestamp(row.grace_ends_at) : null,
    readonlyUntil: row.readonly_until ? fromSqlTimestamp(row.readonly_until) : null,
  };
}

const PLAN_COLUMNS = `id, user_id, state, product_id, pending_product_id, started_at, test_window_ends_at, period_ends_at,
              grace_ends_at, readonly_until, version`;

function logSkipped(event: string, error: unknown): void {
  console.error(JSON.stringify({ scope: "store", event, error: error instanceof Error ? error.name : "unknown" }));
}

/** Applies the overdue step to one stored plan. False when there was none, or it changed meanwhile. */
async function settle(db: D1Database, row: PlanRow, now: Date): Promise<boolean> {
  const plan = toPlan(row);
  const event = overdueEvent(plan, now);
  const next = event ? applyStoreEvent(plan, event) : plan;
  if (next === plan) return false;
  try {
    await updatePlan(db, { id: row.id, version: row.version, plan: next });
    return true;
  } catch (error) {
    // Changed meanwhile (a notification): whatever it became, the next run looks again.
    if (error instanceof PlanConflictError) return false;
    throw error;
  }
}

/**
 * Lapses cancelled plans whose period is over. Reversible (a renewal
 * brings the plan back), so the clock is enough. Returns how many changed.
 */
export async function settleOverduePlans(db: D1Database, now: Date = new Date()): Promise<number> {
  const { results } = await db
    .prepare(`SELECT ${PLAN_COLUMNS} FROM plans WHERE state = 'canceling' AND period_ends_at <= ?1 ORDER BY updated_at LIMIT ?2`)
    .bind(sqlTimestamp(now), OVERDUE_PLANS_PER_RUN)
    .all<PlanRow>();
  let settled = 0;
  for (const row of results) {
    try {
      if (await settle(db, row, now)) settled += 1;
    } catch (error) {
      // One unreadable row must not hold up the others, this run or the next.
      logSkipped("plan_settle_failed", error);
    }
  }
  return settled;
}

/**
 * Ends for good the plans whose download window is over. Their events are
 * deleted next, so the clock alone is not trusted: a plan that came from an
 * App Store subscription is checked with Apple first (the host may be
 * paying again and the notice was lost), and is left alone for this run
 * when Apple can't be asked. Returns how many ended.
 */
export async function purgeEndedPlans(env: Env, now: Date = new Date(), fetcher: typeof fetch = fetch): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT ${PLAN_COLUMNS} FROM plans
     WHERE state IN ('lapsed', 'revoked') AND readonly_until IS NOT NULL AND readonly_until <= ?1
     ORDER BY updated_at LIMIT ?2`
  )
    .bind(sqlTimestamp(now), ENDED_PLANS_PER_RUN)
    .all<PlanRow>();
  let purged = 0;
  for (const candidate of results) {
    try {
      // Every subscription the host ever had, the deciding one first: any
      // of them paying keeps the plan.
      const { results: subscriptions } = await env.DB.prepare(
        `SELECT original_transaction_id AS id FROM store_subscriptions WHERE user_id = ?
         ORDER BY drives_plan DESC, expires_at DESC LIMIT ?`
      )
        .bind(candidate.user_id, SUBSCRIPTIONS_CHECKED_PER_PLAN)
        .all<{ id: string }>();
      let row: PlanRow | null = candidate;
      if (subscriptions.length > 0) {
        if (!isAppStoreConfigured(env)) continue;
        for (const subscription of subscriptions) await syncPurchase(env.DB, env, subscription.id, null, now, fetcher);
        row = await env.DB.prepare(`SELECT ${PLAN_COLUMNS} FROM plans WHERE id = ?`).bind(candidate.id).first<PlanRow>();
      }
      if (row && (await settle(env.DB, row, now))) purged += 1;
    } catch (error) {
      if (error instanceof AppStoreError) {
        console.warn(JSON.stringify({ scope: "store", event: "plan_purge_check_failed", reason: error.reason }));
        // Apple is down or the key is wrong: the rest would fail the same way.
        break;
      }
      logSkipped("plan_purge_failed", error);
    }
  }
  return purged;
}

/**
 * Hands the events of plans that ended for good to the purge job, by
 * dating their purge now. Only for hosts with no plan left: someone who
 * bought again before the purge keeps their events on the new plan.
 */
export async function releasePurgedPlanEvents(db: D1Database, now: Date = new Date()): Promise<number> {
  const at = sqlTimestamp(now);
  const result = await db
    .prepare(
      `UPDATE events SET purge_after = ?1
       WHERE kind IN ('main', 'test') AND archived_at IS NULL
         AND (purge_after IS NULL OR purge_after > ?1)
         AND owner_user_id IN (SELECT user_id FROM plans WHERE state = 'purged')
         AND owner_user_id NOT IN (SELECT user_id FROM plans WHERE state != 'purged')`
    )
    .bind(at)
    .run();
  return result.meta.changes;
}

/**
 * Asks Apple again about plans that look paid but whose period ended more
 * than the renewal lag ago: a notification was lost. Least recently asked
 * first; a plan Apple can't be asked about is tried again next run.
 */
export async function resyncStalePlans(env: Env, now: Date = new Date(), fetcher: typeof fetch = fetch): Promise<number> {
  if (!isAppStoreConfigured(env)) return 0;
  const cutoff = sqlTimestamp(new Date(now.getTime() - RENEWAL_LAG_DAYS * DAY_MS));
  const { results } = await env.DB.prepare(
    `SELECT s.original_transaction_id AS id FROM plans p
     JOIN store_subscriptions s ON s.user_id = p.user_id AND s.drives_plan = 1
     WHERE p.state IN ('active', 'grace', 'billing_retry') AND p.period_ends_at <= ?1
     ORDER BY s.updated_at LIMIT ?2`
  )
    .bind(cutoff, STALE_PLANS_PER_RUN)
    .all<{ id: string }>();
  let synced = 0;
  for (const { id } of results) {
    try {
      // Asked, whatever comes of it: to the back of the queue first, so a
      // plan that keeps failing or that Apple keeps calling paid can't hold
      // up the others.
      await env.DB.prepare("UPDATE store_subscriptions SET updated_at = ? WHERE original_transaction_id = ?")
        .bind(sqlTimestamp(now), id)
        .run();
      const outcome = await syncPurchase(env.DB, env, id, null, now, fetcher);
      if (outcome.result === "synced") synced += 1;
    } catch (error) {
      if (error instanceof AppStoreError) {
        console.warn(JSON.stringify({ scope: "store", event: "plan_resync_failed", reason: error.reason }));
        // Apple is down or the key is wrong: the rest would fail the same way.
        break;
      }
      logSkipped("plan_resync_skipped", error);
    }
  }
  return synced;
}

export async function pruneStoreNotifications(db: D1Database): Promise<void> {
  await db.prepare(`DELETE FROM store_notifications WHERE received_at < datetime('now', '-${NOTIFICATION_RETENTION_DAYS} days')`).run();
}

/**
 * Everything above. What needs no one else first; the purge and the
 * release of its events last, after Apple has had its say.
 */
export async function runPlanUpkeep(env: Env, now: Date = new Date()): Promise<void> {
  await settleOverduePlans(env.DB, now);
  await pruneStoreNotifications(env.DB);
  await resyncStalePlans(env, now);
  await purgeEndedPlans(env, now);
  await releasePurgedPlanEvents(env.DB, now);
}
