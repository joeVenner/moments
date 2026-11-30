import { APPLE_TEAM_ID, APP_BUNDLE_ID } from "./appleApp";
import { timingSafeEqual } from "./eventAccess";

/**
 * Sign in with Apple, server side.
 *
 * The app sends the one-time authorization code Apple gave it and the nonce
 * it asked Apple to bind into the sign-in. The server exchanges the code
 * with Apple (`/auth/token`), which proves three things at once: the code
 * was issued to this app, it was never used before (Apple accepts a code
 * once, for five minutes), and the identity that comes back is Apple's own
 * answer over TLS. That is why the identity token the app holds is not sent
 * or trusted: Apple's reply carries the same token, and it can't be forged
 * or replayed by a client.
 *
 * The refresh token Apple returns is kept encrypted, only so the sign-in
 * can be revoked when the account is deleted (an App Store requirement).
 */

const APPLE_ISSUER = "https://appleid.apple.com";
const APPLE_TOKEN_URL = "https://appleid.apple.com/auth/token";
const APPLE_REVOKE_URL = "https://appleid.apple.com/auth/revoke";
/** How long the client secret we sign for one call to Apple stays valid. */
const CLIENT_SECRET_TTL_SECONDS = 300;
/** Apple's answer must describe a sign-in that just happened. */
const MAX_IDENTITY_AGE_SECONDS = 600;
const CLOCK_SKEW_SECONDS = 60;
const APPLE_TIMEOUT_MS = 8_000;
const MIN_ENCRYPTION_KEY_LENGTH = 32;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface AppleSignInEnv {
  /** Key ID of the Sign in with Apple key (Certificates, Identifiers & Profiles > Keys). */
  APPLE_SIWA_KEY_ID?: string;
  /** That key's `.p8` file contents (PEM). */
  APPLE_SIWA_PRIVATE_KEY?: string;
  /** Encrypts stored Apple refresh tokens; any random string of 32+ characters. */
  APPLE_TOKEN_ENCRYPTION_KEY?: string;
}

export type AppleSignInFailure =
  /** The code or nonce is wrong, expired or already used: the app should start over. */
  | "invalid_grant"
  /** Apple didn't answer, or answered with a server error. */
  | "apple_unavailable"
  /** Apple refused our own credentials: the key, key id or bundle id is wrong. */
  | "misconfigured";

export class AppleSignInError extends Error {
  constructor(
    readonly reason: AppleSignInFailure,
    detail: string
  ) {
    super(`Sign in with Apple failed: ${detail}`);
    this.name = "AppleSignInError";
  }
}

export interface AppleIdentity {
  /** Apple's stable id for this person in this developer team. */
  subject: string;
  refreshToken: string | null;
}

export function isAppleSignInConfigured(env: AppleSignInEnv): boolean {
  return Boolean(
    env.APPLE_SIWA_KEY_ID &&
      env.APPLE_SIWA_PRIVATE_KEY &&
      env.APPLE_TOKEN_ENCRYPTION_KEY &&
      env.APPLE_TOKEN_ENCRYPTION_KEY.length >= MIN_ENCRYPTION_KEY_LENGTH
  );
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return null;
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
    return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * A `.p8` file's key. Accepts the PEM as pasted into `wrangler secret put`,
 * with real line breaks or the two characters `\n`.
 */
async function importPrivateKey(pem: string): Promise<CryptoKey> {
  const body = pem
    .replace(/\\n/g, "\n")
    .replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const der = Uint8Array.from(atob(body), (char) => char.charCodeAt(0));
  return crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
}

/**
 * The short-lived ES256 JWT Apple wants as `client_secret`. WebCrypto's
 * ECDSA signature is already the raw r||s form a JWS carries.
 */
export async function appleClientSecret(env: AppleSignInEnv, now: Date): Promise<string> {
  if (!env.APPLE_SIWA_KEY_ID || !env.APPLE_SIWA_PRIVATE_KEY) throw new AppleSignInError("misconfigured", "no signing key");
  const issuedAt = Math.floor(now.getTime() / 1000);
  const header = base64Url(encoder.encode(JSON.stringify({ alg: "ES256", kid: env.APPLE_SIWA_KEY_ID })));
  const claims = base64Url(
    encoder.encode(
      JSON.stringify({
        iss: APPLE_TEAM_ID,
        iat: issuedAt,
        exp: issuedAt + CLIENT_SECRET_TTL_SECONDS,
        aud: APPLE_ISSUER,
        sub: APP_BUNDLE_ID,
      })
    )
  );
  let key: CryptoKey;
  try {
    key = await importPrivateKey(env.APPLE_SIWA_PRIVATE_KEY);
  } catch {
    // Never the key material, not even its length.
    throw new AppleSignInError("misconfigured", "the signing key can't be read");
  }
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(`${header}.${claims}`));
  return `${header}.${claims}.${base64Url(new Uint8Array(signature))}`;
}

