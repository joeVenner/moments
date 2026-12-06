/**
 * Where a landing visit came from, so paid campaigns can be told apart. Read
 * from the link's own parameters and the referrer; nothing is stored on the
 * visitor's device. Mirrors `LANDING_SOURCES` in `worker/landingStats.ts`.
 */
export type LandingSource = "x" | "facebook" | "instagram" | "google" | "other" | "direct";

const UTM_SOURCES: Readonly<Record<string, LandingSource>> = {
  x: "x",
  twitter: "x",
  facebook: "facebook",
  fb: "facebook",
  meta: "facebook",
  instagram: "instagram",
  ig: "instagram",
  google: "google",
};

/** Host suffixes: `l.facebook.com` and `m.facebook.com` both end with `facebook.com`. */
const REFERRER_HOSTS: readonly (readonly [string, LandingSource])[] = [
  ["t.co", "x"],
  ["x.com", "x"],
  ["twitter.com", "x"],
  ["facebook.com", "facebook"],
  ["fb.com", "facebook"],
  ["instagram.com", "instagram"],
];

function referrerHost(referrer: string): string | null {
  if (!referrer) return null;
  try {
    return new URL(referrer).hostname.toLowerCase();
  } catch {
    // Not a URL (some in-app browsers send odd values): treated as no referrer.
    return null;
  }
}

/**
 * @param search the page's query string (`location.search`)
 * @param referrer `document.referrer`
 * @param ownHost the site's own hostname, so moving between its pages is not a source
 */
export function detectLandingSource(search: string, referrer: string, ownHost: string): LandingSource {
  const params = new URLSearchParams(search);
  const tagged = params.get("utm_source")?.trim().toLowerCase();
  if (tagged) return UTM_SOURCES[tagged] ?? "other";
  // The ad platforms add these to every click, tagged link or not.
  if (params.has("twclid")) return "x";
  if (params.has("fbclid")) return "facebook";

  const host = referrerHost(referrer);
  if (!host || host === ownHost.toLowerCase()) return "direct";
  const known = REFERRER_HOSTS.find(([suffix]) => host === suffix || host.endsWith(`.${suffix}`));
  if (known) return known[1];
  // google.com, google.fr, google.co.uk, google.com.sa: never google.<anything>.example.
  return /(^|\.)google\.(com?\.)?[a-z]{2,3}$/.test(host) ? "google" : "other";
}

/** The worker route that counts the tap and opens WhatsApp (`/go/whatsapp`). */
export function whatsappHref(source: LandingSource, hasOffer: boolean): string {
  return `/go/whatsapp?src=${source}${hasOffer ? "&offer=1" : ""}`;
}

/** Where the page reports one visit (`POST /api/landing/visit`). */
export function visitBeaconUrl(source: LandingSource): string {
  return `/api/landing/visit?src=${source}`;
}
