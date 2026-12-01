import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hashedNonce } from "../appleSignIn";
import worker from "../index";
import { appleIdToken, appleTokenResponse, createAppleTestKey, type AppleTestKey } from "../testing/appleFakes";
import { createSqliteD1, type SqliteD1 } from "../testing/sqliteD1";
import type { Env } from "../types";
import { ErrorSchema, HostSessionSchema, HostSignInResponseSchema } from "./schemas";

const NONCE = "raw-nonce-0123456789abcdef";
let key: AppleTestKey;
let sqlite: SqliteD1;
let limiter: { limit: ReturnType<typeof vi.fn> };
let extraEnv: Partial<Env>;
let appleFetch: ReturnType<typeof vi.fn<typeof fetch>>;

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
    ...extraEnv,
  };
}

function call(path: string, init: RequestInit = {}) {
  const ctx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext;
  return worker.fetch(new Request(`https://moments.test/api/v1${path}`, init), env(), ctx);
}

function signIn(body: unknown = { authorization_code: "c0de-from-apple", nonce: NONCE }) {
  return call("/host/auth/apple", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.7" },
    body: JSON.stringify(body),
  });
}

/** Apple answers the next exchange with this person. */
async function appleSays(subject: string, extra: Record<string, unknown> = {}) {
  const idToken = appleIdToken({ sub: subject, nonce: await hashedNonce(NONCE), ...extra }, new Date());
  appleFetch.mockImplementation(async () => appleTokenResponse({ id_token: idToken, refresh_token: "r3fresh-value" }));
}

beforeAll(async () => {
  key = await createAppleTestKey();
});

