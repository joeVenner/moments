import { describe, expect, it } from "vitest";
import { applyStoreEvent, planAccess, startPlan, type Plan } from "./plans";
import { APPLE_STATUS, reconcilePlan, type SubscriptionSnapshot } from "./storeReconcile";

const RANKS = new Map([
  ["host_50", 1],
  ["host_150", 2],
  ["host_300", 3],
  ["host_600", 4],
]);
const bought = new Date("2026-11-20T10:00:00Z");
const periodEnd = new Date("2026-12-20T10:00:00Z");
const nextPeriodEnd = new Date("2027-01-20T10:00:00Z");
const now = new Date("2026-11-25T12:00:00Z");

function snapshot(extra: Partial<SubscriptionSnapshot> = {}): SubscriptionSnapshot {
  return {
    status: APPLE_STATUS.active,
    productId: "host_150",
    purchasedAt: bought,
    expiresAt: periodEnd,
    revokedAt: null,
    autoRenew: true,
    renewalProductId: "host_150",
    graceEndsAt: null,
    ...extra,
  };
}

const active = () => startPlan("host_150", bought, periodEnd);
const reconcile = (plan: Plan | null, extra: Partial<SubscriptionSnapshot> = {}, at = now) =>
  reconcilePlan(plan, snapshot(extra), RANKS, at);