/** What the app passes to Apple as the request's nonce: the SHA-256 of its raw nonce, in hex. */
export async function hashedNonce(rawNonce: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", encoder.encode(rawNonce)));
}

function tokenClaims(idToken: unknown): Record<string, unknown> | null {
  if (typeof idToken !== "string") return null;
  const parts = idToken.split(".");
  if (parts.length !== 3) return null;
  const bytes = fromBase64Url(parts[1]);
  if (!bytes) return null;
  try {
    const parsed: unknown = JSON.parse(decoder.decode(bytes));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Checks the identity Apple returned for a code: issued by Apple, for this
 * app, just now, and (when Apple echoes one) bound to the nonce the app chose. The signature is not
 * checked again: the token came from Apple's token endpoint over TLS, in
 * answer to our own authenticated request.
 */
async function identityFromIdToken(idToken: unknown, rawNonce: string, now: Date): Promise<string> {
  const claims = tokenClaims(idToken);
  if (!claims) throw new AppleSignInError("apple_unavailable", "no identity token in Apple's answer");
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const { iss, aud, exp, iat, sub, nonce } = claims;
  if (iss !== APPLE_ISSUER) throw new AppleSignInError("invalid_grant", "wrong issuer");
  if (aud !== APP_BUNDLE_ID) throw new AppleSignInError("invalid_grant", "issued to another app");
  if (typeof exp !== "number" || exp <= nowSeconds) throw new AppleSignInError("invalid_grant", "expired");
  if (typeof iat !== "number" || iat > nowSeconds + CLOCK_SKEW_SECONDS || iat < nowSeconds - MAX_IDENTITY_AGE_SECONDS) {
    throw new AppleSignInError("invalid_grant", "not a fresh sign-in");
  }
  // A nonce Apple echoes back must be the app's. When Apple's answer carries
  // none, the exchange itself already proved the code was unused and ours.
  if (nonce !== undefined && (typeof nonce !== "string" || !timingSafeEqual(nonce, await hashedNonce(rawNonce)))) {
    throw new AppleSignInError("invalid_grant", "nonce mismatch");
  }
  if (typeof sub !== "string" || sub.length === 0 || sub.length > 255) {
    throw new AppleSignInError("invalid_grant", "no subject");
  }
  return sub;
}

async function postForm(fetcher: typeof fetch, url: string, form: Record<string, string>): Promise<Response> {
  try {
    return await fetcher(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(APPLE_TIMEOUT_MS),
    });
  } catch {
    throw new AppleSignInError("apple_unavailable", "no answer from Apple");
  }
}

/**
 * Exchanges an authorization code with Apple and returns who signed in.
 * Throws AppleSignInError; never logs or returns the code or any token.
 */
export async function exchangeAppleCode(
  env: AppleSignInEnv,
  input: { authorizationCode: string; rawNonce: string },
  now: Date = new Date(),
  fetcher: typeof fetch = fetch
): Promise<AppleIdentity> {
  const response = await postForm(fetcher, APPLE_TOKEN_URL, {
    client_id: APP_BUNDLE_ID,
    client_secret: await appleClientSecret(env, now),
    code: input.authorizationCode,
    grant_type: "authorization_code",
  });
  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = await response.json();
    if (typeof parsed === "object" && parsed !== null) body = parsed as Record<string, unknown>;
  } catch {
    // Not JSON: handled by the status below.
  }
  if (!response.ok) {
    if (response.status >= 500) throw new AppleSignInError("apple_unavailable", `Apple answered ${response.status}`);
    // Our own credentials were refused: a server fault, worth an error log.
    if (body.error === "invalid_client" || body.error === "unauthorized_client" || response.status !== 400) {
      throw new AppleSignInError("misconfigured", `Apple answered ${response.status}`);
    }
    // Every other 400 (invalid_grant, invalid_request) is about the code the app sent.
    throw new AppleSignInError("invalid_grant", "Apple refused the code");
  }
  const subject = await identityFromIdToken(body.id_token, input.rawNonce, now);
  const refreshToken = typeof body.refresh_token === "string" && body.refresh_token.length > 0 ? body.refresh_token : null;
  return { subject, refreshToken };
}

