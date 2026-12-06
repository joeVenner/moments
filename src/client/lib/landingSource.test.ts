import { describe, expect, it } from "vitest";
import { detectLandingSource, visitBeaconUrl, whatsappHref } from "./landingSource";

const OWN = "moments-hq.com";

describe("detectLandingSource", () => {
  it("is direct with no parameters and no referrer", () => {
    expect(detectLandingSource("", "", OWN)).toBe("direct");
  });

  it("reads utm_source, whatever its case", () => {
    expect(detectLandingSource("?utm_source=X&utm_medium=paid", "", OWN)).toBe("x");
    expect(detectLandingSource("?utm_source=twitter", "", OWN)).toBe("x");
    expect(detectLandingSource("?utm_source=fb", "", OWN)).toBe("facebook");
    expect(detectLandingSource("?utm_source=ig", "", OWN)).toBe("instagram");
    expect(detectLandingSource("?utm_source=newsletter", "", OWN)).toBe("other");
  });

  it("falls back to the click ids the ad platforms add", () => {
    expect(detectLandingSource("?twclid=abc", "", OWN)).toBe("x");
    expect(detectLandingSource("?fbclid=abc", "", OWN)).toBe("facebook");
    // An explicit tag wins over a click id.
    expect(detectLandingSource("?utm_source=google&fbclid=abc", "", OWN)).toBe("google");
  });

  it("reads the referrer when the link carries nothing", () => {
    expect(detectLandingSource("", "https://t.co/V9O9t38Anv", OWN)).toBe("x");
    expect(detectLandingSource("", "https://l.facebook.com/l.php?u=x", OWN)).toBe("facebook");
    expect(detectLandingSource("", "https://www.instagram.com/", OWN)).toBe("instagram");
    expect(detectLandingSource("", "https://www.google.co.uk/", OWN)).toBe("google");
    expect(detectLandingSource("", "https://www.google.com.sa/", OWN)).toBe("google");
    expect(detectLandingSource("", "https://google.com/", OWN)).toBe("google");
    expect(detectLandingSource("", "https://example.org/blog", OWN)).toBe("other");
  });

  it("does not mistake a look-alike host for a known one", () => {
    expect(detectLandingSource("", "https://notfacebook.com/", OWN)).toBe("other");
    expect(detectLandingSource("", "https://x.com.evil.example/", OWN)).toBe("other");
    expect(detectLandingSource("", "https://google.evil.example/", OWN)).toBe("other");
  });

  it("treats the site's own pages and unreadable referrers as direct", () => {
    expect(detectLandingSource("", "https://moments-hq.com/privacy", OWN)).toBe("direct");
    expect(detectLandingSource("", "android-app:", OWN)).toBe("direct");
    expect(detectLandingSource("", "not a url", OWN)).toBe("direct");
  });
});

describe("landing links", () => {
  it("builds the counted WhatsApp link, with the offer when it is on", () => {
    expect(whatsappHref("x", true)).toBe("/go/whatsapp?src=x&offer=1");
    expect(whatsappHref("direct", false)).toBe("/go/whatsapp?src=direct");
  });

  it("builds the visit beacon", () => {
    expect(visitBeaconUrl("facebook")).toBe("/api/landing/visit?src=facebook");
  });
});
