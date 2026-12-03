import assert from "node:assert/strict";
import test from "node:test";
import { validateRequest, validateFigureRequest } from "../scripts/analytics-service.js";
import { validateBundlePng } from "../src/analytics/analysis-bundle-format.js";
import { inspectSource } from "../src/image/source-format.js";
import { readPngHeader } from "../src/image/png-header.js";
import { crc32 } from "../src/utils/crc32.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const url = bytes => "data:image/png;base64," + bytes.toString("base64");
const mask = { image_id: "check", width: 1, height: 1, mask_png: url(png) };
const figure = { ...mask, raw_png: url(png), resolution_um_per_px: 1,
  result: { schema_version: 1, unit: "px", image_id: "check", width: 1, height: 1, per_strand: [], summary: {} } };

test("both analytics endpoints reject a malformed IHDR length with role-specific errors", () => {
  const damaged = Buffer.from(png);
  damaged.writeUInt32BE(12, 8);
  assert.throws(() => validateRequest({ ...mask, mask_png: url(damaged) }), { code: "INVALID_MASK", status: 400 });
  assert.throws(() => validateFigureRequest({ ...figure, raw_png: url(damaged) }), { code: "INVALID_IMAGE", status: 400 });
  assert.throws(() => inspectSource(damaged), /header/);
  assert.throws(() => validateBundlePng(damaged, "report.png"), /header/);
});

test("a PNG over the 12 MiB mask limit can still be a figure input", () => {
  // A valid private ancillary chunk makes a large file without changing its pixels.
  const ancillary = Buffer.alloc(12 * 1024 * 1024 + 12);
  ancillary.writeUInt32BE(ancillary.length - 12);
  ancillary.write("apPv", 4);
  ancillary.writeUInt32BE(crc32(ancillary, 4, ancillary.length - 4), ancillary.length - 4);
  const source = url(Buffer.concat([png.subarray(0, 33), ancillary, png.subarray(33)]));
  assert.throws(() => validateRequest({ ...mask, mask_png: source }), { code: "MASK_TOO_LARGE", status: 413 });
  assert.equal(validateFigureRequest({ ...figure, raw_png: source }).raw_png, source);
});

test("CRC-32 uses the given byte range and respects offset byte views", () => {
  const data = new TextEncoder().encode("before:123456789:after");
  const view = data.subarray(5, 19);
  assert.equal(crc32(view, 2, 11), 0xcbf43926);
  assert.equal(crc32(view.subarray(2, 11)), 0xcbf43926);
  assert.equal(crc32(view, 2, 2), 0);
  assert.throws(() => crc32(view, 0, view.length + 1), RangeError);
});

test("a PNG offset in a larger buffer has the same header and chunk checks", () => {
  const storage = Buffer.concat([Buffer.alloc(7, 255), png, Buffer.alloc(13, 255)]);
  const view = storage.subarray(7, 7 + png.length);
  assert.deepEqual(readPngHeader(view), { width: 1, height: 1 });
  assert.equal(inspectSource(view).bitDepth, 8);
  validateBundlePng(view, "mask.png", { width: 1, height: 1 });
  view[view.length - 1] ^= 1;
  assert.throws(() => inspectSource(view), /checksum/);
  assert.throws(() => validateBundlePng(view, "mask.png"), /checksum/);
});
