import { measurementUnits, normalizeCalibration } from "./analytics-data.js";

const MiB = 1024 * 1024;
export const MAX_ARCHIVE_BYTES = 256 * MiB;
export const BUNDLE_FILES = Object.freeze({
  "mask.png": { type: "image/png", maxBytes: 12 * MiB },
  "results.csv": { type: "text/csv", maxBytes: 24 * MiB },
  "analysis.json": { type: "application/json", maxBytes: 192 * MiB },
  "report.png": { type: "image/png", maxBytes: 96 * MiB },
});
export const HASHED_FILES = Object.keys(BUNDLE_FILES).filter(name => name !== "analysis.json");
const encoder = new TextEncoder();

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value >>> 0;
});
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value, maximum = 4096) => typeof value === "string" && value.length > 0 && value.length <= maximum;
const isCount = (value, maximum = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= 0 && value <= maximum;
const isFinitePositive = (value) => Number.isFinite(value) && value > 0;
const isHash = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

export function invalidBundle(message) {
  throw new Error(`Invalid analysis bundle: ${message}`);
}

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

function sameValue(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => sameValue(value, b[index]));
  }
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]));
}

export function validateBundlePng(bytes, name, expectedSize = null) {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 45 || !signature.every((value, index) => bytes[index] === value)) invalidBundle(`${name} is not a PNG image.`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) invalidBundle(`${name} has an invalid PNG header.`);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const dimensionLimit = expectedSize ? 12000 : 20000;
  const pixelLimit = expectedSize ? 25_000_000 : 40_000_000;
  if (!width || !height || width > dimensionLimit || height > dimensionLimit || width * height > pixelLimit) {
    invalidBundle(`${name} exceeds the supported image dimensions.`);
  }
  if (expectedSize && (width !== expectedSize.width || height !== expectedSize.height)) {
    invalidBundle("the mask dimensions do not match the saved analysis.");
  }
  let offset = 8;
  let hasPixels = false;
  while (offset < bytes.length) {
    if (offset > bytes.length - 12) invalidBundle(`${name} is truncated.`);
    const length = view.getUint32(offset);
    const type = view.getUint32(offset + 4);
    if (length > bytes.length - offset - 12) invalidBundle(`${name} has an invalid PNG chunk.`);
    if (crc32(bytes.subarray(offset + 4, offset + 8 + length)) !== view.getUint32(offset + 8 + length)) {
      invalidBundle(`${name} has a damaged PNG checksum.`);
    }
    if ([0x6163544c, 0x6663544c, 0x66644154].includes(type)) {
      invalidBundle(`${name} is animated. Analysis bundles require static PNG images.`);
    }
    if (type === 0x49484452 && offset !== 8) invalidBundle(`${name} contains duplicate PNG headers.`);
    if (type === 0x49444154) hasPixels = true;
    offset += length + 12;
    if (type === 0x49454e44) {
      if (length !== 0 || offset !== bytes.length || !hasPixels) invalidBundle(`${name} has an invalid PNG ending.`);
      return;
    }
  }
  invalidBundle(`${name} is missing its PNG ending.`);
}

