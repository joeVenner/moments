import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppStoreError, getSubscription, getTransaction, isAppStoreConfigured } from "./appStoreApi";
import { APP_BUNDLE_ID } from "./appleApp";
import { createAppleTestKey, createFakeAppStore, type AppleTestKey } from "./testing/appleFakes";

const NOW = new Date("2026-11-30T12:00:00Z");
const HOST = "6F1C2A0E-1B2C-4D3E-8F90-123456789ABC";
let key: AppleTestKey;
let env: { APP_STORE_ISSUER_ID: string; APP_STORE_KEY_ID: string; APP_STORE_PRIVATE_KEY: string; APP_STORE_SANDBOX?: string };
let store: ReturnType<typeof createFakeAppStore>;

beforeAll(async () => {
  key = await createAppleTestKey();
});

beforeEach(() => {
  env = { APP_STORE_ISSUER_ID: "issuer-1", APP_STORE_KEY_ID: "KEY123", APP_STORE_PRIVATE_KEY: key.pem };
  store = createFakeAppStore();
  store.transactions.set("1000", {
    transactionId: "1000",
    productId: "moments.host_150",
    purchaseDate: new Date("2026-11-20T10:00:00.750Z"),
    expiresDate: new Date("2026-12-20T10:00:00.250Z"),
    appAccountToken: HOST,
  });
});

describe("isAppStoreConfigured", () => {
  it("needs the issuer, the key id and the key", () => {
    expect(isAppStoreConfigured(env)).toBe(true);
    expect(isAppStoreConfigured({ ...env, APP_STORE_ISSUER_ID: "" })).toBe(false);
    expect(isAppStoreConfigured({ ...env, APP_STORE_KEY_ID: undefined })).toBe(false);
    expect(isAppStoreConfigured({ ...env, APP_STORE_PRIVATE_KEY: undefined })).toBe(false);
  });
});

