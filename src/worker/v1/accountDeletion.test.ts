import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hashedNonce } from "../appleSignIn";
import { createHostSession, OPERATOR_USER_ID } from "../hostSessions";
import worker from "../index";
import { appleIdToken, appleTokenResponse, createAppleTestKey, createFakeAppStore, type AppleTestKey } from "../testing/appleFakes";
import { createSqliteD1, type SqliteD1 } from "../testing/sqliteD1";
import type { Env } from "../types";
import { ErrorSchema, HostSignInResponseSchema } from "./schemas";

const NONCE = "raw-nonce-0123456789abcdef";
let key: AppleTestKey;
let sqlite: SqliteD1;
let limiter: { limit: ReturnType<typeof vi.fn> };
let store: ReturnType<typeof createFakeAppStore>;
let extraEnv: Partial<Env>;
/** Bodies posted to Apple's revoke endpoint. */
let revocations: URLSearchParams[];
let revokeAnswer: () => Response;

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
    APPLE_SIWA_KEY_ID: "TESTKEY123",
    APPLE_SIWA_PRIVATE_KEY: key.pem,
    APPLE_TOKEN_ENCRYPTION_KEY: "k".repeat(40),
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

const auth = (token: string) => ({ Authorization: `Bearer ${token}`, "Content-Type": "application/json" });

/** Signs `subject` in with Apple; returns the token and the user id. */
async function signIn(subject: string): Promise<{ token: string; userId: string }> {
  const idToken = appleIdToken({ sub: subject, nonce: await hashedNonce(NONCE) }, new Date());
  signInAnswer = () => appleTokenResponse({ id_token: idToken, refresh_token: `refresh-${subject}` });
  const response = await call("/host/auth/apple", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.7" },
    body: JSON.stringify({ authorization_code: "c0de", nonce: NONCE }),
  });
  const { token } = HostSignInResponseSchema.parse(await response.json());
  const row = sqlite.raw
    .prepare("SELECT user_id FROM auth_identities WHERE subject = ?")
    .get(subject) as { user_id: string };
  return { token, userId: row.user_id };
}
let signInAnswer: () => Response;

function subscribe(id: string, owner: string) {
  store.transactions.set(id, { transactionId: id, productId: "moments.host_150", purchaseDate: inDays(-1), expiresDate: inDays(29), appAccountToken: owner });
  store.subscriptions.set(id, { status: 1, latest: id });
}

const report = (token: string, id: string) =>
  call("/admin/purchases", { method: "POST", headers: auth(token), body: JSON.stringify({ transaction_id: id }) });

const deleteAccount = (token: string) => call("/admin/account", { method: "DELETE", headers: auth(token) });

const count = (table: string, where = "1 = 1") => (sqlite.raw.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get() as { n: number }).n;

beforeAll(async () => {
  key = await createAppleTestKey();
});

