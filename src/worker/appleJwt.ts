/**
 * ES256 JWTs signed with an Apple `.p8` key: the client secret of Sign in
 * with Apple and the bearer token of the App Store Server API.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return null;
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
    return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

/** The `.p8` key could not be read. Never carries the key material. */
export class AppleKeyError extends Error {
  constructor() {
    super("the Apple signing key can't be read");
    this.name = "AppleKeyError";
  }
}

/**
 * A `.p8` file's key. Accepts the PEM as pasted into `wrangler secret put`,
 * with real line breaks or the two characters `\n`.
 */
async function importPrivateKey(pem: string): Promise<CryptoKey> {
  try {
    const body = pem
      .replace(/\\n/g, "\n")
      .replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "")
      .replace(/\s+/g, "");
    const der = Uint8Array.from(atob(body), (char) => char.charCodeAt(0));
    return await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  } catch {
    throw new AppleKeyError();
  }
}

/**
 * Signs `claims` as a compact ES256 JWT. WebCrypto's ECDSA signature is
 * already the raw r||s form a JWS carries. Throws AppleKeyError.
 */
export async function signAppleJwt(
  privateKeyPem: string,
  header: Record<string, string>,
  claims: Record<string, unknown>
): Promise<string> {
  const key = await importPrivateKey(privateKeyPem);
  const input = `${base64Url(encoder.encode(JSON.stringify({ alg: "ES256", ...header })))}.${base64Url(
    encoder.encode(JSON.stringify(claims))
  )}`;
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(input));
  return `${input}.${base64Url(new Uint8Array(signature))}`;
}

/**
 * The claims of a JWS, WITHOUT checking its signature. Only for tokens that
 * came straight from Apple over TLS in answer to our own authenticated
 * request; anything a client sent must never be trusted through this.
 */
export function unverifiedClaims(jws: unknown): Record<string, unknown> | null {
  if (typeof jws !== "string") return null;
  const parts = jws.split(".");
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