function validateProvenance(value) {
  if (!isObject(value) || value.schema_version !== 1 ||
      !isObject(value.method) || !["name", "callable", "runner"].every((key) => isText(value.method[key])) ||
      !isObject(value.settings) || !isObject(value.benchmark) || !isObject(value.adapter) || !isObject(value.environment)) {
    invalidBundle("software and measurement settings are incomplete or unsupported.");
  }
  const settings = value.settings;
  if (!isCount(settings.sampling_stride) || settings.sampling_stride < 1 ||
      !isFinitePositive(settings.maximum_half_walk_px) || !isFinitePositive(settings.benchmark_resolution_um_per_px) ||
      !isFinitePositive(settings.benchmark_result_to_px_divisor) ||
      !Number.isFinite(settings.outlier_tolerance_fraction) || settings.outlier_tolerance_fraction < 0 ||
      !isCount(settings.low_transect_count_threshold) || settings.reported_measurement_unit !== "px" ||
      settings.input_mask_processing !== "none" || settings.low_transect_count_action !== "flag_only") {
    invalidBundle("the saved measurement settings are invalid.");
  }
  const benchmark = value.benchmark;
  if (!isText(benchmark.name) || (benchmark.version !== null && !isText(benchmark.version)) ||
      benchmark.version_basis !== "source_sha256" || !isHash(benchmark.sha256) ||
      !isText(benchmark.runner_policy_source, 262144) || !isText(benchmark.method_policy_source, 262144) ||
      !Array.isArray(benchmark.sources) || !benchmark.sources.length || benchmark.sources.length > 10000) {
    invalidBundle("the saved benchmark fingerprint is incomplete.");
  }
  const paths = new Set();
  for (const source of benchmark.sources) {
    if (!isObject(source) || !isText(source.path, 1024) || !/^[a-zA-Z0-9_./-]+\.py$/.test(source.path) ||
        source.path.startsWith("/") || source.path.split("/").some((part) => !part || part === "." || part === "..") ||
        paths.has(source.path) || !isHash(source.sha256)) invalidBundle("the benchmark source manifest is invalid.");
    paths.add(source.path);
  }
  if (!isText(value.adapter.path, 1024) || !isHash(value.adapter.sha256)) invalidBundle("the adapter fingerprint is invalid.");
  const environment = value.environment;
  if (!["python", "python_implementation", "system", "machine"].every((key) => isText(environment[key], 256)) ||
      !isObject(environment.dependencies) ||
      !["numpy", "scipy", "scikit-image", "Pillow"].every((key) => isText(environment.dependencies[key], 256))) {
    invalidBundle("the saved software versions are incomplete.");
  }
}

function validateMeasurements(metadata) {
  const result = metadata.measurements;
  const image = metadata.image;
  if (!isObject(result) || !isText(result.image_id) || result.unit !== "px" ||
      result.width !== image.width || result.height !== image.height ||
      !isObject(result.summary) || !Array.isArray(result.per_strand) || result.per_strand.length > 125000) {
    invalidBundle("the saved measurements do not match the image.");
  }
  const ids = new Set();
  let total = 0;
  let low = 0;
  for (const strand of result.per_strand) {
    if (!isObject(strand) || !isCount(strand.strand_id) || strand.strand_id < 1 || ids.has(strand.strand_id) ||
        !isCount(strand.n_measurements, 25_000_000) || strand.n_measurements < 1 ||
        !Array.isArray(strand.measurements_px) || strand.measurements_px.length !== strand.n_measurements ||
        !strand.measurements_px.every(isFinitePositive) ||
        !Array.isArray(strand.segments) || strand.segments.length !== strand.n_measurements ||
        !strand.segments.every((segment) => Array.isArray(segment) && segment.length === 2 &&
          segment.every((point) => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite)))) {
      invalidBundle("strand IDs, measurements, or transect coordinates are inconsistent.");
    }
    if (!["mean_px", "median_px", "min_px", "max_px"].every((key) => isFinitePositive(strand[key])) ||
        !Number.isFinite(strand.std_px) || strand.std_px < 0 ||
        strand.min_px > strand.max_px || strand.mean_px < strand.min_px - 1e-8 ||
        strand.mean_px > strand.max_px + 1e-8 || strand.median_px < strand.min_px - 1e-8 ||
        strand.median_px > strand.max_px + 1e-8 ||
        !Number.isFinite(strand.centroid_x_px) || strand.centroid_x_px < 0 || strand.centroid_x_px >= image.width ||
        !Number.isFinite(strand.centroid_y_px) || strand.centroid_y_px < 0 || strand.centroid_y_px >= image.height ||
        !isCount(strand.strand_area_px, image.width * image.height) || strand.strand_area_px < 1 ||
        !isCount(strand.skeleton_interior_px, strand.strand_area_px) ||
        !Number.isFinite(strand.solidity) || strand.solidity < 0 || strand.solidity > 1 + 1e-12 ||
        typeof strand.low_transect_count !== "boolean" ||
        strand.low_transect_count !== (strand.n_measurements < metadata.provenance.settings.low_transect_count_threshold)) {
      invalidBundle("a strand has invalid statistics or review flags.");
    }
    ids.add(strand.strand_id);
    total += strand.n_measurements;
    if (strand.low_transect_count) low += 1;
  }
  const summary = result.summary;
  if (summary.n_strands !== result.per_strand.length || summary.n_measurements_total !== total ||
      summary.n_low_transect !== low || !Number.isFinite(summary.runtime_s) || summary.runtime_s < 0) {
    invalidBundle("the summary counts do not match the saved strands.");
  }
  for (const name of ["image_mean_px", "image_std_px", "image_cv_pct", "pooled_mean_px", "pooled_std_px"]) {
    if (total ? (!Number.isFinite(summary[name]) || summary[name] < 0) : summary[name] !== null) {
      invalidBundle("the measurement summary has invalid statistics.");
    }
  }
  if (metadata.selected_strand_id !== null && !ids.has(metadata.selected_strand_id)) invalidBundle("the selected strand is missing.");
}