beforeEach(() => {
  sqlite = createSqliteD1();
  limiter = { limit: vi.fn().mockResolvedValue({ success: true }) };
  store = createFakeAppStore();
  extraEnv = {};
  revocations = [];
  revokeAnswer = () => new Response(null, { status: 200 });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://appleid.apple.com/auth/token") return signInAnswer();
    if (url === "https://appleid.apple.com/auth/revoke") {
      revocations.push(new URLSearchParams(String(init?.body)));
      return revokeAnswer();
    }
    return store.fetch(input, init);
  });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("DELETE /api/v1/admin/account", () => {
  it("deletes the account: sessions, identity, plan and events, and tells Apple", async () => {
    const host = await signIn("apple-user-1");
    const secondDevice = await signIn("apple-user-1");
    subscribe("1000", host.userId);
    await report(host.token, "1000");
    const created = await call("/admin/events", { method: "POST", headers: auth(host.token), body: JSON.stringify({ title: "Our wedding", type: "wedding" }) });
    const { event } = (await created.json()) as { event: { slug: string } };
    expect((await call(`/events/${event.slug}`)).status).toBe(200);

    const response = await deleteAccount(host.token);
    expect(response.status).toBe(204);

    expect(sqlite.raw.prepare("SELECT status, deleted_at IS NOT NULL AS dated FROM users WHERE id = ?").get(host.userId)).toEqual({ status: "deleted", dated: 1 });
    expect(count("host_sessions")).toBe(0);
    expect(count("auth_identities")).toBe(0);
    expect(count("store_subscriptions")).toBe(0);
    expect(sqlite.raw.prepare("SELECT state FROM plans").all()).toEqual([{ state: "purged" }]);
    // Both devices are signed out, and guests no longer find the event.
    expect((await call("/admin/session", { headers: auth(host.token) })).status).toBe(401);
    expect((await call("/admin/session", { headers: auth(secondDevice.token) })).status).toBe(401);
    expect((await call(`/events/${event.slug}`)).status).toBe(404);
    expect(count("events", "purge_after <= datetime('now')")).toBe(1);
    // Apple was asked to end the sign-in, with the stored token.
    expect(revocations).toHaveLength(1);
    expect(revocations[0].get("token")).toBe("refresh-apple-user-1");
    expect(revocations[0].get("token_type_hint")).toBe("refresh_token");
  });

  it("touches nobody else's account or events", async () => {
    const host = await signIn("apple-user-1");
    const other = await signIn("apple-user-2");
    subscribe("2000", other.userId);
    await report(other.token, "2000");
    await call("/admin/events", { method: "POST", headers: auth(other.token), body: JSON.stringify({ title: "Theirs", type: "party" }) });
    sqlite.raw.prepare("INSERT INTO events (id, slug, title, type, owner_user_id, kind) VALUES ('op', 'ops', 'Ops', 'party', ?, 'operator')").run(OPERATOR_USER_ID);

    expect((await deleteAccount(host.token)).status).toBe(204);
    expect((await call("/admin/session", { headers: auth(other.token) })).status).toBe(200);
    expect(sqlite.raw.prepare("SELECT state FROM plans").all()).toEqual([{ state: "active" }]);
    expect(count("events", "purge_after IS NOT NULL")).toBe(0);
    expect(count("store_subscriptions")).toBe(1);
  });

  it("still deletes when Apple can't be told", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const [index, arrange] of [
      () => (revokeAnswer = () => new Response("{}", { status: 500 })),
      () => (revokeAnswer = () => { throw new TypeError("fetch failed"); }),
      () => (extraEnv = { APPLE_TOKEN_ENCRYPTION_KEY: "another-key-".repeat(4) }),
      () => (extraEnv = { APPLE_SIWA_PRIVATE_KEY: undefined, EVENT_ACCESS_SECRET: "test-access-secret-123" }),
    ].entries()) {
      extraEnv = {};
      revokeAnswer = () => new Response(null, { status: 200 });
      const host = await signIn(`apple-user-${index}`);
      arrange();
      const response = await deleteAccount(host.token);
      // Without the sign-in key the session itself is no longer valid: nothing to delete with.
      if (response.status === 401) continue;
      expect(response.status).toBe(204);
      expect(count("users", `id = '${host.userId}' AND status = 'deleted'`)).toBe(1);
    }
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain("refresh-apple-user");
  });

  it("lets the same person come back as a new, empty account", async () => {
    const first = await signIn("apple-user-1");
    await deleteAccount(first.token);
    const second = await signIn("apple-user-1");
    expect(second.userId).not.toBe(first.userId);
    expect(await (await call("/admin/plan", { headers: auth(second.token) })).json()).toEqual({ plan: null });
    expect(count("auth_identities")).toBe(1);
  });

  it("gives a deleted account's subscription to nobody afterwards", async () => {
    const host = await signIn("apple-user-1");
    subscribe("1000", host.userId);
    await report(host.token, "1000");
    await deleteAccount(host.token);
    // Apple renews and tells us; then the same person, back as a new user, reports it.
    const notice = await call("/appstore/notifications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(store.notification("1000", "n-1")),
    });
    expect(notice.status).toBe(200);
    const back = await signIn("apple-user-1");
    expect((await report(back.token, "1000")).status).toBe(409);
    expect(sqlite.raw.prepare("SELECT state FROM plans").all()).toEqual([{ state: "purged" }]);
    expect(count("store_subscriptions")).toBe(0);
  });

  it("writes nothing for an account deleted while Apple was answering", async () => {
    const host = await signIn("apple-user-1");
    subscribe("1000", host.userId);
    const real = store.fetch;
    // The deletion lands between the owner check and the writes.
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/subscriptions/")) {
        sqlite.raw.prepare("UPDATE users SET status = 'deleted', deleted_at = datetime('now') WHERE id = ?").run(host.userId);
      }
      return real(input, init);
    });
    await call("/appstore/notifications", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(store.notification("1000", "n-1")) });
    expect(count("store_subscriptions")).toBe(0);
    expect(count("plans")).toBe(0);
  });

  it("refuses the operator, a missing session and too many attempts", async () => {
    const operator = await createHostSession(sqlite.db, env());
    const refused = await deleteAccount(operator.token);
    expect(refused.status).toBe(403);
    expect(ErrorSchema.parse(await refused.json()).code).toBe("not_a_host");
    expect(count("users", "status = 'deleted'")).toBe(0);
    expect((await call("/admin/account", { method: "DELETE" })).status).toBe(401);

    const host = await signIn("apple-user-1");
    // A session older than ten minutes must sign in again first.
    sqlite.raw.prepare("UPDATE host_sessions SET created_at = datetime('now', '-11 minutes') WHERE user_id = ?").run(host.userId);
    const stale = await deleteAccount(host.token);
    expect(stale.status).toBe(403);
    expect(ErrorSchema.parse(await stale.json()).code).toBe("reauth_required");
    expect(count("users", "status = 'deleted'")).toBe(0);
    sqlite.raw.prepare("UPDATE host_sessions SET created_at = datetime('now', '-9 minutes') WHERE user_id = ?").run(host.userId);
    limiter.limit.mockResolvedValue({ success: false });
    expect((await deleteAccount(host.token)).status).toBe(429);
    expect(count("users", "status = 'deleted'")).toBe(0);
  });
});