/** Ends Apple's authorization for a stored refresh token (account deletion). */
export async function revokeAppleToken(
  env: AppleSignInEnv,
  refreshToken: string,
  now: Date = new Date(),
  fetcher: typeof fetch = fetch
): Promise<void> {
  const response = await postForm(fetcher, APPLE_REVOKE_URL, {
    client_id: APP_BUNDLE_ID,
    client_secret: await appleClientSecret(env, now),
    token: refreshToken,
    token_type_hint: "refresh_token",
  });
  if (!response.ok) {
    throw new AppleSignInError(response.status >= 500 ? "apple_unavailable" : "misconfigured", `Apple answered ${response.status}`);
  }
}

// ---------------------------------------------------------------------------
// Refresh tokens at rest: AES-256-GCM under a key derived from its own
// secret (not EVENT_ACCESS_SECRET), bound to the Apple subject so a
// ciphertext copied onto another row doesn't decrypt.

const CIPHERTEXT_VERSION = "v1";

async function encryptionKey(env: AppleSignInEnv): Promise<CryptoKey> {
  const secret = env.APPLE_TOKEN_ENCRYPTION_KEY;
  if (!secret || secret.length < MIN_ENCRYPTION_KEY_LENGTH) throw new AppleSignInError("misconfigured", "no encryption key");
  const material = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: encoder.encode("apple-refresh-token") },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function encryptRefreshToken(env: AppleSignInEnv, subject: string, refreshToken: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(subject) },
    await encryptionKey(env),
    encoder.encode(refreshToken)
  );
  return `${CIPHERTEXT_VERSION}.${base64Url(iv)}.${base64Url(new Uint8Array(ciphertext))}`;
}

/** The stored token, or null when it can't be read (wrong key, wrong row, damaged). */
export async function decryptRefreshToken(env: AppleSignInEnv, subject: string, stored: string): Promise<string | null> {
  const [version, encodedIv, encodedCiphertext, ...rest] = stored.split(".");
  if (version !== CIPHERTEXT_VERSION || rest.length > 0) return null;
  const iv = fromBase64Url(encodedIv ?? "");
  const ciphertext = fromBase64Url(encodedCiphertext ?? "");
  if (!iv || iv.length !== 12 || !ciphertext) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: encoder.encode(subject) },
      await encryptionKey(env),
      ciphertext
    );
    return decoder.decode(plain);
  } catch (error) {
    if (error instanceof AppleSignInError) throw error;
    return null;
  }
}

// ---------------------------------------------------------------------------
// Users

interface IdentityRow {
  id: string;
  user_id: string;
  status: "active" | "deleted";
}

function findIdentity(db: D1Database, subject: string): Promise<IdentityRow | null> {
  return db
    .prepare(
      `SELECT i.id, i.user_id, u.status FROM auth_identities i JOIN users u ON u.id = i.user_id
       WHERE i.provider = 'apple' AND i.subject = ?`
    )
    .bind(subject)
    .first<IdentityRow>();
}

/**
 * The user for an Apple identity, created on first sign-in. A user's id is
 * a new lowercase UUID (later the App Store appAccountToken), never Apple's
 * subject. Two first sign-ins at once (two devices) end with one user: the
 * loser's insert fails on the unique identity and it reads the winner's.
 */
export async function findOrCreateAppleUser(
  db: D1Database,
  env: AppleSignInEnv,
  identity: AppleIdentity
): Promise<{ userId: string; isNew: boolean }> {
  const encrypted = identity.refreshToken ? await encryptRefreshToken(env, identity.subject, identity.refreshToken) : null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const existing = await findIdentity(db, identity.subject);
    if (existing?.status === "active") {
      if (encrypted) {
        await db.prepare("UPDATE auth_identities SET refresh_token_enc = ? WHERE id = ?").bind(encrypted, existing.id).run();
      }
      return { userId: existing.user_id, isNew: false };
    }
    const userId = crypto.randomUUID();
    try {
      await db.batch([
        // Deleting an account removes its identity; one left behind would
        // block this person from ever coming back, so it goes here too.
        db
          .prepare(
            `DELETE FROM auth_identities WHERE provider = 'apple' AND subject = ?
             AND user_id IN (SELECT id FROM users WHERE status = 'deleted')`
          )
          .bind(identity.subject),
        db.prepare("INSERT INTO users (id, role) VALUES (?, 'host')").bind(userId),
        db
          .prepare("INSERT INTO auth_identities (id, user_id, provider, subject, refresh_token_enc) VALUES (?, ?, 'apple', ?, ?)")
          .bind(crypto.randomUUID(), userId, identity.subject, encrypted),
      ]);
      return { userId, isNew: true };
    } catch (error) {
      // Lost a race with another first sign-in: read the winner's row.
      if (attempt === 0 && /UNIQUE/i.test(String(error))) continue;
      throw error;
    }
  }
  throw new Error("could not create the Apple user");
}
