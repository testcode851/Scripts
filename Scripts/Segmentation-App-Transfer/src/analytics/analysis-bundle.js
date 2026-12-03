import { PNG_DATA_URL_PREFIX } from "../image/png-header.js";
import { base64ByteLength } from "../io/image-base64.js";
import { crc32 } from "../utils/crc32.js";
import { measurementUnits, normalizeCalibration, resultsCsv } from "./analytics-data.js";
import {
  MAX_ARCHIVE_BYTES, sha256, validateBundleFileSize, validateBundleMetadata, validateBundlePng,
} from "./analysis-bundle-format.js";

const encoder = new TextEncoder();
const ZIP32_LIMIT = 0xffffffff;

/** Write a ZIP32 archive using the stored (uncompressed) method for every entry. */
export function createStoredZip(entries, { allowFolders = false, maxBytes = ZIP32_LIMIT - 1 } = {}) {
  if (typeof allowFolders !== "boolean") throw new TypeError("Archive folder support must be true or false.");
  if (!Array.isArray(entries) || !entries.length || entries.length >= 0xffff) {
    throw new Error("The analysis archive must contain between 1 and 65,534 files.");
  }
  const names = new Set();
  const files = Array.from(entries, (entry) => {
    const { name, data } = entry || {};
    if (allowFolders) {
      const segments = typeof name === "string" ? name.split("/") : [];
      if (!segments.length || segments.some(segment => !segment || segment.length > 255 || segment === "." || segment === ".."
        || /[<>:"\\|?*\x00-\x1f\x7f]/.test(segment) || /[. ]$/.test(segment) || /\p{Surrogate}/u.test(segment)
        || /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(segment))) {
        throw new Error("Archive paths must contain safe relative folder and filenames.");
      }
    } else if (typeof name !== "string" || !name || name === "." || name === ".." ||
        /[\/\\:\x00-\x1f\x7f]/.test(name) || /[. ]$/.test(name)) {
      throw new Error("Archive filenames must be safe filenames without folders.");
    }
    const encodedName = encoder.encode(name);
    if (encodedName.length > 0xffff) throw new Error("An archive filename is too long.");
    const normalizedName = name.normalize("NFC").toLowerCase();
    if (names.has(normalizedName)) throw new Error("Archive filenames must be unique.");
    names.add(normalizedName);
    if (!(data instanceof Uint8Array)) throw new Error("Archive file contents must be bytes.");
    if (data.byteLength >= ZIP32_LIMIT) throw new Error("An archive file exceeds the ZIP size limit.");
    return { encodedName, data };
  });
  if (allowFolders) {
    for (const name of names) {
      const segments = name.split("/");
      for (let length = 1; length < segments.length; length += 1) {
        if (names.has(segments.slice(0, length).join("/"))) {
          throw new Error("An archive path cannot be both a file and a folder.");
        }
      }
    }
  }

  // Check the ZIP32 offset limit before scanning the file contents for checksums.
  const directorySize = files.reduce((size, file) => size + 46 + file.encodedName.length, 0);
  const directoryOffset = files.reduce((size, file) => size + 30 + file.encodedName.length + file.data.byteLength, 0);
  if (directorySize >= ZIP32_LIMIT || directoryOffset + directorySize + 22 >= ZIP32_LIMIT) {
    throw new Error("The analysis archive exceeds the ZIP size limit.");
  }
  if (directoryOffset + directorySize + 22 > maxBytes) throw new Error("The archive exceeds its supported size limit.");
  const contents = [];
  const directory = [];
  let offset = 0;
  for (const { encodedName, data } of files) {
    const checksum = crc32(data);
    const local = new Uint8Array(30 + encodedName.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, 0x0800, true); // ZIP general-purpose flag for UTF-8 filenames.
    localView.setUint16(12, 0x0021, true); // January 1, 1980 is the earliest DOS file date.
    localView.setUint32(14, checksum, true);
    localView.setUint32(18, data.byteLength, true);
    localView.setUint32(22, data.byteLength, true);
    localView.setUint16(26, encodedName.length, true);
    local.set(encodedName, 30);
    contents.push(local, data);

    const central = new Uint8Array(46 + encodedName.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(8, 0x0800, true);
    centralView.setUint16(14, 0x0021, true);
    centralView.setUint32(16, checksum, true);
    centralView.setUint32(20, data.byteLength, true);
    centralView.setUint32(24, data.byteLength, true);
    centralView.setUint16(28, encodedName.length, true);
    centralView.setUint32(42, offset, true);
    central.set(encodedName, 46);
    directory.push(central);
    offset += local.byteLength + data.byteLength;
  }
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, files.length, true);
  endView.setUint16(10, files.length, true);
  endView.setUint32(12, directorySize, true);
  endView.setUint32(16, directoryOffset, true);
  return new Blob([...contents, ...directory, end], { type: "application/zip" });
}

function maskBytes(source, size) {
  if (typeof source !== "string" || !source.startsWith(PNG_DATA_URL_PREFIX)) {
    throw new Error("The exact analyzed mask PNG is unavailable.");
  }
  const encoded = source.slice(PNG_DATA_URL_PREFIX.length);
  const sizeBytes = base64ByteLength(encoded);
  if (sizeBytes < 0) throw new Error("The analyzed mask PNG has invalid base64 data.");
  validateBundleFileSize("mask.png", sizeBytes);
  const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
  validateBundlePng(bytes, "mask.png", size);
  return bytes;
}

async function fileRecord(bytes) {
  return { sha256: await sha256(bytes), bytes: bytes.byteLength };
}

export async function createAnalysisBundle({
  result, inputMaskPng, image, label, calibration, analyzedAt, exportedAt,
  selectedStrand = null, reportPng, renderingProvenance = null,
}) {
  if (result?.schema_version !== 1 || !Array.isArray(result.per_strand) || !image) {
    throw new Error("A complete, matching analysis is required to export a bundle.");
  }
  if (!(reportPng instanceof Blob) || reportPng.type !== "image/png") {
    throw new Error("The analysis report PNG is unavailable.");
  }
  validateBundleFileSize("report.png", reportPng.size);
  const normalizedCalibration = calibration == null ? null : normalizeCalibration(calibration, image);
  if (calibration != null && !normalizedCalibration) throw new Error("The analysis calibration is invalid.");

  // Capture the metadata and CSV together so they describe the same analysis.
  const metadata = JSON.parse(JSON.stringify({
    schema_version: 1,
    analyzed_at: analyzedAt,
    exported_at: exportedAt,
    image,
    label_filter: label === "" || label == null ? null : label,
    calibration: normalizedCalibration,
    units: measurementUnits(normalizedCalibration),
    selected_strand_id: selectedStrand,
    provenance: renderingProvenance
      ? { ...result.provenance, rendering: renderingProvenance } : result.provenance,
    measurements: {
      image_id: result.image_id, width: result.width, height: result.height, unit: result.unit,
      summary: result.summary, per_strand: result.per_strand,
    },
  }));
  const mask = maskBytes(inputMaskPng, metadata.image);
  const csv = encoder.encode(resultsCsv(metadata.measurements, metadata.calibration));
  validateBundleFileSize("results.csv", csv.byteLength);
  const report = new Uint8Array(await reportPng.arrayBuffer());
  validateBundlePng(report, "report.png");
  const [maskRecord, csvRecord, reportRecord] = await Promise.all([
    fileRecord(mask), fileRecord(csv), fileRecord(report),
  ]);
  metadata.files = { "mask.png": maskRecord, "results.csv": csvRecord, "report.png": reportRecord };
  await validateBundleMetadata(metadata);
  const json = encoder.encode(`${JSON.stringify(metadata, null, 2)}\n`);
  validateBundleFileSize("analysis.json", json.byteLength);
  return createStoredZip([
    { name: "mask.png", data: mask },
    { name: "results.csv", data: csv },
    { name: "analysis.json", data: json },
    { name: "report.png", data: report },
  ], { maxBytes: MAX_ARCHIVE_BYTES });
}
