import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dict } from "./i18n";

/** A missing French entry silently falls back to English, so check here. */
describe("landing copy", () => {
  // The landing is the page file plus its sections, read as one source.
  const sections = join(__dirname, "../components/landing");
  const home = [join(__dirname, "../pages/Home.tsx"), ...readdirSync(sections).map((file) => join(sections, file))]
    .filter((file) => file.endsWith(".tsx"))
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");

  it("has every landing text in English and French", () => {
    const landing = (lang: "en" | "fr") => Object.keys(dict[lang]).filter((key) => key.startsWith("landing")).sort();
    expect(landing("en").length).toBeGreaterThan(50);
    expect(landing("fr")).toEqual(landing("en"));
  });

  it("defines every key the landing uses, in both languages", () => {
    const literal = [...home.matchAll(/\bt\("([A-Za-z0-9]+)"/g)].map((match) => match[1]);
    // Numbered keys: t(`landingStep${step}Title`) over STEPS = [1, 2, 3] and so on.
    const numbered = [...home.matchAll(/\bt\(`(landing[A-Za-z]+)\$\{(\w+)(?: \+ 1)?\}([A-Za-z]*)`/g)].flatMap((match) => {
      const [, prefix, variable, suffix] = match;
      const list = { step: "STEPS", feature: "FEATURES", faq: "FAQS", item: "INCLUDES", reply: "REPLIES" }[variable];
      // `index + 1` walks the pricing tiers.
      const count = variable === "index" ? 4 : home.match(new RegExp(`const ${list} = \\[([\\d, ]+)\\]`))?.[1].split(",").length ?? 0;
      expect(count, `${prefix}…${suffix}`).toBeGreaterThan(0);
      return Array.from({ length: count }, (_, i) => `${prefix}${i + 1}${suffix}`);
    });
    expect(numbered.length).toBeGreaterThan(20);
    const used = [...literal, ...numbered];
    for (const key of used) {
      expect(dict.en[key], key).toBeDefined();
      expect(dict.fr[key], key).toBeDefined();
    }
    // And the other way round: a landing entry no section reads is dead copy.
    const unused = Object.keys(dict.en).filter((key) => key.startsWith("landing") && !used.includes(key));
    expect(unused).toEqual([]);
  });
});
