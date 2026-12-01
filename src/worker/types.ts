// Minimal local shape for the Rate Limiting binding — the stable
// @cloudflare/workers-types export doesn't include it (only the
// "experimental" subpath does), so we declare just what we call.
export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
  ASSETS: Fetcher;
  ADMIN_USER: string;
  ADMIN_PASSWORD: string;
  ADMIN_AUTH_LIMITER: RateLimit;
  /** Per event and device (guest session, else IP). Optional so tests and
   * older configs run without it; production config declares it. */
  REACTION_LIMITER?: RateLimit;
  /** Highlights and leaderboard, which read the whole event: per event and
   * IP. Optional like REACTION_LIMITER. */
  GUEST_READ_LIMITER?: RateLimit;
  /** v1 upload session routes, per guest (new sessions, part URLs, status, abort). */
  UPLOAD_LIMITER?: RateLimit;
  /** Guest joins (web and v1), per event and IP: each join can mint a guest. */
  JOIN_LIMITER?: RateLimit;
  // Optional: AI banner generation is inert (returns 501) when unset.
  OPENAI_API_KEY?: string;
  // Optional: presigned large direct-to-R2 uploads are inert (returns 501)
  // unless all three S3 credentials are set. See presign.ts / .agent P3.1.
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_S3_ENDPOINT?: string;
  R2_BUCKET_NAME?: string;
  // Optional Cloudflare Stream direct-creator upload configuration. Account ID
  // and customer code are non-secret; the token must be a Worker secret.
  STREAM_ACCOUNT_ID?: string;
  STREAM_API_TOKEN?: string;
  STREAM_CUSTOMER_CODE?: string;
  /** Stream signing key id + base64 `jwk` from POST /stream/keys. Both set = private-event videos use signed URLs. */
  STREAM_SIGNING_KEY_ID?: string;
  STREAM_SIGNING_JWK?: string;
  // HMAC key for signed private-event access grants (eventAccess.ts). When
  // unset, unlocking a private event fails closed with 503.
  EVENT_ACCESS_SECRET?: string;
  // "true" makes a claimed nickname joinable only with its own guest token
  // (guestIdentity.ts). Off until the web and iOS clients all send tokens.
  GUEST_TOKENS_ENFORCED?: string;
  /** Oldest iOS build number the v1 API accepts; older builds get 426. Unset = no minimum. */
  MIN_IOS_BUILD?: string;
  /** Sign in with Apple (appleSignIn.ts). All three set = hosts can sign in with Apple; else 503. */
  APPLE_SIWA_KEY_ID?: string;
  /** The Sign in with Apple key's `.p8` contents (PEM). */
  APPLE_SIWA_PRIVATE_KEY?: string;
  /** Encrypts stored Apple refresh tokens: a random string of 32+ characters, separate from EVENT_ACCESS_SECRET. */
  APPLE_TOKEN_ENCRYPTION_KEY?: string;
  /** Account ids of the hosts who are admins (comma-separated); see hostSessions.ts. */
  OPERATOR_USER_IDS?: string;
  /** App Store Server API (appStoreApi.ts). All three set = purchases can be checked with Apple; else 503. */
  APP_STORE_ISSUER_ID?: string;
  APP_STORE_KEY_ID?: string;
  /** The In-App Purchase key's `.p8` contents (PEM). */
  APP_STORE_PRIVATE_KEY?: string;
  /** "off" refuses sandbox purchases (TestFlight, App Review, sandbox testers). Unset: accepted. */
  APP_STORE_SANDBOX?: string;
  /** App Store notifications, per IP. Optional like the other limiters. */
  STORE_NOTIFICATION_LIMITER?: RateLimit;
  /** Numeric App Store id; turns on the Smart App Banner on event pages. Unset until the app is listed. */
  APP_STORE_ID?: string;
}

export interface EventRow {
  id: string;
  slug: string;
  title: string;
  type: string;
  main_characters: string | null;
  description: string | null;
  cover_image_url: string | null;
  created_at: string;
  starts_at: string | null;
  expires_at: string | null;
  /** New uploads stop here (migration 0015); null = expires_at. */
  uploads_close_at: string | null;
  /** Event is purged here (migration 0015); null = expires_at. */
  purge_after: string | null;
  archived_at: string | null;
  access_mode: "public" | "private";
  access_pin_hash: string | null;
  access_pin_salt: string | null;
  invite_token: string | null;
  access_version: number;
  /** The host who owns it (`users.id`); never sent to guests. */
  owner_user_id: string | null;
  /** For billing (migration 0026): before plans, the operator's, or a plan's main or test event. */
  kind: "legacy" | "operator" | "main" | "test";
}

export interface MomentRow {
  id: string;
  event_id: string;
  uploader_name: string;
  media_url: string;
  caption: string | null;
  points_awarded: number;
  created_at: string;
  size_bytes: number | null;
  mime_type: string | null;
  moderation_status: "approved" | "hidden";
  /** The guest who shared it (0020). Web `SELECT *` responses strip it (webUploader.ts
   *  guestMoment); the app feed sends it as `uploader_id` (feed.ts), like the leaderboard. */
  participant_id?: string | null;
  /** Global upload order (migration 0011, trigger-assigned). */
  seq?: number | null;
  /** Bumped on insert, hide/unhide and caption edits. */
  change_seq?: number | null;
  /** Media metadata (migration 0013); null until known. */
  width?: number | null;
  height?: number | null;
  duration_ms?: number | null;
  blurhash?: string | null;
  thumb_key?: string | null;
  display_key?: string | null;
  poster_key?: string | null;
  reaction_count?: number;
  reacted?: number;
}

export interface ParticipantRow {
  id: string;
  event_id: string;
  nickname: string;
  avatar_seed: string | null;
  joined_at: string;
  claimed_at: string | null;
}

export interface LeaderboardEntry {
  uploader_name: string;
  total_points: number;
  moment_count: number;
}

/** A resumable multipart upload in flight. See migrations/0004_uploads.sql. */
export interface UploadRow {
  id: string;
  event_id: string;
  uploader_name: string;
  key: string;
  upload_id: string;
  content_type: string | null;
  size_bytes: number;
  /** Set on v1 (app) sessions, which only the v1 routes may finish or abort. */
  client_upload_id: string | null;
  /** The guest who opened it (from their token); null for tokenless web rows. */
  participant_id: string | null;
  status: "open" | "completed" | "aborted";
  created_at: string;
  completed_at: string | null;
}
