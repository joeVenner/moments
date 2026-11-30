import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appleClientSecret,
  AppleSignInError,
  decryptRefreshToken,
  encryptRefreshToken,
  exchangeAppleCode,
  findOrCreateAppleUser,
  hashedNonce,
  isAppleSignInConfigured,
  revokeAppleToken,
} from "./appleSignIn";
import { APPLE_TEAM_ID, APP_BUNDLE_ID } from "./appleApp";
import { appleIdToken, appleTokenResponse, createAppleTestKey, type AppleTestKey } from "./testing/appleFakes";
import { createSqliteD1, type SqliteD1 } from "./testing/sqliteD1";

const NOW = new Date("2026-11-30T12:00:00Z");
const NONCE = "raw-nonce-0123456789abcdef";
let key: AppleTestKey;
let env: { APPLE_SIWA_KEY_ID: string; APPLE_SIWA_PRIVATE_KEY: string; APPLE_TOKEN_ENCRYPTION_KEY: string };
let sqlite: SqliteD1;

beforeAll(async () => {
  key = await createAppleTestKey();
});

beforeEach(() => {
  env = { APPLE_SIWA_KEY_ID: "TESTKEY123", APPLE_SIWA_PRIVATE_KEY: key.pem, APPLE_TOKEN_ENCRYPTION_KEY: "k".repeat(40) };
  sqlite = createSqliteD1();
});

function decodePart(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

async function exchange(response: Response | Error, nonce = NONCE) {
  const fetcher = vi.fn<typeof fetch>(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  const result = exchangeAppleCode(env, { authorizationCode: "c0de", rawNonce: nonce }, NOW, fetcher);
  return { result, fetcher };
}

describe("isAppleSignInConfigured", () => {
  it("needs the key id, the key and a long enough encryption key", () => {
    expect(isAppleSignInConfigured(env)).toBe(true);
    expect(isAppleSignInConfigured({ ...env, APPLE_SIWA_KEY_ID: "" })).toBe(false);
    expect(isAppleSignInConfigured({ ...env, APPLE_SIWA_PRIVATE_KEY: undefined })).toBe(false);
    expect(isAppleSignInConfigured({ ...env, APPLE_TOKEN_ENCRYPTION_KEY: "short" })).toBe(false);
  });
});

describe("appleClientSecret", () => {
  it("is an ES256 JWT for this team and app that Apple's copy of the key verifies", async () => {
    const jwt = await appleClientSecret(env, NOW);
    const [header, claims, signature] = jwt.split(".");
    expect(decodePart(header)).toEqual({ alg: "ES256", kid: "TESTKEY123" });
    const issuedAt = NOW.getTime() / 1000;
    expect(decodePart(claims)).toEqual({
      iss: APPLE_TEAM_ID,
      iat: issuedAt,
      exp: issuedAt + 300,
      aud: "https://appleid.apple.com",
      sub: APP_BUNDLE_ID,
    });
    const isValid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key.publicKey,
      Buffer.from(signature, "base64url"),
      new TextEncoder().encode(`${header}.${claims}`)
    );
    expect(isValid).toBe(true);
  });

  it("reads a key pasted with escaped line breaks", async () => {
    const escaped = key.pem.replace(/\n/g, "\\n");
    await expect(appleClientSecret({ ...env, APPLE_SIWA_PRIVATE_KEY: escaped }, NOW)).resolves.toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
  });

  it("reports an unreadable key without echoing it", async () => {
    const error = await appleClientSecret({ ...env, APPLE_SIWA_PRIVATE_KEY: "not-a-key-SECRETVALUE" }, NOW).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppleSignInError);
    expect((error as AppleSignInError).reason).toBe("misconfigured");
    expect(String((error as Error).message)).not.toContain("SECRETVALUE");
  });
});

