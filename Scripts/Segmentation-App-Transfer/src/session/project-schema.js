import { validateSessionSnapshot } from "./session-snapshot.js";

const statuses = new Set(["not-started", "in-progress", "complete"]);
export const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const hasText = value => typeof value === "string" && value.trim().length > 0;

export const isStorageId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value)
  && !["__proto__", "constructor", "prototype"].includes(value);
export const isImageDigest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export const isPixelSize = value => isObject(value) && Number.isSafeInteger(value.width) && value.width > 0
  && Number.isSafeInteger(value.height) && value.height > 0;

export function validateThumbnail(value) {
  if (typeof value !== "string" || value.length > 100000 || !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(value)) {
    throw new TypeError("The image queue thumbnail is invalid.");
  }
}

export function validateSavedRevision(head) {
  if (!isObject(head) || !Number.isSafeInteger(head.revision) || head.revision < 0
    || (head.value !== null && head.revision < 1)) throw new TypeError("The project revision is invalid.");
}

export function validateBatchMetadata(value) {
  if (!isObject(value) || value.version !== 1 || !isStorageId(value.id) || !hasText(value.name)
    || value.name.length > 160 || !Array.isArray(value.items)) throw new TypeError("The image batch is invalid.");
  const ids = new Set();
  for (const item of value.items) {
    if (!isObject(item) || !isStorageId(item.id) || ids.has(item.id) || !hasText(item.name)
      || !statuses.has(item.status) || !Number.isSafeInteger(item.annotationCount) || item.annotationCount < 0) {
      throw new TypeError("The image queue is invalid.");
    }
    if (Object.hasOwn(item, "thumbnailUrl")) validateThumbnail(item.thumbnailUrl);
    ids.add(item.id);
  }
  if (value.activeId !== null && !ids.has(value.activeId)) throw new TypeError("The active image is missing from the queue.");
}

/** The stored v1 metadata is independent of browser Blobs and server file paths. */
export function validateSessionMetadata(value, { allowEmpty = true } = {}) {
  if (!isObject(value) || value.schemaVersion !== 1 || !Number.isFinite(value.savedAt) || value.savedAt < 0) {
    throw new TypeError("The saved session metadata is invalid.");
  }
  if (value.image === null && allowEmpty) {
    validateSessionSnapshot(value.snapshot);
    return;
  }
  const image = value.image;
  if (!isPixelSize(image) || !isStorageId(image.id) || !hasText(image.fileName)
    || typeof image.fileType !== "string" || !Number.isFinite(image.lastModified) || Object.hasOwn(image, "blob")) {
    throw new TypeError("The saved image metadata is invalid.");
  }
  validateSessionSnapshot(value.snapshot, image);
}

/** Before the original is hashed, the browser validates all fields except its digest. */
export function validateDocumentMetadata(document, { requireDigest = true } = {}) {
  if (!isObject(document) || !isStorageId(document.id) || !isPixelSize(document.displaySize)
    || (requireDigest && !isImageDigest(document.imageDigest))) {
    throw new TypeError("The saved image document is invalid.");
  }
  validateSessionMetadata(document.session, { allowEmpty: false });
}
