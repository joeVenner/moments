import { describe, expect, it } from "vitest";
import { parseRange, rangedResponse } from "./byteRange";

describe("parseRange", () => {
  it("sends the whole file without a usable header", () => {
    for (const header of [null, undefined, "", "bytes=", "bytes=-", "items=0-5", "bytes=0-5,10-15", "bytes=a-b", "bytes=9-3"]) {
      expect(parseRange(header, 100)).toEqual({ kind: "whole" });
    }
  });

  it("reads a closed, an open and a suffix range", () => {
    expect(parseRange("bytes=0-99", 1000)).toEqual({ kind: "partial", range: { start: 0, end: 99 } });
    expect(parseRange("bytes=500-", 1000)).toEqual({ kind: "partial", range: { start: 500, end: 999 } });
    expect(parseRange("bytes=-100", 1000)).toEqual({ kind: "partial", range: { start: 900, end: 999 } });
  });

  it("clamps a range that runs past the end", () => {
    expect(parseRange("bytes=990-5000", 1000)).toEqual({ kind: "partial", range: { start: 990, end: 999 } });
    expect(parseRange("bytes=-5000", 1000)).toEqual({ kind: "partial", range: { start: 0, end: 999 } });
  });

  it("refuses a range that starts past the end, or asks for no bytes", () => {
    expect(parseRange("bytes=1000-", 1000)).toEqual({ kind: "unsatisfiable" });
    expect(parseRange("bytes=-0", 1000)).toEqual({ kind: "unsatisfiable" });
    expect(parseRange("bytes=0-", 0)).toEqual({ kind: "unsatisfiable" });
    expect(parseRange("bytes=99999999999999999999-", 1000)).toEqual({ kind: "unsatisfiable" });
  });
});

describe("rangedResponse", () => {
  const bytes = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]).buffer;
  const base = new Headers({ "Content-Type": "video/mp4" });

  it("answers a range with 206 and exactly those bytes", async () => {
    const response = rangedResponse(bytes, "bytes=2-5", base);
    expect(response.status).toBe(206);
    expect(response.headers.get("Content-Range")).toBe("bytes 2-5/10");
    expect(response.headers.get("Content-Length")).toBe("4");
    expect(response.headers.get("Accept-Ranges")).toBe("bytes");
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([2, 3, 4, 5]);
  });

  it("answers no range with the whole file and says ranges are accepted", async () => {
    const response = rangedResponse(bytes, null, base);
    expect(response.status).toBe(200);
    expect(response.headers.get("Accept-Ranges")).toBe("bytes");
    expect(response.headers.get("Content-Type")).toBe("video/mp4");
    expect((await response.arrayBuffer()).byteLength).toBe(10);
  });

  it("answers a range outside the file with 416", () => {
    const response = rangedResponse(bytes, "bytes=10-", base);
    expect(response.status).toBe(416);
    expect(response.headers.get("Content-Range")).toBe("bytes */10");
  });
});
