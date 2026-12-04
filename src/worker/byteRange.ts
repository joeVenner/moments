/**
 * Byte ranges for a file the worker holds whole. Workers static assets
 * answer a `Range` request with the full file (200), and Safari will not
 * play a video served that way; the landing's film goes through this.
 */

export interface ByteRange {
  /** First byte, inclusive. */
  readonly start: number;
  /** Last byte, inclusive. */
  readonly end: number;
}

export type RangeRequest =
  /** No usable `Range` header: send the whole file. */
  | { readonly kind: "whole" }
  | { readonly kind: "partial"; readonly range: ByteRange }
  /** A range that lies outside the file: 416. */
  | { readonly kind: "unsatisfiable" };

const SINGLE_RANGE = /^bytes=(\d*)-(\d*)$/;

/**
 * Reads a `Range` header against a file of `size` bytes. Only one range is
 * served; anything else (several ranges, another unit, nonsense) gets the
 * whole file, as the HTTP spec allows.
 */
export function parseRange(header: string | null | undefined, size: number): RangeRequest {
  if (!header) return { kind: "whole" };
  const match = SINGLE_RANGE.exec(header.trim());
  if (!match) return { kind: "whole" };
  const [, first, last] = match;
  if (first === "" && last === "") return { kind: "whole" };
  if (first === "") {
    // "bytes=-N": the last N bytes.
    const length = Number(last);
    if (length === 0 || size === 0) return { kind: "unsatisfiable" };
    return { kind: "partial", range: { start: Math.max(0, size - length), end: size - 1 } };
  }
  const start = Number(first);
  if (!Number.isSafeInteger(start) || start >= size) return { kind: "unsatisfiable" };
  const end = last === "" ? size - 1 : Math.min(Number(last), size - 1);
  if (!Number.isSafeInteger(end) || end < start) return { kind: "whole" };
  return { kind: "partial", range: { start, end } };
}

/** The response for a file held in memory: 200, 206 with `Content-Range`, or 416. */
export function rangedResponse(bytes: ArrayBuffer, rangeHeader: string | null | undefined, headers: Headers): Response {
  const size = bytes.byteLength;
  const request = parseRange(rangeHeader, size);
  const out = new Headers(headers);
  out.set("Accept-Ranges", "bytes");
  if (request.kind === "unsatisfiable") {
    out.set("Content-Range", `bytes */${size}`);
    out.delete("Content-Length");
    return new Response(null, { status: 416, headers: out });
  }
  if (request.kind === "whole") {
    out.set("Content-Length", String(size));
    return new Response(bytes, { status: 200, headers: out });
  }
  const { start, end } = request.range;
  out.set("Content-Range", `bytes ${start}-${end}/${size}`);
  out.set("Content-Length", String(end - start + 1));
  return new Response(bytes.slice(start, end + 1), { status: 206, headers: out });
}
