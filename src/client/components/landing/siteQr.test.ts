import QRCode from "qrcode";
import { describe, expect, it } from "vitest";
import { SITE_QR_MODULES, SITE_QR_PATH, SITE_QR_URL } from "./siteQr";

/** The same encoding `siteQr.ts` documents: one rectangle per run of dark modules. */
function pathOf(url: string): { size: number; path: string } {
  const { modules } = QRCode.create(url, { errorCorrectionLevel: "M" });
  const { size, data } = modules;
  let path = "";
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; ) {
      if (!data[y * size + x]) {
        x++;
        continue;
      }
      let width = 1;
      while (x + width < size && data[y * size + x + width]) width++;
      path += `M${x} ${y}h${width}v1h-${width}z`;
      x += width;
    }
  }
  return { size, path };
}

describe("the landing's QR code", () => {
  it("is the real code for the site", () => {
    const { size, path } = pathOf(SITE_QR_URL);
    expect(SITE_QR_MODULES).toBe(size);
    expect(SITE_QR_PATH).toBe(path);
  });

  it("is not the code for another address", () => {
    expect(SITE_QR_PATH).not.toBe(pathOf("https://example.com").path);
  });
});
