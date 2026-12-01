import { APP_BUNDLE_ID } from "./appleApp";
import { AppleKeyError, signAppleJwt, unverifiedClaims } from "./appleJwt";
import type { AppleStatus } from "./storeReconcile";

/**
 * The App Store Server API: what Apple says about a transaction and about a
 * subscription, asked with our own signed request. Everything the billing
 * code believes comes from here; nothing a client or a notification says is
 * trusted beyond "go and ask about this id".
 *
 * Apple's answers carry signed (JWS) payloads. Their signatures are not
 * checked again: they arrive over TLS from Apple's host in answer to a
 * request authenticated with our key.
 */

const PRODUCTION_HOST = "https://api.storekit.itunes.apple.com";
const SANDBOX_HOST = "https://api.storekit-sandbox.itunes.apple.com";
const TOKEN_TTL_SECONDS = 300;
const TIMEOUT_MS = 8_000;
/** Apple's transaction ids are decimal numbers. */
export const TRANSACTION_ID = /^\d{1,32}$/;

export type StoreEnvironment = "Production" | "Sandbox";

export interface AppStoreEnv {
  /** Issuer ID (App Store Connect > Users and Access > Integrations > In-App Purchase). */
  APP_STORE_ISSUER_ID?: string;
  /** Key ID of the In-App Purchase key. */
  APP_STORE_KEY_ID?: string;
  /** That key's `.p8` contents (PEM). */
  APP_STORE_PRIVATE_KEY?: string;
  /** "off" refuses sandbox purchases (TestFlight, App Review, sandbox testers). Default: accepted. */
  APP_STORE_SANDBOX?: string;
}

export type AppStoreFailure =
  /** Apple didn't answer, or answered with a server error or a rate limit. */
  | "unavailable"
  /** Apple refused our credentials, or the secrets are missing or unreadable. */
  | "misconfigured";

export class AppStoreError extends Error {
  constructor(
    readonly reason: AppStoreFailure,
    detail: string,
    /** Apple's HTTP status, when it answered: safe to log. */
    readonly status?: number
  ) {
    super(`App Store Server API: ${detail}`);
    this.name = "AppStoreError";
  }
}

export interface AppleTransaction {
  environment: StoreEnvironment;
  transactionId: string;
  originalTransactionId: string;
  bundleId: string;
  /** Apple's product id (`products.app_store_product_id`). */
  appleProductId: string;
  kind: "subscription" | "consumable" | "other";
  purchasedAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  /** The host's user id the app attached to the purchase, lowercased; null when it attached none. */
  appAccountToken: string | null;
}

export interface AppleSubscription {
  environment: StoreEnvironment;
  status: AppleStatus;
  latest: AppleTransaction;
  autoRenew: boolean;
  renewalAppleProductId: string | null;
  graceEndsAt: Date | null;
}

export function isAppStoreConfigured(env: AppStoreEnv): boolean {
  return Boolean(env.APP_STORE_ISSUER_ID && env.APP_STORE_KEY_ID && env.APP_STORE_PRIVATE_KEY);
}

async function bearer(env: AppStoreEnv, now: Date): Promise<string> {
  if (!env.APP_STORE_ISSUER_ID || !env.APP_STORE_KEY_ID || !env.APP_STORE_PRIVATE_KEY) {
    throw new AppStoreError("misconfigured", "secrets are not set");
  }
  const issuedAt = Math.floor(now.getTime() / 1000);
  try {
    return await signAppleJwt(
      env.APP_STORE_PRIVATE_KEY,
      { kid: env.APP_STORE_KEY_ID, typ: "JWT" },
      { iss: env.APP_STORE_ISSUER_ID, iat: issuedAt, exp: issuedAt + TOKEN_TTL_SECONDS, aud: "appstoreconnect-v1", bid: APP_BUNDLE_ID }
    );
  } catch (error) {
    if (error instanceof AppleKeyError) throw new AppStoreError("misconfigured", "the signing key can't be read");
    throw error;
  }
}

