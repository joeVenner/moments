import { type AppleSignInEnv, decryptRefreshToken, isAppleSignInConfigured, revokeAppleToken } from "./appleSignIn";
import { sqlTimestamp } from "./events";

/**
 * Deletes a host's account (App Store rule 5.1.1(v): an app that creates
 * accounts must delete them from inside the app).
 *
 * At once: the user is marked deleted (every session stops working), the
 * sign-in identity and sessions are removed, the plan ends, and the host's
 * events disappear for guests and are dated for the hourly purge, which
 * deletes their photos and videos. What stays is the bare `users` row and
 * the ended plan rows, which hold no personal data.
 *
 * Not done here, because only Apple can: cancelling the subscription. The
 * app tells the host to do it in Settings before deleting.
 */
export async function deleteHostAccount(
  db: D1Database,
  env: AppleSignInEnv,
  userId: string,
  now: Date = new Date(),
  fetcher: typeof fetch = fetch
): Promise<void> {
  // Read before the identity row goes, used after: a deletion that fails
  // must not leave an account whose Apple sign-in is already revoked.
  const refreshToken = await storedRefreshToken(db, env, userId);
  const at = sqlTimestamp(now);
  await db.batch([
    // First, so nothing below can race a request from a still-valid session.
    db.prepare("UPDATE users SET status = 'deleted', deleted_at = ?2 WHERE id = ?1 AND role = 'host' AND status = 'active'").bind(userId, at),
    db.prepare("DELETE FROM host_sessions WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM auth_identities WHERE user_id = ?").bind(userId),
    // A later notice about this subscription then finds no owner, so it can
    // never write a plan for a deleted user.
    db.prepare("DELETE FROM store_subscriptions WHERE user_id = ?").bind(userId),
    db
      .prepare("UPDATE plans SET state = 'purged', pending_product_id = NULL, version = version + 1, updated_at = ?2 WHERE user_id = ?1 AND state != 'purged'")
      .bind(userId, at),
    db
      .prepare(
        `UPDATE events SET purge_after = ?2
         WHERE owner_user_id = ?1 AND kind IN ('main', 'test') AND archived_at IS NULL
           AND (purge_after IS NULL OR purge_after > ?2)`
      )
      .bind(userId, at),
  ]);
  if (refreshToken) await revokeAppleSignIn(env, refreshToken, now, fetcher);
}

/** A session must be this new to delete the account: a stolen older token can't. */
export const DELETE_ACCOUNT_SESSION_MAX_AGE_SECONDS = 10 * 60;

/** Whether a session opened at `createdAt` (SQL timestamp) is new enough to delete its account. */
export function canDeleteAccountWith(createdAt: string, now: Date = new Date()): boolean {
  const oldest = sqlTimestamp(new Date(now.getTime() - DELETE_ACCOUNT_SESSION_MAX_AGE_SECONDS * 1000));
  return createdAt >= oldest;
}

/** The host's Apple refresh token, or null: none stored, no key, or unreadable. */
async function storedRefreshToken(db: D1Database, env: AppleSignInEnv, userId: string): Promise<string | null> {
  try {
    const identity = await db
      .prepare("SELECT subject, refresh_token_enc FROM auth_identities WHERE user_id = ? AND provider = 'apple'")
      .bind(userId)
      .first<{ subject: string; refresh_token_enc: string | null }>();
    if (!identity?.refresh_token_enc || !isAppleSignInConfigured(env)) return null;
    return await decryptRefreshToken(env, identity.subject, identity.refresh_token_enc);
  } catch (error) {
    logRevokeFailure(error);
    return null;
  }
}

function logRevokeFailure(error: unknown): void {
  console.warn(JSON.stringify({ scope: "auth", event: "apple_revoke_failed", error: error instanceof Error ? error.name : "unknown" }));
}

/**
 * Ends Apple's authorization for the app, so it leaves the person's "Sign
 * in with Apple" list. Best effort: an outage at Apple, a missing key or a
 * token we can't read must not keep someone from deleting their account.
 */
async function revokeAppleSignIn(env: AppleSignInEnv, refreshToken: string, now: Date, fetcher: typeof fetch): Promise<void> {
  try {
    await revokeAppleToken(env, refreshToken, now, fetcher);
  } catch (error) {
    logRevokeFailure(error);
  }
}
