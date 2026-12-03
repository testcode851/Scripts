import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_IMAGE_DISPLAY } from "../src/config/settings.js";
import { createImageCache } from "../src/image/image-cache.js";
import { createImageProcessing } from "../src/image/image-processing.js";
import { prepareSource } from "../src/image/prepare-source.js";
import { createSnapService } from "../src/geometry/snap-service.js";

function byteProcessing() {
  const reads = new Map();
  const documentRoot = { createElement() {
    const canvas = {};
    canvas.getContext = () => ({
      drawImage(source) { canvas.source = source; },
      getImageData() {
        const source = canvas.source;
        reads.set(source, (reads.get(source) || 0) + 1);
        return { data: source.rgba.slice() };
      },
      putImageData(pixels) { canvas.rgba = pixels.data.slice(); },
    });
    return canvas;
  } };
  return { reads, processing: createImageProcessing({ documentRoot }) };
}

test("ordinary 8-bit decode defers equalization and analysis; the cache reuses original luminance", async () => {
  const { reads, processing } = byteProcessing();
  class ImageType {
    width = 3;
    height = 3;
    rgba = Uint8ClampedArray.from([2, 3, 4, 7, 8, 10, 13, 50, 92].flatMap(value => [value, value, value, 255]));
    async decode() {}
  }
  const originalFile = new File(["decoded by the test browser"], "image.bmp");
  const info = { width: 3, height: 3, bitDepth: 8, format: "bmp" };
  const prepared = await prepareSource({ bytes: new Uint8Array(), info, originalFile }, processing, { ImageType });
  const imageState = {};
  const settingsState = { ...DEFAULT_IMAGE_DISPLAY };
  const cache = createImageCache({ imageProcessing: processing, imageState, settingsState });
  cache.install(prepared);
  assert.equal(cache.getActiveImageSource(), prepared.image);
  assert.equal(reads.size, 0);
  settingsState.sourceEnhancement = "hist-eq";
  const enhanced = cache.getActiveImageSource();
  assert.notEqual(enhanced, prepared.image);
  assert.equal(cache.getActiveImageSource(), enhanced);
  const enhancedAnalysis = cache.getActiveAnalysis();
  assert.equal(cache.getActiveAnalysis(), enhancedAnalysis);
  settingsState.sourceEnhancement = "none";
  assert.deepEqual([...cache.getActiveAnalysis().gray], [2, 3, 4, 7, 8, 10, 13, 50, 92]);
  assert.equal(reads.get(prepared.image), 1);
  assert.equal(reads.get(enhanced), 1);
});

test("border-only snapping does not request pixel analysis", () => {
  const service = createSnapService({
    settingsState: { snapEnabled: true, smartSnapEnabled: true, snapToBorder: true, snapBorderThreshold: 1 },
    coordinates: { clampPointToImage: p => p, getImageBounds: () => ({ minX: 0, maxX: 20, minY: 0, maxY: 20 }) },
    getActiveImageAnalysis() { assert.fail("Border snapping only needs the image dimensions"); },
  });
  assert.deepEqual(service.applySnap({ x: 1, y: 7 }), { x: 0, y: 7 });
});
