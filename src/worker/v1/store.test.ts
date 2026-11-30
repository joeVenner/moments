import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../index";
import { createHostSession, OPERATOR_USER_ID } from "../hostSessions";
import { createAppleTestKey, createFakeAppStore, type AppleTestKey } from "../testing/appleFakes";
import { createSqliteD1, type SqliteD1 } from "../testing/sqliteD1";
import type { Env } from "../types";
import { ErrorSchema, HostPlanResponseSchema } from "./schemas";

const HOST = "6f1c2a0e-1b2c-4d3e-8f90-123456789abc";
const OTHER = "0a0a0a0a-1b2c-4d3e-8f90-123456789abc";
let key: AppleTestKey;
let sqlite: SqliteD1;
let limiter: { limit: ReturnType<typeof vi.fn> };
let store: ReturnType<typeof createFakeAppStore>;
let extraEnv: Partial<Env>;
let tokens: Record<string, string>;

const inDays = (days: number) => new Date(Math.floor(Date.now() / 1000) * 1000 + days * 86_400_000);

function env(): Env {
  return {
    DB: sqlite.db,
    BUCKET: {} as R2Bucket,
    ASSETS: {} as Fetcher,
    ADMIN_USER: "admin",
    ADMIN_PASSWORD: "secret-password",
    ADMIN_AUTH_LIMITER: limiter as unknown as RateLimit,
    EVENT_ACCESS_SECRET: "test-access-secret-123",
    APP_STORE_ISSUER_ID: "issuer-1",
    APP_STORE_KEY_ID: "KEY123",
    APP_STORE_PRIVATE_KEY: key.pem,
    ...extraEnv,
  };
}

function call(path: string, init: RequestInit = {}) {
  const ctx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext;
  return worker.fetch(new Request(`https://moments.test/api/v1${path}`, init), env(), ctx);
}

function report(transactionId: unknown, as: string = HOST) {
  return call("/admin/purchases", {
    method: "POST",
    headers: { Authorization: `Bearer ${tokens[as]}`, "Content-Type": "application/json" },
    body: JSON.stringify({ transaction_id: transactionId }),
  });
}

function notify(body: unknown) {
  return call("/appstore/notifications", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "17.58.0.1" },
    body: JSON.stringify(body),
  });
}

/** A monthly subscription bought by `owner`, known to the fake App Store. */
function subscribe(id: string, productId = "moments.host_150", owner: string | null = HOST) {
  store.transactions.set(id, { transactionId: id, productId, purchaseDate: inDays(-1), expiresDate: inDays(29), appAccountToken: owner ?? undefined });
  store.subscriptions.set(id, { status: 1, latest: id });
}

const plans = () => sqlite.raw.prepare("SELECT user_id, state, product_id, pending_product_id FROM plans").all();
const allowances = () => sqlite.raw.prepare("SELECT kind, source, transaction_id FROM event_allowances ORDER BY kind, source").all();

beforeAll(async () => {
  key = await createAppleTestKey();
});

