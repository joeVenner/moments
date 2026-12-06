import type { RateLimit } from "./types";

/**
 * What the landing page counts: visits by where they came from, and how many
 * went on to WhatsApp (how hosts are set up until the app is on the App
 * Store). Daily totals only, so a paid campaign can be read afterwards
 * without a tracker or a cookie.
 */
export const LANDING_SOURCES = ["x", "facebook", "instagram", "google", "other", "direct"] as const;
export type LandingSource = (typeof LANDING_SOURCES)[number];
export type LandingHitKind = "visit" | "whatsapp";

const WHATSAPP_NUMBER = "971505283584";
const GREETING = "Hello Moments, I have an event coming up and I'd like to set up my space.";
const OFFER_LINE = "I'd like the limited-time offer (free event pass).";
/** Shown at the end of the message, so the chat itself says where it came from. */
const SOURCE_TAGS: Readonly<Record<LandingSource, string | null>> = {
  x: "(via X)",
  facebook: "(via Facebook)",
  instagram: "(via Instagram)",
  google: "(via Google)",
  other: null,
  direct: null,
};

/** The page sends its source; anything outside the list counts as "other". */
export function parseLandingSource(value: string | undefined): LandingSource {
  if (!value) return "direct";
  return (LANDING_SOURCES as readonly string[]).includes(value) ? (value as LandingSource) : "other";
}

/** The WhatsApp chat a host opens, with the message already written. */
export function whatsappUrl(source: LandingSource, hasOffer: boolean): string {
  const message = [GREETING, hasOffer ? OFFER_LINE : null, SOURCE_TAGS[source]].filter(Boolean).join(" ");
  return `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(message)}`;
}

/** Adds one to today's (UTC) total for this source and kind. */
export async function recordLandingHit(db: D1Database, source: LandingSource, kind: LandingHitKind, now: Date = new Date()): Promise<void> {
  await db
    .prepare(
      `INSERT INTO landing_hits (day, source, kind, hits) VALUES (?, ?, ?, 1)
       ON CONFLICT (day, source, kind) DO UPDATE SET hits = hits + 1`
    )
    .bind(now.toISOString().slice(0, 10), source, kind)
    .run();
}

/** True when this address has sent too many hits. No limiter configured: never. */
export async function isLandingLimited(limiter: RateLimit | undefined, clientIp: string | undefined): Promise<boolean> {
  if (!limiter) return false;
  const { success } = await limiter.limit({ key: `landing:ip:${clientIp ?? "unknown"}` });
  return !success;
}

/**
 * False for a request another site made (an embedded image, a script): those
 * are not visits. Browsers that send no `Sec-Fetch-Site` are given the benefit
 * of the doubt.
 */
export function isFromOwnSite(secFetchSite: string | undefined, allowsNavigation: boolean): boolean {
  if (!secFetchSite || secFetchSite === "same-origin") return true;
  // A typed or bookmarked link ("none") is still a person following it.
  return allowsNavigation && secFetchSite !== "cross-site";
}