describe("getTransaction", () => {
  it("asks production with a signed bearer for this app, and reads the transaction", async () => {
    const transaction = await getTransaction(env, "1000", NOW, store.fetch);
    expect(transaction).toEqual({
      environment: "Production",
      transactionId: "1000",
      originalTransactionId: "1000",
      bundleId: APP_BUNDLE_ID,
      appleProductId: "moments.host_150",
      kind: "subscription",
      // Whole seconds, like the schema; the host id lowercased.
      purchasedAt: new Date("2026-11-20T10:00:00Z"),
      expiresAt: new Date("2026-12-20T10:00:00Z"),
      revokedAt: null,
      appAccountToken: HOST.toLowerCase(),
    });
    expect(store.calls).toHaveLength(1);
    expect(store.calls[0].url).toBe("https://api.storekit.itunes.apple.com/inApps/v1/transactions/1000");
    const [header, claims, signature] = (store.calls[0].authorization ?? "").replace("Bearer ", "").split(".");
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({ alg: "ES256", kid: "KEY123", typ: "JWT" });
    const issuedAt = NOW.getTime() / 1000;
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({
      iss: "issuer-1",
      iat: issuedAt,
      exp: issuedAt + 300,
      aud: "appstoreconnect-v1",
      bid: APP_BUNDLE_ID,
    });
    const isValid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key.publicKey,
      Buffer.from(signature, "base64url"),
      new TextEncoder().encode(`${header}.${claims}`)
    );
    expect(isValid).toBe(true);
  });

  it("falls back to the sandbox when production doesn't know the transaction", async () => {
    store.transactions.set("2000", { transactionId: "2000", productId: "moments.extra_event", type: "Consumable", purchaseDate: NOW, environment: "Sandbox" });
    const transaction = await getTransaction(env, "2000", NOW, store.fetch);
    expect(transaction).toMatchObject({ environment: "Sandbox", kind: "consumable", expiresAt: null, appAccountToken: null });
    expect(store.calls.map((call) => new URL(call.url).host)).toEqual(["api.storekit.itunes.apple.com", "api.storekit-sandbox.itunes.apple.com"]);
  });

  it("still finds a sandbox purchase when production refuses us (an app never yet on sale)", async () => {
    store.transactions.set("2000", { transactionId: "2000", productId: "moments.host_50", purchaseDate: NOW, environment: "Sandbox" });
    const refusingProduction: typeof fetch = async (input, init) =>
      new URL(String(input)).host === "api.storekit.itunes.apple.com" ? new Response("{}", { status: 401 }) : store.fetch(input, init);
    expect(await getTransaction(env, "2000", NOW, refusingProduction)).toMatchObject({ environment: "Sandbox" });
    // Unknown to the sandbox too: not found, not a fault of ours.
    expect(await getTransaction(env, "2999", NOW, refusingProduction)).toBeNull();
    // With the sandbox off, the refusal is all there is.
    await expect(getTransaction({ ...env, APP_STORE_SANDBOX: "off" }, "2000", NOW, refusingProduction)).rejects.toMatchObject({
      reason: "misconfigured",
      status: 401,
    });
  });

  it("refuses sandbox purchases when they are turned off", async () => {
    store.transactions.set("2000", { transactionId: "2000", productId: "moments.host_50", purchaseDate: NOW, environment: "Sandbox" });
    expect(await getTransaction({ ...env, APP_STORE_SANDBOX: "off" }, "2000", NOW, store.fetch)).toBeNull();
    expect(store.calls).toHaveLength(1);
  });

  it("returns null for an unknown id, and never calls Apple for a malformed one", async () => {
    expect(await getTransaction(env, "9999", NOW, store.fetch)).toBeNull();
    const before = store.calls.length;
    for (const id of ["", "abc", "12/../3", "1".repeat(33), "12 3"]) expect(await getTransaction(env, id, NOW, store.fetch)).toBeNull();
    expect(store.calls).toHaveLength(before);
  });

  it("reads the other kinds and a refund", async () => {
    store.transactions.set("3000", {
      transactionId: "3000",
      productId: "x",
      type: "Non-Consumable",
      purchaseDate: NOW,
      revocationDate: new Date("2026-11-30T13:00:00Z"),
    });
    expect(await getTransaction(env, "3000", NOW, store.fetch)).toMatchObject({ kind: "other", revokedAt: new Date("2026-11-30T13:00:00Z") });
  });

  it.each([
    [new Response("{}", { status: 401 }), "misconfigured"],
    [new Response("{}", { status: 403 }), "misconfigured"],
    [new Response("{}", { status: 429 }), "unavailable"],
    [new Response("{}", { status: 500 }), "unavailable"],
    [new Response("not json", { status: 200 }), "unavailable"],
    [new TypeError("fetch failed"), "unavailable"],
  ])("fails with a reason when Apple answers %o", async (failure, reason) => {
    store.failWith(failure);
    await expect(getTransaction(env, "1000", NOW, store.fetch)).rejects.toMatchObject({ reason });
  });

  it("is misconfigured without secrets or with an unreadable key, and says nothing of the key", async () => {
    await expect(getTransaction({ ...env, APP_STORE_ISSUER_ID: "" }, "1000", NOW, store.fetch)).rejects.toMatchObject({ reason: "misconfigured" });
    const error = await getTransaction({ ...env, APP_STORE_PRIVATE_KEY: "SECRETVALUE" }, "1000", NOW, store.fetch).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppStoreError);
    expect((error as AppStoreError).reason).toBe("misconfigured");
    expect((error as Error).message).not.toContain("SECRETVALUE");
    expect(store.calls).toHaveLength(0);
  });

  it("returns null when Apple's answer has no readable transaction", async () => {
    store.failWith(new Response(JSON.stringify({ signedTransactionInfo: "a.b" }), { status: 200 }));
    expect(await getTransaction(env, "1000", NOW, store.fetch)).toBeNull();
  });
});

describe("getSubscription", () => {
  it("reads the status, the latest transaction and the renewal", async () => {
    store.subscriptions.set("1000", {
      status: 4,
      latest: "1000",
      autoRenewStatus: 0,
      autoRenewProductId: "moments.host_50",
      gracePeriodExpiresDate: new Date("2026-12-28T10:00:00Z"),
    });
    const subscription = await getSubscription(env, "Production", "1000", NOW, store.fetch);
    expect(subscription).toMatchObject({
      environment: "Production",
      status: 4,
      autoRenew: false,
      renewalAppleProductId: "moments.host_50",
      graceEndsAt: new Date("2026-12-28T10:00:00Z"),
    });
    expect(subscription?.latest.transactionId).toBe("1000");
    expect(store.calls[0].url).toBe("https://api.storekit.itunes.apple.com/inApps/v1/subscriptions/1000");
  });

  it("returns null for an unknown subscription, an unknown status or a refused environment", async () => {
    expect(await getSubscription(env, "Production", "4242", NOW, store.fetch)).toBeNull();
    store.subscriptions.set("1000", { status: 9, latest: "1000" });
    expect(await getSubscription(env, "Production", "1000", NOW, store.fetch)).toBeNull();
    expect(await getSubscription({ ...env, APP_STORE_SANDBOX: "off" }, "Sandbox", "1000", NOW, store.fetch)).toBeNull();
  });
});
