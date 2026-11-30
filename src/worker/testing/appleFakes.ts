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