export async function validateBundleMetadata(value) {
  validateNesting(value);
  if (!isObject(value) || value.schema_version !== 1) invalidBundle("the analysis metadata version is unsupported.");
  if (![value.analyzed_at, value.exported_at].every((date) =>
    isText(date, 128) && Number.isFinite(Date.parse(date)))) invalidBundle("the saved dates are invalid.");
  const image = value.image;
  if (!isObject(image) || !isText(image.name) ||
      !isCount(image.width, 12000) || !image.width || !isCount(image.height, 12000) || !image.height ||
      image.width * image.height > 25_000_000 ||
      (image.file_size_bytes != null && !isCount(image.file_size_bytes)) ||
      (image.last_modified_ms != null && (!Number.isSafeInteger(image.last_modified_ms) ||
        Math.abs(image.last_modified_ms) > 8.64e15)) ||
      (image.media_type != null && !isText(image.media_type, 256))) invalidBundle("the saved image details are invalid.");
  if (value.label_filter !== null && !isText(value.label_filter)) invalidBundle("the saved class filter is invalid.");
  if (value.calibration !== null) {
    let normalized = null;
    try { normalized = normalizeCalibration(value.calibration, image); } catch { /* Reject malformed reference points. */ }
    if (!normalized || !sameValue(normalized, value.calibration)) invalidBundle("the saved calibration is invalid or inconsistent.");
  }
  if (!sameValue(measurementUnits(value.calibration), value.units)) invalidBundle("the saved units disagree with the calibration.");
  validateProvenance(value.provenance);
  validateMeasurements(value);
  if (!isObject(value.files) || Object.keys(value.files).length !== HASHED_FILES.length ||
      !HASHED_FILES.every((name) => isObject(value.files[name]) && isHash(value.files[name].sha256) &&
        isCount(value.files[name].bytes, BUNDLE_FILES[name].maxBytes))) invalidBundle("file verification details are incomplete.");
  const manifest = value.provenance.benchmark.sources.map(({ path, sha256: hash }) => ({ path, sha256: hash }));
  if (await sha256(encoder.encode(JSON.stringify(manifest))) !== value.provenance.benchmark.sha256) {
    invalidBundle("the benchmark source manifest does not match its fingerprint.");
  }
}

function validateNesting(value, depth = 0) {
  if (typeof value === "number" && !Number.isFinite(value)) invalidBundle("the saved metadata contains a non-finite number.");
  if (value === null || typeof value !== "object") return;
  if (depth > 64) invalidBundle("the saved metadata is nested too deeply.");
  if (Array.isArray(value)) {
    for (const item of value) validateNesting(item, depth + 1);
  } else {
    for (const key of Object.keys(value)) validateNesting(value[key], depth + 1);
  }
}

export async function sha256(bytes) {
  if (!globalThis.crypto?.subtle) invalidBundle("file verification is unavailable in this browser.");
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function validateBundleFileSize(name, size) {
  if (!Object.hasOwn(BUNDLE_FILES, name) || !isCount(size, BUNDLE_FILES[name].maxBytes)) {
    invalidBundle(`${name} exceeds its supported size limit.`);
  }
}
