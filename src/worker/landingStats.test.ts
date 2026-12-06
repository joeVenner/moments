import { describe, expect, it, vi } from "vitest";
import worker from "./index";
import { isFromOwnSite, isLandingLimited, parseLandingSource, recordLandingHit, whatsappUrl } from "./landingStats";
import { createSqliteD1 } from "./testing/sqliteD1";
import type { Env, RateLimit } from "./types";

interface HitRow {
  day: string;
  source: string;
  kind: string;
  hits: number;
}

async function hits(db: D1Database): Promise<HitRow[]> {
  const { results } = await db.prepare("SELECT day, source, kind, hits FROM landing_hits ORDER BY day, source, kind").all<HitRow>();
  return results;
}

function message(url: string): string {
  return new URL(url).searchParams.get("text") ?? "";
}

describe("parseLandingSource", () => {
  it("keeps known sources, and files the rest under other or direct", () => {
    expect(parseLandingSource("x")).toBe("x");
    expect(parseLandingSource("facebook")).toBe("facebook");
    expect(parseLandingSource(undefined)).toBe("direct");
    expect(parseLandingSource("")).toBe("direct");
    expect(parseLandingSource("'; DROP TABLE landing_hits;--")).toBe("other");
  });
});

describe("whatsappUrl", () => {
  it("opens the Moments chat with the source at the end of the message", () => {
    const url = whatsappUrl("x", false);
    expect(url.startsWith("https://wa.me/971505283584?text=")).toBe(true);
    expect(message(url)).toBe("Hello Moments, I have an event coming up and I'd like to set up my space. (via X)");
  });

  it("mentions the offer only when asked", () => {
    expect(message(whatsappUrl("facebook", true))).toContain("limited-time offer (free event pass). (via Facebook)");
    expect(message(whatsappUrl("direct", false))).toBe("Hello Moments, I have an event coming up and I'd like to set up my space.");
  });
});

describe("recordLandingHit", () => {
  it("adds up per day, source and kind", async () => {
    const { db } = createSqliteD1();
    const day1 = new Date("2026-12-06T23:59:00Z");
    await recordLandingHit(db, "x", "visit", day1);
    await recordLandingHit(db, "x", "visit", day1);
    await recordLandingHit(db, "x", "whatsapp", day1);
    await recordLandingHit(db, "x", "visit", new Date("2026-12-07T00:00:00Z"));
    expect(await hits(db)).toEqual([
      { day: "2026-12-06", source: "x", kind: "visit", hits: 2 },
      { day: "2026-12-06", source: "x", kind: "whatsapp", hits: 1 },
      { day: "2026-12-07", source: "x", kind: "visit", hits: 1 },
    ]);
  });
});

describe("isLandingLimited", () => {
  it("never limits without a limiter, and keys by address otherwise", async () => {
    expect(await isLandingLimited(undefined, "1.2.3.4")).toBe(false);
    const limit = vi.fn().mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: false });
    const limiter = { limit } as unknown as RateLimit;
    expect(await isLandingLimited(limiter, "1.2.3.4")).toBe(false);
    expect(await isLandingLimited(limiter, undefined)).toBe(true);
    expect(limit.mock.calls.map(([arg]) => arg.key)).toEqual(["landing:ip:1.2.3.4", "landing:ip:unknown"]);
  });
});

describe("isFromOwnSite", () => {
  it("accepts the site's own requests and browsers that say nothing", () => {
    expect(isFromOwnSite(undefined, false)).toBe(true);
    expect(isFromOwnSite("same-origin", false)).toBe(true);
    expect(isFromOwnSite("cross-site", true)).toBe(false);
    expect(isFromOwnSite("none", false)).toBe(false);
    expect(isFromOwnSite("none", true)).toBe(true);
  });
});

describe("landing routes", () => {
  function env(db: D1Database, limiter?: RateLimit): Env {
    return { DB: db, GUEST_READ_LIMITER: limiter } as unknown as Env;
  }
  const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as ExecutionContext;
  const refuse = { limit: vi.fn().mockResolvedValue({ success: false }) } as unknown as RateLimit;

  it("counts a visit and answers with no content", async () => {
    const { db } = createSqliteD1();
    const response = await worker.fetch(new Request("https://moments-hq.com/api/landing/visit?src=facebook", { method: "POST" }), env(db), ctx);
    expect(response.status).toBe(204);
    expect((await hits(db)).map(({ source, kind, hits }) => ({ source, kind, hits }))).toEqual([{ source: "facebook", kind: "visit", hits: 1 }]);
  });

  it("refuses visits over the limit without counting them", async () => {
    const { db } = createSqliteD1();
    const response = await worker.fetch(new Request("https://moments-hq.com/api/landing/visit?src=x", { method: "POST" }), env(db, refuse), ctx);
    expect(response.status).toBe(429);
    expect(await hits(db)).toEqual([]);
  });

  it("counts a WhatsApp tap and redirects to the chat", async () => {
    const { db } = createSqliteD1();
    const response = await worker.fetch(new Request("https://moments-hq.com/go/whatsapp?src=x&offer=1", { redirect: "manual" }), env(db), ctx);
    expect(response.status).toBe(302);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const location = response.headers.get("Location") ?? "";
    expect(location.startsWith("https://wa.me/971505283584?text=")).toBe(true);
    expect(message(location)).toContain("limited-time offer");
    expect((await hits(db)).map(({ source, kind }) => `${source}:${kind}`)).toEqual(["x:whatsapp"]);
  });

  it("does not count hits another site triggers", async () => {
    const { db } = createSqliteD1();
    const crossSite = { "Sec-Fetch-Site": "cross-site" };
    const visit = await worker.fetch(new Request("https://moments-hq.com/api/landing/visit?src=x", { method: "POST", headers: crossSite }), env(db), ctx);
    expect(visit.status).toBe(204);
    const tap = await worker.fetch(new Request("https://moments-hq.com/go/whatsapp?src=x", { headers: crossSite, redirect: "manual" }), env(db), ctx);
    expect(tap.status).toBe(302);
    expect(await hits(db)).toEqual([]);
  });

  it("does not count a HEAD probe as a tap", async () => {
    const { db } = createSqliteD1();
    const response = await worker.fetch(new Request("https://moments-hq.com/go/whatsapp?src=x", { method: "HEAD", redirect: "manual" }), env(db), ctx);
    expect(response.status).toBe(302);
    expect(await hits(db)).toEqual([]);
  });

  it("still opens the chat when the tap is over the limit or the counter fails", async () => {
    const { db } = createSqliteD1();
    const limited = await worker.fetch(new Request("https://moments-hq.com/go/whatsapp?src=x", { redirect: "manual" }), env(db, refuse), ctx);
    expect(limited.status).toBe(302);
    expect(await hits(db)).toEqual([]);

    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken = { prepare: () => { throw new Error("D1 down"); } } as unknown as D1Database;
    const failed = await worker.fetch(new Request("https://moments-hq.com/go/whatsapp?src=nonsense", { redirect: "manual" }), env(broken), ctx);
    expect(failed.status).toBe(302);
    expect(message(failed.headers.get("Location") ?? "")).not.toContain("via");
    expect(errors).toHaveBeenCalledOnce();
    errors.mockRestore();
  });
});
