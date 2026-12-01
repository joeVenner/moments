import { timingSafeEqual } from "./eventAccess";
import { sqlTimestamp } from "./events";

/**
 * Sign-in sessions for hosts in the native app: the operator (admin
 * password) and hosts who used Sign in with Apple. A session is an opaque
 * bearer token: only its SHA-256 is stored, so a database copy can't be
 * replayed.
 */

export const HOST_SESSION_TTL_DAYS = 30;
/** How the session was opened: the admin password, or Sign in with Apple. */
export type HostSubject = "operator" | "apple";
export type HostRole = "host" | "operator";
/** The operator's user row (seeded by migration 0023). */
export const OPERATOR_USER_ID = "00000000-0000-0000-0000-000000000001";

export interface HostCredentialsEnv {
  ADMIN_USER?: string;
  ADMIN_PASSWORD?: string;
  /** Keys the credential tag; sessions are unavailable without it. */
  EVENT_ACCESS_SECRET?: string;
  /**
   * Account ids (`users.id`, comma-separated) of the hosts who are admins:
   * signing in with Apple opens the operator's session for them.
   */
  OPERATOR_USER_IDS?: string;
}

const USER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The admins' account ids, sorted; anything that isn't an account id is dropped. */
export function operatorUserIds(env: HostCredentialsEnv): string[] {
  const ids = (env.OPERATOR_USER_IDS ?? "")
    .split(",")
    .map((id) => id.trim().toLowerCase())
    // The operator's own row is never an Apple account.
    .filter((id) => USER_ID_PATTERN.test(id) && id !== OPERATOR_USER_ID);
  return [...new Set(ids)].sort();
}

/** Whose session an Apple sign-in opens: the operator's for an admin, else the host's own. */
export function appleSessionOwner(env: HostCredentialsEnv, userId: string): HostSessionOwner {
  return operatorUserIds(env).includes(userId)
    ? { userId: OPERATOR_USER_ID, subject: "apple", role: "operator" }
    : { userId, subject: "apple", role: "host" };
}

export interface HostSession {
  id: string;
  subject: HostSubject;
  /** Whose session it is (`users.id`). */
  userId: string;
  /** That user's role: the operator sees every event. */
  role: HostRole;
  expiresAt: string;
  /** When it was opened (UTC SQL timestamp): deleting the account needs a recent one. */
  createdAt: string;
}

const TOKEN_PREFIX = "hs_";
/** "hs_" + 32 random bytes as unpadded base64url (43 characters). */
const TOKEN_PATTERN = /^hs_[A-Za-z0-9_-]{43}$/;
const encoder = new TextEncoder();

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The token has 256 bits of entropy, so unkeyed SHA-256 can't be reversed. */
async function hashToken(token: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", encoder.encode(token)));
}

/**
 * HMAC of a username and password under the server secret. Length-prefixed
 * so no two pairs share an input; domain-separated from the secret's other
 * uses (access grants, media grants, IP hashing).
 */
async function credentialTag(secret: string, username: string, password: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const message = `host-credentials:${username.length}:${username}\0${password}`;
  return toHex(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
}

/**
 * The tag a live session of this kind must carry, or null when that kind of
 * sign-in is not set up. The operator's follows the admin credentials, so
 * changing the password ends the operator's sessions and nobody else's. An
 * Apple host's follows only the server secret. An admin's (Apple sign-in,
 * operator role) also follows the list of admins: changing the list ends
 * every admin's session, and only those still on it can sign in again.
 * Changing the admin password does not end an admin's Apple session: the
 * list (or the server secret) is what ends those.
 */
async function sessionTag(env: HostCredentialsEnv, subject: HostSubject, role: HostRole): Promise<string | null> {
  const secret = env.EVENT_ACCESS_SECRET;
  if (!secret) return null;
  if (subject === "apple") {
    const admins = operatorUserIds(env);
    if (role === "operator" && admins.length === 0) return null;
    const message = role === "operator" ? `host-apple-operator:${admins.join(",")}` : "host-apple-session";
    const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return toHex(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
  }
  if (!env.ADMIN_USER || !env.ADMIN_PASSWORD) return null;
  return credentialTag(secret, env.ADMIN_USER, env.ADMIN_PASSWORD);
}

/** Whose session to open. */
export interface HostSessionOwner {
  userId: string;
  subject: HostSubject;
  role: HostRole;
}

const OPERATOR: HostSessionOwner = { userId: OPERATOR_USER_ID, subject: "operator", role: "operator" };

export function isHostSignInConfigured(env: HostCredentialsEnv): boolean {
  return Boolean(env.EVENT_ACCESS_SECRET && env.ADMIN_USER && env.ADMIN_PASSWORD);
}

/** Opens a session (the operator's unless `owner` says otherwise). The raw token is returned once. */
export async function createHostSession(
  db: D1Database,
  env: HostCredentialsEnv,
  now: Date = new Date(),
  owner: HostSessionOwner = OPERATOR
): Promise<{ token: string; session: HostSession }> {
  const tag = await sessionTag(env, owner.subject, owner.role);
  if (!tag) throw new Error("host sign-in is not configured");
  const token = TOKEN_PREFIX + base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const session: HostSession = {
    id: crypto.randomUUID(),
    subject: owner.subject,
    userId: owner.userId,
    role: owner.role,
    expiresAt: sqlTimestamp(new Date(now.getTime() + HOST_SESSION_TTL_DAYS * 86_400_000)),
    createdAt: sqlTimestamp(now),
  };
  await db.batch([
    db.prepare("DELETE FROM host_sessions WHERE expires_at <= ?").bind(sqlTimestamp(now)),
    db
      .prepare(
        "INSERT INTO host_sessions (id, token_hash, subject, user_id, credential_tag, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      )
      .bind(session.id, await hashToken(token), session.subject, session.userId, tag, session.createdAt, session.expiresAt),
  ]);
  return { token, session };
}

/**
 * The live session for a presented token, or null: unknown, signed out,
 * expired, or opened with credentials (or a server secret) that have since
 * changed.
 */
export async function resolveHostSession(
  db: D1Database,
  env: HostCredentialsEnv,
  token: string,
  now: Date = new Date()
): Promise<HostSession | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  // Every session belongs to an active user: a deleted account's sessions stop
  // working at once, and a row without a user (left by code older than 0023)
  // matches no one, so it is refused rather than guessed to be the operator's.
  const row = await db
    .prepare(
      `SELECT s.id, s.subject, s.user_id, u.role, s.credential_tag, s.expires_at, s.created_at
       FROM host_sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?1 AND s.expires_at > ?2 AND u.status = 'active'`
    )
    .bind(await hashToken(token), sqlTimestamp(now))
    .first<{ id: string; subject: HostSubject; user_id: string; role: HostRole; credential_tag: string; expires_at: string; created_at: string }>();
  if (!row) return null;
  const tag = await sessionTag(env, row.subject, row.role);
  if (!tag || !timingSafeEqual(row.credential_tag, tag)) return null;
  return { id: row.id, subject: row.subject, userId: row.user_id, role: row.role, expiresAt: row.expires_at, createdAt: row.created_at };
}

export async function deleteHostSession(db: D1Database, sessionId: string): Promise<void> {
  await db.prepare("DELETE FROM host_sessions WHERE id = ?").bind(sessionId).run();
}

/** The token from `Authorization: Bearer <token>`, or null. */
export function bearerToken(header: string | undefined): string | null {
  const match = /^Bearer ([^\s]+)$/.exec(header ?? "");
  return match ? match[1] : null;
}