beforeEach(async () => {
  sqlite = createSqliteD1();
  limiter = { limit: vi.fn().mockResolvedValue({ success: true }) };
  extraEnv = {};
  store = createFakeAppStore();
  vi.stubGlobal("fetch", store.fetch);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  tokens = {};
  for (const id of [HOST, OTHER]) {
    sqlite.raw.prepare("INSERT INTO users (id, role) VALUES (?, 'host')").run(id);
    tokens[id] = (await createHostSession(sqlite.db, env(), new Date(), { userId: id, subject: "apple", role: "host" })).token;
  }
  tokens[OPERATOR_USER_ID] = (await createHostSession(sqlite.db, env())).token;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("POST /api/v1/admin/purchases", () => {
  it("starts the host's plan from a subscription Apple confirms", async () => {
    subscribe("1000");
    const response = await report("1000");
    expect(response.status).toBe(200);
    const { plan } = HostPlanResponseSchema.parse(await response.json());
    expect(plan).toMatchObject({ state: "active", product_id: "host_150", guest_cap: 150, events_left: { main: 1, test: 1 } });
    expect(plans()).toEqual([{ user_id: HOST, state: "active", product_id: "host_150", pending_product_id: null }]);
    expect(sqlite.raw.prepare("SELECT user_id, environment, product_id, status FROM store_subscriptions").all()).toEqual([
      { user_id: HOST, environment: "Production", product_id: "host_150", status: 1 },
    ]);
    // The host can now create an event.
    const created = await call("/admin/events", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens[HOST]}`, "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Our wedding", type: "wedding" }),
    });
    expect(created.status).toBe(201);
  });

  it("is safe to repeat", async () => {
    subscribe("1000");
    await report("1000");
    const version = sqlite.raw.prepare("SELECT version FROM plans").get();
    expect((await report("1000")).status).toBe(200);
    expect(sqlite.raw.prepare("SELECT version FROM plans").get()).toEqual(version);
    expect(plans()).toHaveLength(1);
    expect(allowances()).toHaveLength(2);
  });

  it("follows an upgrade, a renewal and a scheduled downgrade", async () => {
    subscribe("1000");
    await report("1000");
    store.transactions.set("1001", {
      transactionId: "1001",
      originalTransactionId: "1000",
      productId: "moments.host_600",
      purchaseDate: inDays(0),
      expiresDate: inDays(30),
      appAccountToken: HOST,
    });
    store.subscriptions.set("1000", { status: 1, latest: "1001", autoRenewProductId: "moments.host_300" });
    const { plan } = HostPlanResponseSchema.parse(await (await report("1001")).json());
    expect(plan).toMatchObject({ product_id: "host_600", guest_cap: 600, pending_product_id: "host_300" });
    expect(plans()).toHaveLength(1);
  });

  it("accepts a sandbox purchase unless they are turned off", async () => {
    subscribe("1000");
    (store.transactions.get("1000") as { environment?: string }).environment = "Sandbox";
    extraEnv = { APP_STORE_SANDBOX: "off" };
    expect((await report("1000")).status).toBe(404);
    extraEnv = {};
    expect((await report("1000")).status).toBe(200);
    expect(sqlite.raw.prepare("SELECT environment FROM store_subscriptions").get()).toEqual({ environment: "Sandbox" });
  });

  it("refuses a purchase made for another host, and gives it to nobody", async () => {
    subscribe("1000", "moments.host_150", OTHER);
    const response = await report("1000");
    expect(response.status).toBe(409);
    expect(ErrorSchema.parse(await response.json()).code).toBe("purchase_not_yours");
    expect(plans()).toEqual([]);
  });

  it("refuses a purchase with no host attached: ids can be guessed", async () => {
    subscribe("1000", "moments.host_150", null);
    expect((await report("1000")).status).toBe(409);
    expect(plans()).toEqual([]);
  });

  it("keeps the first owner when someone else reports the same subscription later", async () => {
    subscribe("1000");
    await report("1000");
    expect((await report("1000", OTHER)).status).toBe(409);
    expect(plans()).toEqual([{ user_id: HOST, state: "active", product_id: "host_150", pending_product_id: null }]);
  });

  it("matches the host id whatever its case", async () => {
    subscribe("1000", "moments.host_50", HOST.toUpperCase());
    expect((await report("1000")).status).toBe(200);
  });

  it.each([
    ["unknown to Apple", () => undefined],
    ["another app's", () => subscribe("1000") ?? ((store.transactions.get("1000") as { bundleId?: string }).bundleId = "com.example.other")],
    ["a product we don't sell", () => subscribe("1000", "moments.mystery")],
    ["a consumable sold as a plan", () => subscribe("1000") ?? ((store.transactions.get("1000") as { type?: string }).type = "Consumable")],
  ])("answers 404 for a purchase that is %s", async (_name, arrange) => {
    arrange();
    const response = await report("1000");
    expect(response.status).toBe(404);
    expect(ErrorSchema.parse(await response.json()).code).toBe("purchase_not_found");
    expect(plans()).toEqual([]);
  });

  it("never starts a plan from a subscription that already ended", async () => {
    subscribe("1000");
    store.subscriptions.set("1000", { status: 2, latest: "1000" });
    const response = await report("1000");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ plan: null });
    expect(plans()).toEqual([]);
  });

  it("refuses the operator, a guest, and a malformed id", async () => {
    subscribe("1000");
    expect((await report("1000", OPERATOR_USER_ID)).status).toBe(403);
    expect((await call("/admin/purchases", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status).toBe(401);
    for (const id of ["", "abc", "1 OR 1=1", 1000, null]) expect((await report(id)).status).toBe(400);
    expect(store.calls).toHaveLength(0);
  });

  it("is rate limited per session before Apple is asked", async () => {
    subscribe("1000");
    limiter.limit.mockResolvedValue({ success: false });
    expect((await report("1000")).status).toBe(429);
    expect(store.calls).toHaveLength(0);
  });

  it("answers 503 when Apple can't be asked, and changes nothing", async () => {
    subscribe("1000");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    store.failWith(new Response("{}", { status: 500 }));
    const response = await report("1000");
    expect(response.status).toBe(503);
    expect(ErrorSchema.parse(await response.json()).code).toBe("store_unavailable");
    store.failWith(null);
    extraEnv = { APP_STORE_PRIVATE_KEY: undefined };
    expect((await report("1000")).status).toBe(503);
    expect(plans()).toEqual([]);
  });
});

describe("Extra event purchases", () => {
  function buyExtra(id: string, owner: string | null = HOST) {
    store.transactions.set(id, { transactionId: id, productId: "moments.extra_event", type: "Consumable", purchaseDate: inDays(0), appAccountToken: owner ?? undefined });
  }

  it("adds one main event to the plan, once per purchase", async () => {
    subscribe("1000");
    await report("1000");
    buyExtra("5000");
    const { plan } = HostPlanResponseSchema.parse(await (await report("5000")).json());
    expect(plan?.events_left).toEqual({ main: 2, test: 1 });
    await report("5000");
    expect(allowances()).toEqual([
      { kind: "main", source: "addon", transaction_id: "5000" },
      { kind: "main", source: "included", transaction_id: null },
      { kind: "test", source: "included", transaction_id: null },
    ]);
  });

  it("needs a plan that allows new events", async () => {
    buyExtra("5000");
    const response = await report("5000");
    expect(response.status).toBe(402);
    expect(ErrorSchema.parse(await response.json()).code).toBe("plan_required");
    expect(allowances()).toEqual([]);
  });

  it("is refused for another host's purchase or one with no host", async () => {
    subscribe("1000");
    await report("1000");
    buyExtra("5000", OTHER);
    buyExtra("5001", null);
    expect((await report("5000")).status).toBe(409);
    expect((await report("5001")).status).toBe(409);
    expect(allowances()).toHaveLength(2);
  });

  it("takes an unused one back on a refund, and keeps a used one", async () => {
    subscribe("1000");
    await report("1000");
    buyExtra("5000");
    buyExtra("5001");
    await report("5000");
    await report("5001");
    sqlite.raw.prepare("INSERT INTO events (id, slug, title, type, owner_user_id, kind) VALUES ('e1', 'used', 'Used', 'party', ?, 'main')").run(HOST);
    sqlite.raw.prepare("UPDATE event_allowances SET consumed_event_id = 'e1' WHERE transaction_id = '5001'").run();
    for (const id of ["5000", "5001"]) (store.transactions.get(id) as { revocationDate?: Date }).revocationDate = inDays(0);
    expect((await notify(store.notification("5000", "n-1", "REFUND"))).status).toBe(200);
    expect((await notify(store.notification("5001", "n-2", "REFUND"))).status).toBe(200);
    expect(allowances().filter((row) => row.source === "addon")).toEqual([{ kind: "main", source: "addon", transaction_id: "5001" }]);
  });
});

describe("POST /api/v1/appstore/notifications", () => {
  it("needs no sign-in or app version, and brings the plan in line with Apple", async () => {
    subscribe("1000");
    await report("1000");
    store.subscriptions.set("1000", { status: 1, latest: "1000", autoRenewStatus: 0 });
    const response = await notify(store.notification("1000", "n-1", "DID_CHANGE_RENEWAL_STATUS"));
    expect(response.status).toBe(200);
    expect(plans()[0]).toMatchObject({ state: "canceling" });
    expect(sqlite.raw.prepare("SELECT notification_uuid, notification_type FROM store_notifications").all()).toEqual([
      { notification_uuid: "n-1", notification_type: "DID_CHANGE_RENEWAL_STATUS" },
    ]);
  });

  it("starts the plan itself when it arrives before the app's report", async () => {
    subscribe("1000");
    expect((await notify(store.notification("1000", "n-1", "SUBSCRIBED"))).status).toBe(200);
    expect(plans()).toEqual([{ user_id: HOST, state: "active", product_id: "host_150", pending_product_id: null }]);
    expect((await report("1000")).status).toBe(200);
    expect(plans()).toHaveLength(1);
    expect(allowances()).toHaveLength(2);
  });

  it("ends the plan on expiry and revokes it on a refund", async () => {
    subscribe("1000");
    await report("1000");
    const transaction = store.transactions.get("1000") as { expiresDate?: Date; revocationDate?: Date };
    transaction.revocationDate = inDays(0);
    store.subscriptions.set("1000", { status: 5, latest: "1000" });
    await notify(store.notification("1000", "n-1", "REFUND"));
    expect(plans()[0]).toMatchObject({ state: "revoked" });
    expect(sqlite.raw.prepare("SELECT status FROM store_subscriptions").get()).toEqual({ status: 5 });
  });

  it("does the work once per notification id", async () => {
    subscribe("1000");
    await notify(store.notification("1000", "n-1"));
    const callsAfterFirst = store.calls.length;
    expect((await notify(store.notification("1000", "n-1"))).status).toBe(200);
    expect(store.calls).toHaveLength(callsAfterFirst);
  });

  it("believes Apple, not the notification: a forged one changes nothing and isn't remembered", async () => {
    subscribe("1000");
    await report("1000");
    // Claims a refund of a transaction Apple still shows as active.
    expect((await notify(store.notification("1000", "forged-1", "REFUND"))).status).toBe(200);
    expect(plans()[0]).toMatchObject({ state: "active" });
    // Points at a transaction Apple doesn't know.
    expect((await notify(store.notification("777", "forged-2", "SUBSCRIBED"))).status).toBe(200);
    expect(sqlite.raw.prepare("SELECT notification_uuid FROM store_notifications").all()).toEqual([{ notification_uuid: "forged-1" }]);
  });

  it("lets one subscription decide the plan: a second one can't override it while it is paying", async () => {
    subscribe("1000");
    await report("1000");
    // Another subscription in the host's name (another Apple ID, or a sandbox purchase), bigger, then failing.
    subscribe("2000", "moments.host_600");
    expect((await report("2000")).status).toBe(200);
    expect(plans()[0]).toMatchObject({ product_id: "host_150", state: "active" });
    store.subscriptions.set("2000", { status: 3, latest: "2000" });
    await notify(store.notification("2000", "n-2"));
    expect(plans()[0]).toMatchObject({ product_id: "host_150", state: "active" });
    expect(sqlite.raw.prepare("SELECT original_transaction_id AS id, drives_plan FROM store_subscriptions ORDER BY id").all()).toEqual([
      { id: "1000", drives_plan: 1 },
      { id: "2000", drives_plan: 0 },
    ]);
  });

  it("hands the plan to a second subscription already on record the moment the first stops paying", async () => {
    subscribe("1000");
    await report("1000");
    subscribe("2000", "moments.host_300");
    await report("2000");
    expect(plans()[0]).toMatchObject({ product_id: "host_150" });
    // The first one expires; nothing new is heard about the second.
    (store.transactions.get("1000") as { expiresDate?: Date }).expiresDate = inDays(-1);
    sqlite.raw.prepare("UPDATE plans SET period_ends_at = datetime('now', '-1 days')").run();
    store.subscriptions.set("1000", { status: 2, latest: "1000" });
    await notify(store.notification("1000", "n-1", "EXPIRED"));
    expect(plans()).toEqual([{ user_id: HOST, state: "active", product_id: "host_300", pending_product_id: null }]);
    expect(sqlite.raw.prepare("SELECT original_transaction_id AS id FROM store_subscriptions WHERE drives_plan = 1").all()).toEqual([{ id: "2000" }]);
  });

  it("hands the plan to a new subscription once the first has ended", async () => {
    subscribe("1000");
    await report("1000");
    (store.transactions.get("1000") as { expiresDate?: Date }).expiresDate = inDays(-40);
    sqlite.raw.prepare("UPDATE plans SET period_ends_at = datetime('now', '-40 days')").run();
    store.subscriptions.set("1000", { status: 2, latest: "1000" });
    await notify(store.notification("1000", "n-1", "EXPIRED"));
    expect(plans()[0]).toMatchObject({ state: "lapsed" });
    subscribe("2000", "moments.host_300");
    expect((await report("2000")).status).toBe(200);
    expect(plans()).toEqual([{ user_id: HOST, state: "active", product_id: "host_300", pending_product_id: null }]);
    expect(sqlite.raw.prepare("SELECT original_transaction_id AS id FROM store_subscriptions WHERE drives_plan = 1").all()).toEqual([{ id: "2000" }]);
  });

  it("asks Apple again before reviving a refunded plan, so a stale answer can't", async () => {
    subscribe("1000");
    await report("1000");
    (store.transactions.get("1000") as { revocationDate?: Date }).revocationDate = inDays(0);
    store.subscriptions.set("1000", { status: 5, latest: "1000" });
    await notify(store.notification("1000", "n-1", "REFUND"));
    // The host buys again: Apple now says paying, on a later period.
    store.transactions.set("1002", { transactionId: "1002", originalTransactionId: "1000", productId: "moments.host_150", purchaseDate: inDays(0), expiresDate: inDays(31), appAccountToken: HOST });
    store.subscriptions.set("1000", { status: 1, latest: "1002" });
    const before = store.calls.length;
    expect((await report("1002")).status).toBe(200);
    expect(plans()[0]).toMatchObject({ state: "active" });
    // Transaction, subscription, and the subscription once more.
    expect(store.calls.length - before).toBe(3);
  });

  it("keeps an Extra event's notification open when there is no plan for it yet", async () => {
    store.transactions.set("5000", { transactionId: "5000", productId: "moments.extra_event", type: "Consumable", purchaseDate: inDays(0), appAccountToken: HOST });
    expect((await notify(store.notification("5000", "n-9", "ONE_TIME_CHARGE"))).status).toBe(200);
    expect(sqlite.raw.prepare("SELECT COUNT(*) AS n FROM store_notifications").get()).toEqual({ n: 0 });
  });

  it("gives a subscription with no known host to nobody", async () => {
    subscribe("1000", "moments.host_150", "ffffffff-ffff-4fff-8fff-ffffffffffff");
    expect((await notify(store.notification("1000", "n-1"))).status).toBe(200);
    expect(plans()).toEqual([]);
    expect(sqlite.raw.prepare("SELECT COUNT(*) AS n FROM store_subscriptions").get()).toEqual({ n: 0 });
  });

  it("never gives the operator a plan", async () => {
    subscribe("1000", "moments.host_150", OPERATOR_USER_ID);
    await notify(store.notification("1000", "n-1"));
    expect(plans()).toEqual([]);
  });

  it("answers 200 to a test notification and to anything without a transaction", async () => {
    const jws = (claims: unknown) => `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.c2ln`;
    for (const body of [
      { signedPayload: jws({ notificationType: "TEST", notificationUUID: "t-1", data: {} }) },
      { signedPayload: jws({ notificationType: "X", notificationUUID: "t-2" }) },
      { signedPayload: "not-a-jws" },
      { signedPayload: jws({ notificationUUID: "t-3", data: { signedTransactionInfo: jws({ transactionId: "1; DROP TABLE plans" }) } }) },
    ]) {
      expect((await notify(body)).status).toBe(200);
    }
    expect(store.calls).toHaveLength(0);
    expect(sqlite.raw.prepare("SELECT COUNT(*) AS n FROM store_notifications").get()).toEqual({ n: 0 });
  });

  it("answers 503 so Apple retries when Apple's API is down or the secrets are missing, and remembers nothing", async () => {
    subscribe("1000");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    store.failWith(new TypeError("fetch failed"));
    expect((await notify(store.notification("1000", "n-1"))).status).toBe(503);
    store.failWith(null);
    extraEnv = { APP_STORE_ISSUER_ID: undefined };
    expect((await notify(store.notification("1000", "n-1"))).status).toBe(503);
    expect(sqlite.raw.prepare("SELECT COUNT(*) AS n FROM store_notifications").get()).toEqual({ n: 0 });
    extraEnv = {};
    expect((await notify(store.notification("1000", "n-1"))).status).toBe(200);
    expect(plans()).toHaveLength(1);
  });

  it("refuses a malformed body and honours its own rate limit", async () => {
    expect((await notify({})).status).toBe(400);
    expect((await notify({ signedPayload: "x".repeat(100_001) })).status).toBe(400);
    const storeLimiter = { limit: vi.fn().mockResolvedValue({ success: false }) };
    extraEnv = { STORE_NOTIFICATION_LIMITER: storeLimiter as unknown as RateLimit };
    subscribe("1000");
    expect((await notify(store.notification("1000", "n-1"))).status).toBe(429);
    expect(storeLimiter.limit).toHaveBeenCalledWith({ key: "store-notification:17.58.0.1" });
    expect(store.calls).toHaveLength(0);
    // The overall limit too, whatever the sender's address.
    storeLimiter.limit.mockImplementation(async ({ key }: { key: string }) => ({ success: key !== "store-notification:all" }));
    expect((await notify(store.notification("1000", "n-1"))).status).toBe(429);
    expect(store.calls).toHaveLength(0);
  });

  it("is not stopped by the minimum app build", async () => {
    extraEnv = { MIN_IOS_BUILD: "999" };
    subscribe("1000");
    expect((await notify(store.notification("1000", "n-1"))).status).toBe(200);
  });
});