describe("exchangeAppleCode", () => {
  it("sends the code and a client secret to Apple, and returns who signed in", async () => {
    const idToken = appleIdToken({ sub: "apple-user-1", nonce: await hashedNonce(NONCE) }, NOW);
    const { result, fetcher } = await exchange(appleTokenResponse({ id_token: idToken, refresh_token: "r3fresh" }));
    await expect(result).resolves.toEqual({ subject: "apple-user-1", refreshToken: "r3fresh" });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("https://appleid.apple.com/auth/token");
    const form = new URLSearchParams(String(init?.body));
    expect(form.get("client_id")).toBe(APP_BUNDLE_ID);
    expect(form.get("code")).toBe("c0de");
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("client_secret")).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
  });

  it("accepts an answer without a refresh token or an echoed nonce", async () => {
    const { result } = await exchange(appleTokenResponse({ id_token: appleIdToken({ sub: "apple-user-1" }, NOW) }));
    await expect(result).resolves.toEqual({ subject: "apple-user-1", refreshToken: null });
  });

  it.each([
    ["another app's audience", { aud: "com.example.other" }],
    ["another issuer", { iss: "https://evil.example" }],
    ["an expired token", { exp: NOW.getTime() / 1000 - 1 }],
    ["a sign-in from an hour ago", { iat: NOW.getTime() / 1000 - 3600 }],
    ["a token from the future", { iat: NOW.getTime() / 1000 + 600 }],
    ["someone else's nonce", { nonce: "f".repeat(64) }],
    ["a nonce that isn't text", { nonce: 7 }],
    ["no subject", { sub: "" }],
    ["an oversized subject", { sub: "s".repeat(256) }],
  ])("refuses %s", async (_name, claims) => {
    const idToken = appleIdToken({ sub: "apple-user-1", nonce: await hashedNonce(NONCE), ...claims }, NOW);
    const { result } = await exchange(appleTokenResponse({ id_token: idToken }));
    await expect(result).rejects.toMatchObject({ reason: "invalid_grant" });
  });

  it.each([
    [400, { error: "invalid_grant" }, "invalid_grant"],
    [400, { error: "invalid_client" }, "misconfigured"],
    [400, { error: "invalid_request" }, "invalid_grant"],
    [400, { error: "unauthorized_client" }, "misconfigured"],
    [400, "not json", "invalid_grant"],
    [403, {}, "misconfigured"],
    [500, {}, "apple_unavailable"],
    [503, "not json", "apple_unavailable"],
  ])("maps Apple's %i %j to %s", async (status, body, reason) => {
    const response = new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
    const { result } = await exchange(response);
    await expect(result).rejects.toMatchObject({ reason });
  });

  it("treats a network failure, and a 200 without an identity, as Apple being unavailable", async () => {
    await expect((await exchange(new TypeError("fetch failed"))).result).rejects.toMatchObject({ reason: "apple_unavailable" });
    await expect((await exchange(appleTokenResponse({}))).result).rejects.toMatchObject({ reason: "apple_unavailable" });
    await expect((await exchange(appleTokenResponse({ id_token: "a.b" }))).result).rejects.toMatchObject({
      reason: "apple_unavailable",
    });
  });

  it("never puts the code or a token in an error", async () => {
    const { result } = await exchange(new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }));
    const error = (await result.catch((e: unknown) => e)) as Error;
    expect(error.message).not.toContain("c0de");
  });
});

describe("revokeAppleToken", () => {
  it("posts the refresh token to Apple's revoke endpoint", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
    await revokeAppleToken(env, "r3fresh", NOW, fetcher);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("https://appleid.apple.com/auth/revoke");
    const form = new URLSearchParams(String(init?.body));
    expect(form.get("token")).toBe("r3fresh");
    expect(form.get("token_type_hint")).toBe("refresh_token");
    expect(form.get("client_id")).toBe(APP_BUNDLE_ID);
  });

  it("fails when Apple refuses", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 500 }));
    await expect(revokeAppleToken(env, "r3fresh", NOW, fetcher)).rejects.toMatchObject({ reason: "apple_unavailable" });
  });
});

describe("refresh tokens at rest", () => {
  it("round-trips, and never stores the token readable", async () => {
    const stored = await encryptRefreshToken(env, "apple-user-1", "r3fresh-token-value");
    expect(stored).toMatch(/^v1\.[\w-]+\.[\w-]+$/);
    expect(stored).not.toContain("r3fresh");
    expect(await decryptRefreshToken(env, "apple-user-1", stored)).toBe("r3fresh-token-value");
  });

  it("uses a fresh IV each time", async () => {
    const first = await encryptRefreshToken(env, "apple-user-1", "same");
    expect(await encryptRefreshToken(env, "apple-user-1", "same")).not.toBe(first);
  });

  it("can't be read under another key, on another person's row, or once altered", async () => {
    const stored = await encryptRefreshToken(env, "apple-user-1", "r3fresh");
    expect(await decryptRefreshToken({ ...env, APPLE_TOKEN_ENCRYPTION_KEY: "z".repeat(40) }, "apple-user-1", stored)).toBeNull();
    expect(await decryptRefreshToken(env, "apple-user-2", stored)).toBeNull();
    const [version, iv, ciphertext] = stored.split(".");
    const flipped = (ciphertext[0] === "A" ? "B" : "A") + ciphertext.slice(1);
    expect(await decryptRefreshToken(env, "apple-user-1", `${version}.${iv}.${flipped}`)).toBeNull();
    expect(await decryptRefreshToken(env, "apple-user-1", "v2.a.b")).toBeNull();
    expect(await decryptRefreshToken(env, "apple-user-1", "garbage")).toBeNull();
  });

  it("refuses to encrypt without a proper key", async () => {
    await expect(encryptRefreshToken({ ...env, APPLE_TOKEN_ENCRYPTION_KEY: "short" }, "s", "t")).rejects.toMatchObject({
      reason: "misconfigured",
    });
  });
});