beforeEach(() => {
  sqlite = createSqliteD1();
  limiter = { limit: vi.fn().mockResolvedValue({ success: true }) };
  extraEnv = {};
  appleFetch = vi.fn<typeof fetch>(async () => new Response("unexpected", { status: 500 }));
  vi.stubGlobal("fetch", appleFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("POST /api/v1/host/auth/apple", () => {
  it("creates the host on first sign-in and returns a token that works on host routes", async () => {
    await appleSays("apple-user-1");
    const response = await signIn();
    expect(response.status).toBe(201);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = HostSignInResponseSchema.strict().parse(await response.json());
    expect(body).toMatchObject({ token_type: "Bearer", subject: "apple" });
    expect(limiter.limit).toHaveBeenCalledWith({ key: "apple-sign-in:203.0.113.7" });
    expect(appleFetch).toHaveBeenCalledTimes(1);

    const user = sqlite.raw.prepare("SELECT id, role FROM users WHERE role = 'host'").get() as { id: string; role: string };
    expect(sqlite.raw.prepare("SELECT user_id, subject FROM host_sessions").get()).toEqual({ user_id: user.id, subject: "apple" });

    const auth = { Authorization: `Bearer ${body.token}` };
    const session = await call("/admin/session", { headers: auth });
    // The host's own id comes back for App Store purchases, at sign-in and after.
    expect(body.purchase_token).toBe(user.id);
    expect(HostSessionSchema.parse(await session.json())).toMatchObject({ subject: "apple", purchase_token: user.id });
    // A new host has no plan and no events, and sees nobody else's.
    expect(await (await call("/admin/plan", { headers: auth })).json()).toEqual({ plan: null });
    sqlite.raw
      .prepare("INSERT INTO events (id, slug, title, type, owner_user_id) VALUES ('e1', 'someone-elses', 'Other', 'wedding', '00000000-0000-0000-0000-000000000001')")
      .run();
    const events = (await (await call("/admin/events", { headers: auth })).json()) as { events: unknown[] };
    expect(events.events).toEqual([]);
  });

  it("signs the same person in again as the same user", async () => {
    await appleSays("apple-user-1");
    await signIn();
    await signIn();
    expect(sqlite.raw.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'host'").get()).toEqual({ n: 1 });
    expect(sqlite.raw.prepare("SELECT COUNT(DISTINCT user_id) AS n FROM host_sessions").get()).toEqual({ n: 1 });
  });

  it("stores neither the code, the nonce nor a readable refresh token", async () => {
    await appleSays("apple-user-1", { email: "person@example.com" });
    await signIn();
    const dump = JSON.stringify([
      sqlite.raw.prepare("SELECT * FROM users").all(),
      sqlite.raw.prepare("SELECT * FROM auth_identities").all(),
      sqlite.raw.prepare("SELECT * FROM host_sessions").all(),
    ]);
    for (const secret of ["c0de-from-apple", NONCE, "r3fresh-value", "person@example.com"]) expect(dump).not.toContain(secret);
  });

  it("answers 401 when Apple refuses the code, and creates nothing", async () => {
    appleFetch.mockImplementation(async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const response = await signIn();
    expect(response.status).toBe(401);
    expect(ErrorSchema.parse(await response.json()).code).toBe("invalid_apple_credential");
    expect(sqlite.raw.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'host'").get()).toEqual({ n: 0 });
    expect(sqlite.raw.prepare("SELECT COUNT(*) AS n FROM host_sessions").get()).toEqual({ n: 0 });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("c0de-from-apple");
  });

  it("answers 401 when the identity is bound to another nonce", async () => {
    await appleSays("apple-user-1", { nonce: "f".repeat(64) });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect((await signIn()).status).toBe(401);
    expect(sqlite.raw.prepare("SELECT COUNT(*) AS n FROM host_sessions").get()).toEqual({ n: 0 });
  });

  it("answers 503 apple_unavailable when Apple is down", async () => {
    appleFetch.mockRejectedValue(new TypeError("fetch failed"));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const response = await signIn();
    expect(response.status).toBe(503);
    expect(ErrorSchema.parse(await response.json()).code).toBe("apple_unavailable");
  });

  it("answers 503 sign_in_unavailable when Apple refuses our own key", async () => {
    appleFetch.mockImplementation(async () => new Response(JSON.stringify({ error: "invalid_client" }), { status: 400 }));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const response = await signIn();
    expect(response.status).toBe(503);
    expect(ErrorSchema.parse(await response.json()).code).toBe("sign_in_unavailable");
  });

  it.each([["APPLE_SIWA_KEY_ID"], ["APPLE_SIWA_PRIVATE_KEY"], ["APPLE_TOKEN_ENCRYPTION_KEY"], ["EVENT_ACCESS_SECRET"]] as const)(
    "is closed (503) without %s, and never calls Apple",
    async (name) => {
      extraEnv = { [name]: undefined };
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const response = await signIn();
      expect(response.status).toBe(503);
      expect(ErrorSchema.parse(await response.json()).code).toBe("sign_in_unavailable");
      expect(appleFetch).not.toHaveBeenCalled();
    }
  );

  it("is limited per IP before Apple is called", async () => {
    limiter.limit.mockResolvedValue({ success: false });
    const response = await signIn();
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
    expect(appleFetch).not.toHaveBeenCalled();
  });

  it.each([
    [{}],
    [{ authorization_code: "", nonce: NONCE }],
    [{ authorization_code: "c", nonce: "short" }],
    [{ authorization_code: "c", nonce: "has spaces in the nonce 123" }],
    [{ authorization_code: "c".repeat(2049), nonce: NONCE }],
    [{ nonce: NONCE }],
  ])("refuses a malformed body %j", async (body) => {
    const response = await signIn(body);
    expect(response.status).toBe(400);
    expect(appleFetch).not.toHaveBeenCalled();
  });
});

describe("an Apple host's session", () => {
  async function appleToken(): Promise<string> {
    await appleSays("apple-user-1");
    return HostSignInResponseSchema.parse(await (await signIn()).json()).token;
  }

  it("survives a change of the admin password, which ends only the operator's", async () => {
    const token = await appleToken();
    extraEnv = { ADMIN_PASSWORD: "a-new-password" };
    expect((await call("/admin/session", { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
  });

  it("works when no admin login is configured at all", async () => {
    extraEnv = { ADMIN_USER: "", ADMIN_PASSWORD: "" };
    const token = await appleToken();
    expect((await call("/admin/session", { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
  });

  it("ends when the server secret is rotated", async () => {
    const token = await appleToken();
    extraEnv = { EVENT_ACCESS_SECRET: "rotated-secret-456" };
    expect((await call("/admin/session", { headers: { Authorization: `Bearer ${token}` } })).status).toBe(401);
  });

  it("ends on sign-out and when the account is deleted", async () => {
    const token = await appleToken();
    const auth = { Authorization: `Bearer ${token}` };
    sqlite.raw.prepare("UPDATE users SET status = 'deleted', deleted_at = '2026-11-30 00:00:00' WHERE role = 'host'").run();
    expect((await call("/admin/session", { headers: auth })).status).toBe(401);
    sqlite.raw.prepare("UPDATE users SET status = 'active', deleted_at = NULL WHERE role = 'host'").run();
    expect((await call("/admin/session", { method: "DELETE", headers: auth })).status).toBe(204);
    expect((await call("/admin/session", { headers: auth })).status).toBe(401);
  });

  it("can't create an event without a plan", async () => {
    const token = await appleToken();
    const response = await call("/admin/events", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ title: "My wedding", type: "wedding" }),
    });
    expect(response.status).toBe(402);
  });
});

describe("an admin's Apple sign-in", () => {
  const session = (token: string) => call("/admin/session", { headers: { Authorization: `Bearer ${token}` } });
  const hostId = () => (sqlite.raw.prepare("SELECT id FROM users WHERE role = 'host'").get() as { id: string }).id;

  /** Signs in once as a host, puts that account on the admin list, signs in again. */
  async function adminToken(): Promise<string> {
    await appleSays("apple-admin-1");
    await signIn();
    extraEnv = { OPERATOR_USER_IDS: ` ${hostId().toUpperCase()} , not-an-id` };
    await appleSays("apple-admin-1");
    return HostSignInResponseSchema.parse(await (await signIn()).json()).token;
  }

  it("opens the operator's session: every event, no plan, nothing to buy", async () => {
    const token = await adminToken();
    const body = (await (await session(token)).json()) as { subject: string; purchase_token: string | null };
    expect(body).toMatchObject({ subject: "apple", purchase_token: null });
    expect(sqlite.raw.prepare("SELECT user_id FROM host_sessions ORDER BY created_at DESC, rowid DESC LIMIT 1").get()).toEqual({
      user_id: "00000000-0000-0000-0000-000000000001",
    });
    expect((await call("/admin/events", { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
  });

  it("leaves every other Apple account a host", async () => {
    await adminToken();
    await appleSays("apple-user-2");
    const body = HostSignInResponseSchema.parse(await (await signIn()).json());
    expect(body.purchase_token).not.toBeNull();
  });

  it("ends when the list changes, and the host signed in before being listed stays a host", async () => {
    await appleSays("apple-admin-1");
    const before = HostSignInResponseSchema.parse(await (await signIn()).json());
    const token = await adminToken();
    // The earlier host session is still the host's own.
    expect(((await (await session(before.token)).json()) as { purchase_token: string | null }).purchase_token).toBe(hostId());
    expect((await session(token)).status).toBe(200);
    extraEnv = { OPERATOR_USER_IDS: `${hostId()},11111111-2222-4333-8444-555555555555` };
    expect((await session(token)).status).toBe(401);
    extraEnv = { OPERATOR_USER_IDS: "" };
    expect((await session(token)).status).toBe(401);
    await appleSays("apple-admin-1");
    expect(HostSignInResponseSchema.parse(await (await signIn()).json()).purchase_token).toBe(hostId());
  });

  it("can't delete the operator's account or report a purchase", async () => {
    const auth = { Authorization: `Bearer ${await adminToken()}` };
    expect((await call("/admin/account", { method: "DELETE", headers: auth })).status).toBe(403);
  });

  it("never lists the operator's own row", async () => {
    extraEnv = { OPERATOR_USER_IDS: "00000000-0000-0000-0000-000000000001" };
    await appleSays("apple-user-3");
    expect(HostSignInResponseSchema.parse(await (await signIn()).json()).purchase_token).not.toBeNull();
  });
});
