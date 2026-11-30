import { applyStoreEvent, startPlan, type Plan, type StoreEvent } from "./plans";

/**
 * Brings a stored plan in line with what Apple says about the subscription
 * right now. Pure: no database, no network.
 *
 * Notifications are only a reason to look; the state always comes from
 * Apple's own answer (appStoreApi.ts). So this works from a snapshot, not
 * from a stream of events: it derives the store events that take the plan
 * from where it is to where Apple says it is, and plans.ts applies them.
 * Running it twice with the same snapshot changes nothing the second time.
 */

/** Apple's subscription status codes (App Store Server API `status`). */
export const APPLE_STATUS = { active: 1, expired: 2, billingRetry: 3, grace: 4, revoked: 5 } as const;
export type AppleStatus = (typeof APPLE_STATUS)[keyof typeof APPLE_STATUS];

export interface SubscriptionSnapshot {
  readonly status: AppleStatus;
  /** Our product id (not Apple's) of the latest transaction. */
  readonly productId: string;
  /** When the latest transaction was bought (a renewal's own date). */
  readonly purchasedAt: Date;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
  readonly autoRenew: boolean;
  /** Our id of the product the next renewal will charge for, when Apple says. */
  readonly renewalProductId: string | null;
  readonly graceEndsAt: Date | null;
}

/** Bigger number, bigger tier (`products.tier_rank`). */
export type TierRanks = ReadonlyMap<string, number>;

function apply(plan: Plan, events: readonly StoreEvent[]): Plan {
  return events.reduce(applyStoreEvent, plan);
}

function isPaying(snapshot: SubscriptionSnapshot, now: Date): boolean {
  return (snapshot.status === APPLE_STATUS.active || snapshot.status === APPLE_STATUS.grace) && snapshot.expiresAt > now;
}

function whilePaid(plan: Plan, snapshot: SubscriptionSnapshot, ranks: TierRanks): Plan {
  let next = applyStoreEvent(plan, { kind: "renewed", periodEndsAt: snapshot.expiresAt, at: snapshot.purchasedAt });
  // The tier Apple charges for is the tier in force: an upgrade applies at
  // once, and a downgrade we never heard about must not keep the bigger cap.
  if (next.productId !== snapshot.productId) {
    next = applyStoreEvent(next, { kind: "upgraded", productId: snapshot.productId, at: snapshot.purchasedAt });
  }
  const renewal = snapshot.renewalProductId;
  if (renewal && renewal !== next.productId) {
    const isSmaller = (ranks.get(renewal) ?? Infinity) < (ranks.get(next.productId) ?? -Infinity);
    if (isSmaller && next.pendingProductId !== renewal) {
      next = applyStoreEvent(next, { kind: "downgrade_scheduled", productId: renewal, at: snapshot.purchasedAt });
    }
  } else if (next.pendingProductId !== null) {
    // The host took the downgrade back: "upgraded" to the same tier clears it.
    next = applyStoreEvent(next, { kind: "upgraded", productId: next.productId, at: snapshot.purchasedAt });
  }
  return applyStoreEvent(next, { kind: snapshot.autoRenew ? "auto_renew_on" : "auto_renew_off", at: snapshot.purchasedAt });
}

/**
 * The plan as it should be stored now: the same object when nothing changes,
 * a new plan when `current` is null and the host is paying, or null when
 * there is no plan and nothing to start one from.
 */
export function reconcilePlan(current: Plan | null, snapshot: SubscriptionSnapshot, ranks: TierRanks, now: Date): Plan | null {
  let plan = current;
  if (!plan) {
    // Never from an ended subscription: an old notice must not start hosting.
    if (!isPaying(snapshot, now)) return null;
    plan = startPlan(snapshot.productId, snapshot.purchasedAt, snapshot.expiresAt);
  } else if (plan.state === "revoked" && isPaying(snapshot, now)) {
    plan = applyStoreEvent(plan, {
      kind: "repurchased",
      productId: snapshot.productId,
      periodEndsAt: snapshot.expiresAt,
      at: snapshot.purchasedAt,
    });
  }
  switch (snapshot.status) {
    case APPLE_STATUS.active:
      return whilePaid(plan, snapshot, ranks);
    case APPLE_STATUS.grace:
      return applyStoreEvent(plan, { kind: "billing_failed", graceEndsAt: snapshot.graceEndsAt ?? snapshot.expiresAt, at: now });
    case APPLE_STATUS.billingRetry:
      // No grace (or it is over): straight to view-only.
      return apply(plan, [
        { kind: "billing_failed", graceEndsAt: now, at: now },
        { kind: "grace_expired", at: now },
      ]);
    case APPLE_STATUS.expired:
      // Apple's expiry date when it is the period we know; otherwise now, so
      // a plan whose own period is over still ends.
      return applyStoreEvent(plan, { kind: "expired", at: snapshot.expiresAt >= plan.periodEndsAt ? snapshot.expiresAt : now });
    case APPLE_STATUS.revoked:
      return applyStoreEvent(plan, { kind: "refunded", periodEndsAt: snapshot.expiresAt, at: snapshot.revokedAt ?? now });
    default: {
      const unhandled: never = snapshot.status;
      return unhandled;
    }
  }
}
