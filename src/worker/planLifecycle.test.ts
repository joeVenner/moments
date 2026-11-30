import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startPlan } from "./plans";
import { insertPlan } from "./plansRepo";
import {
  OVERDUE_PLANS_PER_RUN,
  purgeEndedPlans,
  pruneStoreNotifications,
  releasePurgedPlanEvents,
  resyncStalePlans,
  settleOverduePlans,
  STALE_PLANS_PER_RUN,
} from "./planLifecycle";
import { createAppleTestKey, createFakeAppStore, type AppleTestKey } from "./testing/appleFakes";
import { createSqliteD1, type SqliteD1 } from "./testing/sqliteD1";
import type { Env } from "./types";

const HOST = "6f1c2a0e-1b2c-4d3e-8f90-123456789abc";
const bought = new Date("2026-11-20T10:00:00Z");
const periodEnd = new Date("2026-12-20T10:00:00Z");
let key: AppleTestKey;
let sqlite: SqliteD1;
let store: ReturnType<typeof createFakeAppStore>;

function env(extra: Partial<Env> = {}): Env {
  return { DB: sqlite.db, APP_STORE_ISSUER_ID: "issuer-1", APP_STORE_KEY_ID: "KEY123", APP_STORE_PRIVATE_KEY: key.pem, ...extra } as Env;
}

function addHost(id: string) {
  sqlite.raw.prepare("INSERT INTO users (id, role) VALUES (?, 'host')").run(id);
}

async function plan(userId: string, state: string, extra: Record<string, string | null> = {}) {
  const stored = await insertPlan(sqlite.db, userId, startPlan("host_150", bought, periodEnd));
  const columns = { state, ...extra };
  const sets = Object.keys(columns).map((name) => `${name} = ?`).join(", ");
  sqlite.raw.prepare(`UPDATE plans SET ${sets} WHERE id = ?`).run(...Object.values(columns), stored.id);
  return stored.id;
}

const stateOf = (id: string) => (sqlite.raw.prepare("SELECT state FROM plans WHERE id = ?").get(id) as { state: string }).state;

function addEvent(id: string, owner: string, kind: string, extra = "") {
  sqlite.raw.prepare(`INSERT INTO events (id, slug, title, type, owner_user_id, kind) VALUES (?, ?, 'E', 'party', ?, ?)`).run(id, id, owner, kind);
  if (extra) sqlite.raw.prepare(`UPDATE events SET ${extra} WHERE id = ?`).run(id);
}

const purgeOf = (id: string) => (sqlite.raw.prepare("SELECT purge_after FROM events WHERE id = ?").get(id) as { purge_after: string | null }).purge_after;

beforeAll(async () => {
  key = await createAppleTestKey();
});

beforeEach(() => {
  sqlite = createSqliteD1();
  store = createFakeAppStore();
  addHost(HOST);
});

