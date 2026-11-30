import { AppStoreError, isAppStoreConfigured } from "./appStoreApi";
import { fromSqlTimestamp, sqlTimestamp } from "./events";
import { applyStoreEvent, overdueEvent, RENEWAL_LAG_DAYS, type Plan, type PlanState } from "./plans";
import { PlanConflictError, updatePlan } from "./plansRepo";
import { syncPurchase } from "./storeSync";
import type { Env } from "./types";

/**
 * The hourly upkeep of hosting plans, for what no notification will bring:
 *  1. a cancelled plan past its end lapses; a download window that is over
 *     ends the plan for good (`overdueEvent`);
 *  2. a plan Apple should have renewed or ended by now, with no word from
 *     Apple, is checked with Apple again;
 *  3. the events of a plan that ended for good are handed to the purge job.
 */

/** Plans settled per run: each is one small write. */
export const OVERDUE_PLANS_PER_RUN = 50;
/** Plans re-checked with Apple per run: each costs two calls to Apple. */
export const STALE_PLANS_PER_RUN = 5;
const DAY_MS = 86_400_000;
/** Handled notifications are kept this long (Apple retries for about three days). */
const NOTIFICATION_RETENTION_DAYS = 90;

interface PlanRow {
  id: string;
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

/** Applies the overdue step to every plan that has one. Returns how many changed. */
export async function settleOverduePlans(db: D1Database, now: Date = new Date()): Promise<number> {
  const at = sqlTimestamp(now);
  const { results } = await db
    .prepare(
      `SELECT id, state, product_id, pending_product_id, started_at, test_window_ends_at, period_ends_at,
              grace_ends_at, readonly_until, version
       FROM plans
       WHERE (state = 'canceling' AND period_ends_at <= ?1)
          OR (state IN ('lapsed', 'revoked') AND readonly_until IS NOT NULL AND readonly_until <= ?1)
       ORDER BY updated_at LIMIT ?2`
    )
    .bind(at, OVERDUE_PLANS_PER_RUN)
    .all<PlanRow>();
  let settled = 0;
  for (const row of results) {
    const plan = toPlan(row);
    const event = overdueEvent(plan, now);
    const next = event ? applyStoreEvent(plan, event) : plan;
    if (next === plan) continue;
    try {
      await updatePlan(db, { id: row.id, version: row.version, plan: next });
      settled += 1;
    } catch (error) {
      // Changed meanwhile (a notification): whatever it became, the next run looks again.
      if (!(error instanceof PlanConflictError)) throw error;
    }
  }
  return settled;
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
      const outcome = await syncPurchase(env.DB, env, id, null, now, fetcher);
      if (outcome.result === "synced") synced += 1;
      // Asked, whatever the answer: to the back of the queue, so a plan
      // Apple keeps calling paid can't hold up the others.
      await env.DB.prepare("UPDATE store_subscriptions SET updated_at = ? WHERE original_transaction_id = ?")
        .bind(sqlTimestamp(now), id)
        .run();
    } catch (error) {
      if (!(error instanceof AppStoreError)) throw error;
      console.warn(JSON.stringify({ scope: "store", event: "plan_resync_failed", reason: error.reason }));
      // Apple is down or the key is wrong: the rest would fail the same way.
      break;
    }
  }
  return synced;
}

export async function pruneStoreNotifications(db: D1Database): Promise<void> {
  await db.prepare(`DELETE FROM store_notifications WHERE received_at < datetime('now', '-${NOTIFICATION_RETENTION_DAYS} days')`).run();
}

/**
 * Everything above. Our own bookkeeping first, in the order that lets one
 * run finish what it started; Apple last, so an outage there holds up
 * nothing else.
 */
export async function runPlanUpkeep(env: Env, now: Date = new Date()): Promise<void> {
  await settleOverduePlans(env.DB, now);
  await releasePurgedPlanEvents(env.DB, now);
  await pruneStoreNotifications(env.DB);
  await resyncStalePlans(env, now);
}