describe("findOrCreateAppleUser", () => {
  const identity = { subject: "apple-user-1", refreshToken: "r3fresh" };

  it("creates a host with its own lowercase UUID on first sign-in", async () => {
    const { userId, isNew } = await findOrCreateAppleUser(sqlite.db, env, identity);
    expect(isNew).toBe(true);
    expect(userId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(userId).not.toContain("apple-user-1");
    expect(sqlite.raw.prepare("SELECT role, status FROM users WHERE id = ?").get(userId)).toEqual({ role: "host", status: "active" });
    const row = sqlite.raw.prepare("SELECT user_id, provider, subject, refresh_token_enc FROM auth_identities").get() as Record<
      string,
      string
    >;
    expect(row).toMatchObject({ user_id: userId, provider: "apple", subject: "apple-user-1" });
    expect(await decryptRefreshToken(env, "apple-user-1", row.refresh_token_enc)).toBe("r3fresh");
  });

  it("returns the same user next time and keeps the newest refresh token", async () => {
    const first = await findOrCreateAppleUser(sqlite.db, env, identity);
    const second = await findOrCreateAppleUser(sqlite.db, env, { ...identity, refreshToken: "newer" });
    expect(second).toEqual({ userId: first.userId, isNew: false });
    expect(sqlite.raw.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'host'").get()).toEqual({ n: 1 });
    const row = sqlite.raw.prepare("SELECT refresh_token_enc FROM auth_identities").get() as { refresh_token_enc: string };
    expect(await decryptRefreshToken(env, "apple-user-1", row.refresh_token_enc)).toBe("newer");
  });

  it("keeps the stored refresh token when Apple sends none", async () => {
    await findOrCreateAppleUser(sqlite.db, env, identity);
    await findOrCreateAppleUser(sqlite.db, env, { ...identity, refreshToken: null });
    const row = sqlite.raw.prepare("SELECT refresh_token_enc FROM auth_identities").get() as { refresh_token_enc: string };
    expect(await decryptRefreshToken(env, "apple-user-1", row.refresh_token_enc)).toBe("r3fresh");
  });

  it("gives different people different users", async () => {
    const first = await findOrCreateAppleUser(sqlite.db, env, identity);
    const second = await findOrCreateAppleUser(sqlite.db, env, { subject: "apple-user-2", refreshToken: null });
    expect(second.userId).not.toBe(first.userId);
  });

  it("starts a new account for someone whose old one was deleted", async () => {
    const first = await findOrCreateAppleUser(sqlite.db, env, identity);
    sqlite.raw.prepare("UPDATE users SET status = 'deleted', deleted_at = '2026-11-30 00:00:00' WHERE id = ?").run(first.userId);
    const second = await findOrCreateAppleUser(sqlite.db, env, identity);
    expect(second.isNew).toBe(true);
    expect(second.userId).not.toBe(first.userId);
    expect(sqlite.raw.prepare("SELECT user_id FROM auth_identities").all()).toEqual([{ user_id: second.userId }]);
  });

  it("ends with one user when two first sign-ins race", async () => {
    // The first lookup of each call sees nothing, as if both ran at once.
    let lookups = 0;
    const racing = {
      ...sqlite.db,
      batch: sqlite.db.batch.bind(sqlite.db),
      prepare(sql: string) {
        if (/FROM auth_identities i JOIN users/.test(sql) && lookups++ < 2) {
          return sqlite.db.prepare("SELECT 1 WHERE ?1 IS NULL");
        }
        return sqlite.db.prepare(sql);
      },
    } as unknown as D1Database;
    const first = await findOrCreateAppleUser(racing, env, identity);
    const second = await findOrCreateAppleUser(racing, env, identity);
    expect(second.userId).toBe(first.userId);
    expect(sqlite.raw.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'host'").get()).toEqual({ n: 1 });
  });

  it("allows one identity per person and provider", () => {
    sqlite.raw.prepare("INSERT INTO users (id, role) VALUES ('u1', 'host'), ('u2', 'host')").run();
    sqlite.raw.prepare("INSERT INTO auth_identities (id, user_id, provider, subject) VALUES ('i1', 'u1', 'apple', 's1')").run();
    expect(() =>
      sqlite.raw.prepare("INSERT INTO auth_identities (id, user_id, provider, subject) VALUES ('i2', 'u2', 'apple', 's1')").run()
    ).toThrow(/UNIQUE/);
    expect(() =>
      sqlite.raw.prepare("INSERT INTO auth_identities (id, user_id, provider, subject) VALUES ('i3', 'u1', 'apple', 's9')").run()
    ).toThrow(/UNIQUE/);
    expect(() =>
      sqlite.raw.prepare("INSERT INTO auth_identities (id, user_id, provider, subject) VALUES ('i4', 'u2', 'email', 's2')").run()
    ).toThrow(/CHECK/);
  });
});
