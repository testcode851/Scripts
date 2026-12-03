import { crc32 } from "../utils/crc32.js";
import { resultsCsv } from "./analytics-data.js";
import {
  BUNDLE_FILES, HASHED_FILES, MAX_ARCHIVE_BYTES, invalidBundle, sha256, validateBundleFileSize,
  validateBundleMetadata, validateBundlePng,
} from "./analysis-bundle-format.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function decode(bytes, name) {
  try {
    return decoder.decode(bytes);
  } catch {
    invalidBundle(`${name} is not valid UTF-8 text.`);
  }
}

function equalBytes(a, b) {
  return a.byteLength === b.byteLength && a.every((byte, index) => byte === b[index]);
}

function readStoredFiles(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const within = (offset, length, end = bytes.length) => {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0 || offset > end - length) invalidBundle("the ZIP is truncated or has invalid offsets.");
  };
  const u16 = (offset) => { within(offset, 2); return view.getUint16(offset, true); };
  const u32 = (offset) => { within(offset, 4); return view.getUint32(offset, true); };
  const expectedFileCount = Object.keys(BUNDLE_FILES).length;
  const end = bytes.length - 22;
  within(end, 22);
  if (u32(end) !== 0x06054b50 || u16(end + 20) !== 0) {
    invalidBundle("use the original exported ZIP; ZIP comments, trailing content, and repacked archives are unsupported.");
  }
  if (u16(end + 4) !== 0 || u16(end + 6) !== 0 || u16(end + 8) !== expectedFileCount || u16(end + 10) !== expectedFileCount) {
    invalidBundle("the ZIP must contain exactly the four exported files in one archive.");
  }
  const directorySize = u32(end + 12);
  const directoryStart = u32(end + 16);
  if (directoryStart + directorySize !== end) invalidBundle("the ZIP directory size is inconsistent.");
  within(directoryStart, directorySize, end);
  const files = {};
  let directory = directoryStart;
  let expectedLocal = 0;
  for (let index = 0; index < expectedFileCount; index += 1) {
    within(directory, 46, end);
    if (u32(directory) !== 0x02014b50) invalidBundle("the ZIP directory is damaged.");
    if (u16(directory + 10) !== 0 || u16(directory + 8) !== 0x0800) {
      invalidBundle("compressed or encrypted ZIP entries are unsupported. Use the original exported ZIP.");
    }
    if (u16(directory + 4) !== 20 || u16(directory + 6) !== 20 ||
        u16(directory + 30) !== 0 || u16(directory + 32) !== 0 ||
        u16(directory + 34) !== 0 || u16(directory + 36) !== 0 ||
        u32(directory + 38) !== 0) {
      invalidBundle("repacked ZIP entries are unsupported. Use the original exported ZIP.");
    }
    const length = u32(directory + 24);
    const nameLength = u16(directory + 28);
    const local = u32(directory + 42);
    const checksum = u32(directory + 16);
    within(directory + 46, nameLength, end);
    const encodedName = bytes.subarray(directory + 46, directory + 46 + nameLength);
    const name = decode(encodedName, "ZIP filename");
    if (!Object.hasOwn(BUNDLE_FILES, name) || Object.hasOwn(files, name) || !equalBytes(encodedName, encoder.encode(name))) {
      invalidBundle("the ZIP contains an unexpected or duplicate filename.");
    }
    validateBundleFileSize(name, length);
    if (u32(directory + 20) !== length) invalidBundle("stored ZIP sizes are inconsistent.");
    if (local !== expectedLocal) invalidBundle("ZIP file entries overlap or have unrecognized content between them.");
    within(local, 30 + nameLength, directoryStart);
    if (u32(local) !== 0x04034b50 || u16(local + 4) !== 20 ||
        u16(local + 6) !== 0x0800 || u16(local + 8) !== 0 ||
        u16(local + 10) !== u16(directory + 12) ||
        u16(local + 12) !== u16(directory + 14) ||
        u32(local + 14) !== checksum || u32(local + 18) !== length ||
        u32(local + 22) !== length || u16(local + 26) !== nameLength ||
        u16(local + 28) !== 0 ||
        !equalBytes(bytes.subarray(local + 30, local + 30 + nameLength), encodedName)) {
      invalidBundle("the local ZIP headers do not match the directory.");
    }
    const dataStart = local + 30 + nameLength;
    within(dataStart, length, directoryStart);
    const data = bytes.subarray(dataStart, dataStart + length);
    if (crc32(data) !== checksum) invalidBundle(`${name} has a damaged ZIP checksum.`);
    files[name] = data;
    expectedLocal = dataStart + length;
    directory += 46 + nameLength;
  }
  if (directory !== end || expectedLocal !== directoryStart) invalidBundle("the ZIP has unrecognized or overlapping content.");
  return files;
}

/** Check the bundle's hashes and compare the exported CSV with the recorded measurements. */
export async function readAnalysisBundle(file) {
  if (!(file instanceof Blob) || file.size < 22) invalidBundle("choose an exported analysis ZIP file.");
  if (file.size > MAX_ARCHIVE_BYTES) invalidBundle("the ZIP exceeds the 256 MiB supported size limit.");
  if (!globalThis.crypto?.subtle) invalidBundle("file verification is unavailable in this browser.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const contents = readStoredFiles(bytes);
  let metadata;
  try {
    metadata = JSON.parse(decode(contents["analysis.json"], "analysis.json"));
  } catch (error) {
    if (error.message.startsWith("Invalid analysis bundle:")) throw error;
    invalidBundle("analysis.json is not valid JSON.");
  }
  await validateBundleMetadata(metadata);
  validateBundlePng(contents["mask.png"], "mask.png", metadata.image);
  validateBundlePng(contents["report.png"], "report.png");
  await Promise.all(HASHED_FILES.map(async (name) => {
    const record = metadata.files[name];
    if (record.bytes !== contents[name].byteLength || record.sha256 !== await sha256(contents[name])) {
      invalidBundle(`${name} does not match its saved fingerprint.`);
    }
  }));
  if (!equalBytes(encoder.encode(resultsCsv(metadata.measurements, metadata.calibration)), contents["results.csv"])) {
    invalidBundle("results.csv disagrees with the saved measurements or calibration.");
  }
  return {
    metadata,
    files: Object.fromEntries(Object.entries(contents).map(([name, data]) =>
      [name, new Blob([data], { type: BUNDLE_FILES[name].type })])),
  };
}
