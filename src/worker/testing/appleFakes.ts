/**
 * Test-only stand-ins for Apple: a locally generated signing key (never a
 * real `.p8`) and the answers of Apple's token endpoint.
 */
import { APP_BUNDLE_ID } from "../appleApp";

export interface AppleTestKey {
  /** PKCS#8 PEM, the format of a `.p8` file. */
  pem: string;
  publicKey: CryptoKey;
}

export async function createAppleTestKey(): Promise<AppleTestKey> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const der = Buffer.from((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer).toString("base64");
  const lines = der.match(/.{1,64}/g) ?? [];
  return { pem: `-----BEGIN PRIVATE KEY-----\n${lines.join("\n")}\n-----END PRIVATE KEY-----\n`, publicKey: pair.publicKey };
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** An identity token as Apple's token endpoint returns it (the signature is never checked: it arrives over TLS). */
export function appleIdToken(claims: Record<string, unknown>, now: Date): string {
  const issuedAt = Math.floor(now.getTime() / 1000);
  const payload = { iss: "https://appleid.apple.com", aud: APP_BUNDLE_ID, iat: issuedAt, exp: issuedAt + 600, ...claims };
  return `${encode({ alg: "RS256", kid: "test" })}.${encode(payload)}.c2ln`;
}

export function appleTokenResponse(body: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ access_token: "a", token_type: "Bearer", expires_in: 3600, ...body }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

/** A JWS as the App Store Server API returns it; only the payload matters (it arrives over TLS). */
export function appleJws(claims: Record<string, unknown>): string {
  return `${encode({ alg: "ES256", x5c: [] })}.${encode(claims)}.c2ln`;
}

export interface FakeTransaction {
  transactionId: string;
  originalTransactionId?: string;
  productId: string;
  type?: string;
  purchaseDate: Date;
  expiresDate?: Date;
  revocationDate?: Date;
  appAccountToken?: string;
  bundleId?: string;
  environment?: "Production" | "Sandbox";
}

export interface FakeSubscription {
  status: number;
  /** The id of the subscription's latest transaction (in `transactions`). */
  latest: string;
  autoRenewStatus?: number;
  autoRenewProductId?: string;
  gracePeriodExpiresDate?: Date;
}

/**
 * An in-memory App Store Server API. Tests change `transactions` and
 * `subscriptions` and pass `fetch` where the worker would call Apple.
 */
export function createFakeAppStore() {
  const transactions = new Map<string, FakeTransaction>();
  const subscriptions = new Map<string, FakeSubscription>();
  const calls: { url: string; authorization: string | null }[] = [];
  let failure: Response | Error | null = null;

  function transactionJws(transaction: FakeTransaction): string {
    return appleJws({
      transactionId: transaction.transactionId,
      originalTransactionId: transaction.originalTransactionId ?? transaction.transactionId,
      bundleId: transaction.bundleId ?? APP_BUNDLE_ID,
      productId: transaction.productId,
      type: transaction.type ?? "Auto-Renewable Subscription",
      purchaseDate: transaction.purchaseDate.getTime(),
      expiresDate: transaction.expiresDate?.getTime(),
      revocationDate: transaction.revocationDate?.getTime(),
      appAccountToken: transaction.appAccountToken,
      environment: transaction.environment ?? "Production",
    });
  }

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  const fetchFake = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    calls.push({ url, authorization: new Headers(init?.headers).get("Authorization") });
    if (failure instanceof Error) throw failure;
    if (failure) return failure.clone();
    const environment = url.startsWith("https://api.storekit-sandbox.itunes.apple.com/") ? "Sandbox" : "Production";
    const [, kind, id] = /\/inApps\/v1\/(transactions|subscriptions)\/(\d+)$/.exec(url) ?? [];
    const notFound = json({ errorCode: 4040010, errorMessage: "Transaction id not found." }, 404);
    if (kind === "transactions") {
      const transaction = transactions.get(id);
      if (!transaction || (transaction.environment ?? "Production") !== environment) return notFound;
      return json({ signedTransactionInfo: transactionJws(transaction) });
    }
    if (kind === "subscriptions") {
      const subscription = subscriptions.get(id);
      const latest = subscription && transactions.get(subscription.latest);
      if (!subscription || !latest || (latest.environment ?? "Production") !== environment) return notFound;
      return json({
        environment,
        bundleId: latest.bundleId ?? APP_BUNDLE_ID,
        data: [
          {
            subscriptionGroupIdentifier: "22645374",
            lastTransactions: [
              {
                originalTransactionId: id,
                status: subscription.status,
                signedTransactionInfo: transactionJws(latest),
                signedRenewalInfo: appleJws({
                  autoRenewStatus: subscription.autoRenewStatus ?? 1,
                  autoRenewProductId: subscription.autoRenewProductId ?? latest.productId,
                  gracePeriodExpiresDate: subscription.gracePeriodExpiresDate?.getTime(),
                }),
              },
            ],
          },
        ],
      });
    }
    return json({}, 400);
  };

  return {
    transactions,
    subscriptions,
    calls,
    fetch: fetchFake as typeof fetch,
    /** Every call fails this way until cleared with null. */
    failWith(next: Response | Error | null) {
      failure = next;
    },
    /** A V2 notification body pointing at a transaction. */
    notification(transactionId: string, uuid: string, type = "DID_RENEW"): { signedPayload: string } {
      const transaction = transactions.get(transactionId);
      const info = appleJws({ transactionId, originalTransactionId: transaction?.originalTransactionId ?? transactionId });
      return { signedPayload: appleJws({ notificationType: type, notificationUUID: uuid, data: { signedTransactionInfo: info } }) };
    },
  };
}