describe("settleOverduePlans", () => {
  it("lapses a cancelled plan once its period is over, and not before", async () => {
    const id = await plan(HOST, "canceling");
    expect(await settleOverduePlans(sqlite.db, new Date("2026-12-20T09:59:59Z"))).toBe(0);
    expect(stateOf(id)).toBe("canceling");
    expect(await settleOverduePlans(sqlite.db, new Date("2026-12-20T10:00:00Z"))).toBe(1);
    expect(sqlite.raw.prepare("SELECT state, readonly_until FROM plans").get()).toEqual({ state: "lapsed", readonly_until: "2027-01-19 10:00:00" });
  });

  it("leaves ending a plan for good to purgeEndedPlans", async () => {
    const lapsed = await plan(HOST, "lapsed", { readonly_until: "2027-01-19 10:00:00" });
    expect(await settleOverduePlans(sqlite.db, new Date("2028-01-01T00:00:00Z"))).toBe(0);
    expect(stateOf(lapsed)).toBe("lapsed");
  });

  it("skips a row it can't read and settles the rest", async () => {
    addHost("u2");
    const broken = await plan(HOST, "canceling", { started_at: "not a date" });
    const fine = await plan("u2", "canceling");
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await settleOverduePlans(sqlite.db, new Date("2026-12-21T00:00:00Z"))).toBe(1);
    expect([stateOf(broken), stateOf(fine)]).toEqual(["canceling", "lapsed"]);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it("leaves paying plans to Apple, however late they look", async () => {
    addHost("u2");
    addHost("u3");
    const ids = [await plan(HOST, "active"), await plan("u2", "grace", { grace_ends_at: "2026-12-25 00:00:00" }), await plan("u3", "billing_retry")];
    expect(await settleOverduePlans(sqlite.db, new Date("2028-01-01T00:00:00Z"))).toBe(0);
    expect(ids.map(stateOf)).toEqual(["active", "grace", "billing_retry"]);
  });

  it("does a bounded batch per run and finishes on the next", async () => {
    const total = OVERDUE_PLANS_PER_RUN + 3;
    for (let index = 0; index < total; index++) {
      addHost(`u-${index}`);
      await plan(`u-${index}`, "canceling");
    }
    const late = new Date("2026-12-21T00:00:00Z");
    expect(await settleOverduePlans(sqlite.db, late)).toBe(OVERDUE_PLANS_PER_RUN);
    expect(await settleOverduePlans(sqlite.db, late)).toBe(3);
    expect(await settleOverduePlans(sqlite.db, late)).toBe(0);
  });
});

describe("purgeEndedPlans", () => {
  const over = new Date("2027-01-19T10:00:00Z");

  function decidingSubscription(userId: string, id: string, status: number, expires: Date, drives = 1) {
    sqlite.raw
      .prepare(
        `INSERT INTO store_subscriptions (original_transaction_id, user_id, environment, product_id, status, expires_at, drives_plan)
         VALUES (?, ?, 'Production', 'host_150', 2, '2026-12-20 10:00:00', ?)`
      )
      .run(id, userId, drives);
    store.transactions.set(id, { transactionId: id, productId: "moments.host_150", purchaseDate: bought, expiresDate: expires, appAccountToken: userId });
    store.subscriptions.set(id, { status, latest: id });
  }

  it("ends a lapsed or refunded plan for good when its download window is over, and not before", async () => {
    addHost("u2");
    const lapsed = await plan(HOST, "lapsed", { readonly_until: "2027-01-19 10:00:00" });
    const revoked = await plan("u2", "revoked", { readonly_until: "2027-02-01 00:00:00" });
    expect(await purgeEndedPlans(env(), new Date("2027-01-19T09:59:59Z"), store.fetch)).toBe(0);
    expect(await purgeEndedPlans(env(), over, store.fetch)).toBe(1);
    expect([stateOf(lapsed), stateOf(revoked)]).toEqual(["purged", "revoked"]);
    expect(await purgeEndedPlans(env(), new Date("2027-02-01T00:00:00Z"), store.fetch)).toBe(1);
    expect(stateOf(revoked)).toBe("purged");
  });

  it("asks Apple first, and ends the plan when Apple agrees it is over", async () => {
    const id = await plan(HOST, "lapsed", { readonly_until: "2027-01-19 10:00:00" });
    decidingSubscription(HOST, "1000", 2, periodEnd);
    expect(await purgeEndedPlans(env(), over, store.fetch)).toBe(1);
    expect(store.calls.length).toBeGreaterThan(0);
    expect(stateOf(id)).toBe("purged");
  });

  it("keeps the plan, and so its events, when Apple says the host is paying", async () => {
    const id = await plan(HOST, "lapsed", { readonly_until: "2027-01-19 10:00:00" });
    decidingSubscription(HOST, "1000", 1, new Date("2027-02-15T10:00:00Z"));
    addEvent("main-1", HOST, "main");
    expect(await purgeEndedPlans(env(), over, store.fetch)).toBe(0);
    expect(stateOf(id)).toBe("active");
    expect(await releasePurgedPlanEvents(sqlite.db, over)).toBe(0);
    expect(purgeOf("main-1")).toBeNull();
  });

  it("keeps the plan when a second subscription on record is the one paying", async () => {
    const id = await plan(HOST, "lapsed", { readonly_until: "2027-01-19 10:00:00" });
    decidingSubscription(HOST, "1000", 2, periodEnd);
    // On record as not deciding, last heard of before its renewal.
    decidingSubscription(HOST, "2000", 1, new Date("2027-02-15T10:00:00Z"), 0);
    expect(await purgeEndedPlans(env(), over, store.fetch)).toBe(0);
    expect(stateOf(id)).toBe("active");
  });

  it("ends nothing it can't check: Apple down, or the key not set", async () => {
    addHost("u2");
    const checked = await plan(HOST, "lapsed", { readonly_until: "2027-01-19 10:00:00" });
    const unchecked = await plan("u2", "lapsed", { readonly_until: "2027-01-19 10:00:00" });
    decidingSubscription(HOST, "1000", 2, periodEnd);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    store.failWith(new Response("{}", { status: 500 }));
    expect(await purgeEndedPlans(env(), over, store.fetch)).toBe(0);
    store.failWith(null);
    // Without the key, only the plan that never came from the App Store ends.
    expect(await purgeEndedPlans(env({ APP_STORE_PRIVATE_KEY: undefined }), over, store.fetch)).toBe(1);
    expect([stateOf(checked), stateOf(unchecked)]).toEqual(["lapsed", "purged"]);
    warn.mockRestore();
  });
});

describe("releasePurgedPlanEvents", () => {
  const now = new Date("2027-01-20T00:00:00Z");

  it("dates the purge of a purged plan's events now, and only those", async () => {
    addHost("paying");
    await plan(HOST, "purged");
    await plan("paying", "active");
    addEvent("main-1", HOST, "main");
    addEvent("test-1", HOST, "test", "purge_after = '2027-06-01 00:00:00'");
    addEvent("sooner", HOST, "main", "purge_after = '2027-01-01 00:00:00'");
    addEvent("archived", HOST, "main", "archived_at = '2027-01-02 00:00:00'");
    addEvent("legacy", HOST, "legacy");
    addEvent("theirs", "paying", "main");
    addEvent("operators", "00000000-0000-0000-0000-000000000001", "operator");
    expect(await releasePurgedPlanEvents(sqlite.db, now)).toBe(2);
    expect(["main-1", "test-1", "sooner", "archived", "legacy", "theirs", "operators"].map(purgeOf)).toEqual([
      "2027-01-20 00:00:00",
      "2027-01-20 00:00:00",
      "2027-01-01 00:00:00",
      null,
      null,
      null,
      null,
    ]);
    expect(await releasePurgedPlanEvents(sqlite.db, now)).toBe(0);
  });

  it("keeps the events of a host who bought a new plan before the purge", async () => {
    await plan(HOST, "purged");
    await plan(HOST, "active");
    addEvent("main-1", HOST, "main");
    expect(await releasePurgedPlanEvents(sqlite.db, now)).toBe(0);
    expect(purgeOf("main-1")).toBeNull();
  });
});

describe("resyncStalePlans", () => {
  const now = new Date("2026-12-23T00:00:00Z");

  function subscription(userId: string, id: string, updatedAt = "2026-11-20 10:00:00", drives = 1) {
    sqlite.raw
      .prepare(
        `INSERT INTO store_subscriptions (original_transaction_id, user_id, environment, product_id, status, expires_at, drives_plan, updated_at)
         VALUES (?, ?, 'Production', 'host_150', 1, '2026-12-20 10:00:00', ?, ?)`
      )
      .run(id, userId, drives, updatedAt);
    store.transactions.set(id, { transactionId: id, productId: "moments.host_150", purchaseDate: bought, expiresDate: periodEnd, appAccountToken: userId });
    store.subscriptions.set(id, { status: 1, latest: id });
  }

  it("asks Apple about a paid-looking plan whose period ended days ago, and applies the answer", async () => {
    const id = await plan(HOST, "active");
    subscription(HOST, "1000");
    store.subscriptions.set("1000", { status: 2, latest: "1000" });
    expect(await resyncStalePlans(env(), now, store.fetch)).toBe(1);
    expect(stateOf(id)).toBe("lapsed");
  });

  it("picks up a renewal whose notification was lost", async () => {
    const id = await plan(HOST, "active");
    subscription(HOST, "1000");
    store.transactions.set("1001", {
      transactionId: "1001",
      originalTransactionId: "1000",
      productId: "moments.host_150",
      purchaseDate: periodEnd,
      expiresDate: new Date("2027-01-20T10:00:00Z"),
      appAccountToken: HOST,
    });
    store.subscriptions.set("1000", { status: 1, latest: "1001" });
    await resyncStalePlans(env(), now, store.fetch);
    expect(sqlite.raw.prepare("SELECT state, period_ends_at FROM plans WHERE id = ?").get(id)).toEqual({
      state: "active",
      period_ends_at: "2027-01-20 10:00:00",
    });
  });

  it("leaves plans inside the renewal lag, ended plans, and non-deciding subscriptions alone", async () => {
    addHost("u2");
    await plan(HOST, "active");
    await plan("u2", "lapsed", { readonly_until: "2027-01-19 10:00:00" });
    subscription(HOST, "1000");
    subscription(HOST, "1500", "2026-11-20 10:00:00", 0);
    subscription("u2", "2000");
    expect(await resyncStalePlans(env(), new Date("2026-12-21T00:00:00Z"), store.fetch)).toBe(0);
    expect(store.calls).toHaveLength(0);
    await resyncStalePlans(env(), now, store.fetch);
    expect(store.calls.every((call) => call.url.endsWith("/1000"))).toBe(true);
  });

  it("asks about a few per run, least recently asked first, so none is starved", async () => {
    const total = STALE_PLANS_PER_RUN + 2;
    for (let index = 0; index < total; index++) {
      addHost(`u-${index}`);
      await plan(`u-${index}`, "active");
      subscription(`u-${index}`, String(1000 + index), `2026-11-${String(10 + index).padStart(2, "0")} 00:00:00`);
    }
    const asked = () => new Set(store.calls.filter((call) => call.url.includes("/transactions/")).map((call) => call.url.split("/").pop()));
    await resyncStalePlans(env(), now, store.fetch);
    expect(asked()).toEqual(new Set(["1000", "1001", "1002", "1003", "1004"]));
    await resyncStalePlans(env(), new Date(now.getTime() + 3_600_000), store.fetch);
    expect(asked().size).toBe(total);
  });

  it("carries on past a subscription whose sync throws, and doesn't ask about it first again", async () => {
    addHost("u2");
    await plan(HOST, "active");
    const fine = await plan("u2", "active");
    subscription(HOST, "1000", "2026-11-01 00:00:00");
    subscription("u2", "2000", "2026-11-02 00:00:00");
    store.subscriptions.set("2000", { status: 2, latest: "2000" });
    // A plan row the sync can't read.
    sqlite.raw.prepare("UPDATE plans SET started_at = 'not a date' WHERE user_id = ?").run(HOST);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await resyncStalePlans(env(), now, store.fetch)).toBe(1);
    expect(stateOf(fine)).toBe("lapsed");
    expect(sqlite.raw.prepare("SELECT updated_at FROM store_subscriptions WHERE original_transaction_id = '1000'").get()).not.toEqual({
      updated_at: "2026-11-01 00:00:00",
    });
    error.mockRestore();
  });

  it("stops quietly when Apple is down or the key isn't set, and tries again next run", async () => {
    const id = await plan(HOST, "active");
    subscription(HOST, "1000");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    store.failWith(new Response("{}", { status: 500 }));
    expect(await resyncStalePlans(env(), now, store.fetch)).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(await resyncStalePlans(env({ APP_STORE_KEY_ID: undefined }), now, store.fetch)).toBe(0);
    expect(stateOf(id)).toBe("active");
    warn.mockRestore();
  });
});

describe("pruneStoreNotifications", () => {
  it("drops handled notifications after 90 days", async () => {
    sqlite.raw.prepare("INSERT INTO store_notifications (notification_uuid, received_at) VALUES ('old', datetime('now', '-91 days')), ('new', datetime('now', '-89 days'))").run();
    await pruneStoreNotifications(sqlite.db);
    expect(sqlite.raw.prepare("SELECT notification_uuid FROM store_notifications").all()).toEqual([{ notification_uuid: "new" }]);
  });
});