/** The JSON body, or null when Apple has no such transaction in this environment. */
async function get(
  env: AppStoreEnv,
  host: string,
  path: string,
  now: Date,
  fetcher: typeof fetch
): Promise<Record<string, unknown> | null> {
  let response: Response;
  try {
    response = await fetcher(`${host}${path}`, {
      headers: { Authorization: `Bearer ${await bearer(env, now)}`, Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof AppStoreError) throw error;
    throw new AppStoreError("unavailable", "no answer from Apple");
  }
  if (response.status === 404) return null;
  if (response.status === 401 || response.status === 403) throw new AppStoreError("misconfigured", `Apple answered ${response.status}`, response.status);
  if (!response.ok) throw new AppStoreError("unavailable", `Apple answered ${response.status}`, response.status);
  try {
    const parsed: unknown = await response.json();
    if (typeof parsed === "object" && parsed !== null) return parsed as Record<string, unknown>;
  } catch {
    // Falls through.
  }
  throw new AppStoreError("unavailable", "Apple's answer wasn't JSON");
}

/** Apple's dates are milliseconds; the schema keeps whole seconds. */
function date(value: unknown): Date | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? new Date(Math.floor(value / 1000) * 1000) : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= 255 ? value : null;
}

function transactionKind(type: unknown): AppleTransaction["kind"] {
  if (type === "Auto-Renewable Subscription") return "subscription";
  if (type === "Consumable") return "consumable";
  return "other";
}

function parseTransaction(jws: unknown, environment: StoreEnvironment): AppleTransaction | null {
  const claims = unverifiedClaims(jws);
  if (!claims) return null;
  const transactionId = text(claims.transactionId);
  const originalTransactionId = text(claims.originalTransactionId);
  const bundleId = text(claims.bundleId);
  const appleProductId = text(claims.productId);
  const purchasedAt = date(claims.purchaseDate);
  if (!transactionId || !originalTransactionId || !bundleId || !appleProductId || !purchasedAt) return null;
  return {
    environment,
    transactionId,
    originalTransactionId,
    bundleId,
    appleProductId,
    kind: transactionKind(claims.type),
    purchasedAt,
    expiresAt: date(claims.expiresDate),
    revokedAt: date(claims.revocationDate),
    appAccountToken: text(claims.appAccountToken)?.toLowerCase() ?? null,
  };
}

function hosts(env: AppStoreEnv): [StoreEnvironment, string][] {
  const all: [StoreEnvironment, string][] = [
    ["Production", PRODUCTION_HOST],
    ["Sandbox", SANDBOX_HOST],
  ];
  return env.APP_STORE_SANDBOX === "off" ? all.slice(0, 1) : all;
}

/**
 * One transaction by id: production first, then the sandbox (TestFlight and
 * App Review buy there, against the production server). Null when Apple
 * knows no such transaction for this app, or its answer can't be read.
 */
export async function getTransaction(
  env: AppStoreEnv,
  transactionId: string,
  now: Date = new Date(),
  fetcher: typeof fetch = fetch
): Promise<AppleTransaction | null> {
  if (!TRANSACTION_ID.test(transactionId)) return null;
  // Apple's production API refuses (401) every request for an app that has
  // never been on sale, with credentials the sandbox accepts. So a refusal
  // there doesn't end the search: only when no store accepts us is it ours.
  let refusal: AppStoreError | null = null;
  let wasAccepted = false;
  for (const [environment, host] of hosts(env)) {
    let body: Record<string, unknown> | null;
    try {
      body = await get(env, host, `/inApps/v1/transactions/${transactionId}`, now, fetcher);
    } catch (error) {
      if (!(error instanceof AppStoreError) || error.reason !== "misconfigured" || error.status === undefined) throw error;
      refusal = error;
      continue;
    }
    wasAccepted = true;
    if (!body) continue;
    return parseTransaction(body.signedTransactionInfo, environment);
  }
  if (refusal && !wasAccepted) throw refusal;
  return null;
}

function isStatus(value: unknown): value is AppleStatus {
  return value === 1 || value === 2 || value === 3 || value === 4 || value === 5;
}

/**
 * The subscription a transaction belongs to, as it stands now. Null when
 * Apple has none (or its answer can't be read).
 */
export async function getSubscription(
  env: AppStoreEnv,
  environment: StoreEnvironment,
  originalTransactionId: string,
  now: Date = new Date(),
  fetcher: typeof fetch = fetch
): Promise<AppleSubscription | null> {
  if (!TRANSACTION_ID.test(originalTransactionId)) return null;
  const host = hosts(env).find(([name]) => name === environment)?.[1];
  if (!host) return null;
  const body = await get(env, host, `/inApps/v1/subscriptions/${originalTransactionId}`, now, fetcher);
  if (!body || !Array.isArray(body.data)) return null;
  for (const group of body.data as unknown[]) {
    const items = (group as { lastTransactions?: unknown } | null)?.lastTransactions;
    if (!Array.isArray(items)) continue;
    for (const item of items as Record<string, unknown>[]) {
      if (item?.originalTransactionId !== originalTransactionId || !isStatus(item.status)) continue;
      const latest = parseTransaction(item.signedTransactionInfo, environment);
      if (!latest) return null;
      const renewal = unverifiedClaims(item.signedRenewalInfo) ?? {};
      return {
        environment,
        status: item.status,
        latest,
        // Missing renewal info: assume it renews, so nothing is cut short on a guess.
        autoRenew: renewal.autoRenewStatus !== 0,
        renewalAppleProductId: text(renewal.autoRenewProductId),
        graceEndsAt: date(renewal.gracePeriodExpiresDate),
      };
    }
  }
  return null;
}