describe("reconcilePlan", () => {
  it("starts a plan from a paying subscription, dated by Apple's purchase", () => {
    expect(reconcile(null)).toEqual(active());
    expect(reconcile(null, { status: APPLE_STATUS.grace, graceEndsAt: new Date("2026-12-05T10:00:00Z") })).toMatchObject({
      state: "grace",
      productId: "host_150",
    });
  });

  it.each([
    ["expired", { status: APPLE_STATUS.expired }],
    ["revoked", { status: APPLE_STATUS.revoked }],
    ["in billing retry", { status: APPLE_STATUS.billingRetry }],
    ["active but already past its end", { expiresAt: new Date("2026-11-21T10:00:00Z") }],
  ])("never starts a plan from a subscription that is %s", (_name, extra) => {
    expect(reconcile(null, extra)).toBeNull();
  });

  it("changes nothing when the plan already matches (the same object comes back)", () => {
    const plan = active();
    expect(reconcile(plan)).toBe(plan);
    const again = reconcile(reconcile(plan, { expiresAt: nextPeriodEnd, purchasedAt: periodEnd }), { expiresAt: nextPeriodEnd, purchasedAt: periodEnd });
    expect(reconcile(again, { expiresAt: nextPeriodEnd, purchasedAt: periodEnd })).toBe(again);
  });

  it("extends the period on a renewal and ignores an older period", () => {
    const renewed = reconcile(active(), { expiresAt: nextPeriodEnd, purchasedAt: periodEnd });
    expect(renewed).toMatchObject({ state: "active", periodEndsAt: nextPeriodEnd });
    expect(reconcile(renewed, { expiresAt: periodEnd })).toBe(renewed);
  });

  it("applies an upgrade at once", () => {
    expect(reconcile(active(), { productId: "host_600", renewalProductId: "host_600" })).toMatchObject({
      state: "active",
      productId: "host_600",
      pendingProductId: null,
    });
  });

  it("schedules a downgrade for the renewal, then applies it there", () => {
    const scheduled = reconcile(active(), { renewalProductId: "host_50" });
    expect(scheduled).toMatchObject({ productId: "host_150", pendingProductId: "host_50" });
    expect(reconcile(scheduled, { renewalProductId: "host_50" })).toBe(scheduled);
    const after = reconcile(scheduled, { productId: "host_50", renewalProductId: "host_50", expiresAt: nextPeriodEnd, purchasedAt: periodEnd });
    expect(after).toMatchObject({ productId: "host_50", pendingProductId: null, periodEndsAt: nextPeriodEnd });
  });

  it("drops to the smaller tier even when the downgrade was never heard about", () => {
    const after = reconcile(active(), { productId: "host_50", renewalProductId: "host_50", expiresAt: nextPeriodEnd, purchasedAt: periodEnd });
    expect(after).toMatchObject({ state: "active", productId: "host_50", pendingProductId: null });
  });

  it("clears a downgrade the host took back", () => {
    const scheduled = reconcile(active(), { renewalProductId: "host_50" });
    expect(reconcile(scheduled)).toMatchObject({ productId: "host_150", pendingProductId: null });
  });

  it("never treats an unknown renewal product as a downgrade", () => {
    const plan = active();
    expect(reconcile(plan, { renewalProductId: "mystery" })).toBe(plan);
  });

  it("follows auto-renew off and on", () => {
    const canceling = reconcile(active(), { autoRenew: false });
    expect(canceling?.state).toBe("canceling");
    expect(reconcile(canceling, { autoRenew: false })).toBe(canceling);
    expect(reconcile(canceling)?.state).toBe("active");
  });

  it("gives grace while Apple does, then view-only in billing retry", () => {
    const graceEndsAt = new Date("2026-12-28T10:00:00Z");
    const late = new Date("2026-12-21T00:00:00Z");
    const inGrace = reconcile(active(), { status: APPLE_STATUS.grace, graceEndsAt }, late);
    expect(inGrace).toMatchObject({ state: "grace", graceEndsAt });
    const retry = reconcile(inGrace, { status: APPLE_STATUS.billingRetry }, late);
    expect(retry?.state).toBe("billing_retry");
    expect(planAccess(retry as Plan, late).guestsCanShare).toBe(false);
  });

  it("goes from active straight to billing retry when there is no grace", () => {
    const retry = reconcile(active(), { status: APPLE_STATUS.billingRetry }, new Date("2026-12-21T00:00:00Z"));
    expect(retry).toMatchObject({ state: "billing_retry", graceEndsAt: null });
  });

  it("recovers from grace and billing retry when the payment goes through", () => {
    const retry = reconcile(active(), { status: APPLE_STATUS.billingRetry }, new Date("2026-12-21T00:00:00Z"));
    const paid = reconcile(retry, { expiresAt: nextPeriodEnd, purchasedAt: new Date("2026-12-22T00:00:00Z") }, new Date("2026-12-22T00:00:00Z"));
    expect(paid).toMatchObject({ state: "active", periodEndsAt: nextPeriodEnd, graceEndsAt: null });
  });

  it("ends the plan on expiry with a 30-day download window", () => {
    const ended = reconcile(active(), { status: APPLE_STATUS.expired, autoRenew: false }, new Date("2026-12-20T11:00:00Z"));
    expect(ended).toMatchObject({ state: "lapsed", readonlyUntil: new Date("2027-01-19T10:00:00Z") });
    expect(reconcile(ended, { status: APPLE_STATUS.expired }, new Date("2026-12-21T00:00:00Z"))).toBe(ended);
  });

  it("does not end a plan whose own period is still running on a stale expiry", () => {
    const renewed = reconcile(active(), { expiresAt: nextPeriodEnd, purchasedAt: periodEnd }) as Plan;
    expect(reconcile(renewed, { status: APPLE_STATUS.expired, expiresAt: periodEnd }, new Date("2026-12-21T00:00:00Z"))).toBe(renewed);
  });

  it("brings a lapsed plan back when the host subscribes again", () => {
    const lapsed = applyStoreEvent(active(), { kind: "expired", at: periodEnd });
    const back = reconcile(lapsed, { expiresAt: nextPeriodEnd, purchasedAt: new Date("2026-12-25T00:00:00Z") }, new Date("2026-12-25T00:00:00Z"));
    expect(back).toMatchObject({ state: "active", readonlyUntil: null, periodEndsAt: nextPeriodEnd });
  });

  it("revokes on a refund with a 14-day window", () => {
    const refundedAt = new Date("2026-11-24T00:00:00Z");
    const revoked = reconcile(active(), { status: APPLE_STATUS.revoked, revokedAt: refundedAt });
    expect(revoked).toMatchObject({ state: "revoked", readonlyUntil: new Date("2026-12-08T00:00:00Z") });
    expect(reconcile(revoked, { status: APPLE_STATUS.revoked, revokedAt: refundedAt })).toBe(revoked);
  });

  it("brings a refunded plan back when the host buys again, on the tier bought", () => {
    const revoked = reconcile(active(), { status: APPLE_STATUS.revoked, revokedAt: new Date("2026-11-24T00:00:00Z") });
    const rebought = reconcile(revoked, { productId: "host_300", renewalProductId: "host_300", expiresAt: nextPeriodEnd, purchasedAt: now });
    expect(rebought).toMatchObject({ state: "active", productId: "host_300", periodEndsAt: nextPeriodEnd, readonlyUntil: null });
  });

  it("leaves a purged plan alone", () => {
    const purged = { ...active(), state: "purged" } as Plan;
    expect(reconcile(purged, { expiresAt: nextPeriodEnd })).toBe(purged);
  });
});
