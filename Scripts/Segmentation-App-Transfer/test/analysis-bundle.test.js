import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createAnalysisBundle, createStoredZip } from "../src/analytics/analysis-bundle.js";
import { readAnalysisBundle } from "../src/analytics/analysis-bundle-reader.js";
import { BUNDLE_FILES, validateBundleFileSize } from "../src/analytics/analysis-bundle-format.js";
import { onePixelPng as png } from "./support/project-service.js";

const digest = text => createHash("sha256").update(text).digest("hex");

function analysisInput() {
  const sources = [{ path: "fixture.py", sha256: digest("fixture source") }];
  const provenance = {
    schema_version: 1,
    method: { name: "fixture", callable: "measure", runner: "test" },
    settings: {
      sampling_stride: 1, maximum_half_walk_px: 1, benchmark_resolution_um_per_px: 1,
      benchmark_result_to_px_divisor: 1, outlier_tolerance_fraction: 0,
      low_transect_count_threshold: 1, reported_measurement_unit: "px",
      input_mask_processing: "none", low_transect_count_action: "flag_only",
    },
    benchmark: { name: "fixture", version: null, version_basis: "source_sha256",
      runner_policy_source: "test", method_policy_source: "test", sources,
      sha256: digest(JSON.stringify(sources)) },
    adapter: { path: "adapter.py", sha256: digest("adapter") },
    environment: { python: "test", python_implementation: "test", system: "test", machine: "test",
      dependencies: { numpy: "test", scipy: "test", "scikit-image": "test", Pillow: "test" } },
  };
  return {
    result: { schema_version: 1, image_id: "source", width: 1, height: 1, unit: "px", per_strand: [],
      summary: { n_strands: 0, n_measurements_total: 0, n_low_transect: 0, runtime_s: 0,
        image_mean_px: null, image_std_px: null, image_cv_pct: null, pooled_mean_px: null, pooled_std_px: null },
      provenance },
    inputMaskPng: "data:image/png;base64," + png.toString("base64"),
    image: { name: "source.tif", width: 1, height: 1 }, reportPng: new Blob([png], { type: "image/png" }),
    analyzedAt: "2026-01-01T00:00:00Z", exportedAt: "2026-01-02T00:00:00Z",
  };
}

test("the longest supported class filter exports and reopens with original files", async () => {
  const input = { ...analysisInput(), label: "a".repeat(4096) };
  const { metadata, files } = await readAnalysisBundle(await createAnalysisBundle(input));
  assert.equal(metadata.label_filter, input.label);
  assert.deepEqual(Buffer.from(await files["mask.png"].arrayBuffer()), png);
  assert.deepEqual(Buffer.from(await files["report.png"].arrayBuffer()), png);
});

test("an overlong class filter is refused before producing a download", async () => {
  await assert.rejects(createAnalysisBundle({ ...analysisInput(), label: "a".repeat(4097) }), /class filter/);
});

test("a damaged report image is refused by the exporter", async () => {
  const damaged = Buffer.from(png);
  damaged[damaged.length - 1] ^= 1;
  await assert.rejects(createAnalysisBundle({ ...analysisInput(), reportPng: new Blob([damaged], { type: "image/png" }) }), /checksum/);
});

test("the exporter checks the supplied source manifest fingerprint", async () => {
  const input = analysisInput();
  input.result.provenance.benchmark.sha256 = digest("other source");
  await assert.rejects(createAnalysisBundle(input), /fingerprint/);
});

test("member limits and the complete ZIP size include their exact upper bounds", () => {
  for (const [name, { maxBytes }] of Object.entries(BUNDLE_FILES)) {
    assert.doesNotThrow(() => validateBundleFileSize(name, maxBytes));
    assert.throws(() => validateBundleFileSize(name, maxBytes + 1), /size limit/);
  }
  const entries = [{ name: "mask.png", data: png }];
  const total = createStoredZip(entries).size;
  assert.equal(createStoredZip(entries, { maxBytes: total }).size, total);
  assert.throws(() => createStoredZip(entries, { maxBytes: total - 1 }), /size limit/);
});

test("oversized reports are refused before reading their bytes", async () => {
  class OversizedReport extends Blob {
    get size() { return BUNDLE_FILES["report.png"].maxBytes + 1; }
    async arrayBuffer() { assert.fail("Oversized report bytes were read"); }
  }
  const reportPng = new OversizedReport([], { type: "image/png" });
  await assert.rejects(createAnalysisBundle({ ...analysisInput(), reportPng }), /report\.png.*size limit/);
});
