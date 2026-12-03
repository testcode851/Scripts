import { localProjectClient } from "./local-project-client.js";
import { isImageDigest, isStorageId, validateBatchMetadata, validateDocumentMetadata,
  validateSavedRevision, validateThumbnail } from "./project-schema.js";

function storageError(name, message, options) {
  return Object.assign(new Error(message, options), { name });
}

function dataError(cause) {
  return storageError("ProjectStorageDataError", `The saved project is invalid: ${cause.message}`, { cause });
}

function prepareDocument(document, { requireBlob = false } = {}) {
  const original = document?.session?.image;
  const { blob, ...image } = original || {};
  const hasBlob = original != null && Object.hasOwn(original, "blob");
  if ((requireBlob || hasBlob) && (!(blob instanceof Blob) || !blob.size)) {
    throw new TypeError("A project image needs a nonempty original file.");
  }
  const metadata = { ...document, session: { ...document?.session, image } };
  validateDocumentMetadata(metadata, { requireDigest: !hasBlob });
  // Later edits belong to a new checkpoint while this original is being verified.
  return { metadata: structuredClone(metadata), blob, digest: hasBlob ? null : metadata.imageDigest };
}

/** Loads the batch manifest separately from each image's document and original file. */
export function createProjectStore({ client = localProjectClient } = {}) {
  let closed = false;
  function checkOpen() {
    if (closed) throw storageError("ProjectStorageClosedError", "Project storage is closed.");
  }
  function validateHead(head) {
    validateSavedRevision(head);
    if (head.value !== null) validateBatchMetadata(head.value);
    return head;
  }
  async function read() {
    checkOpen();
    const head = await client.json("batch");
    try { return validateHead(head); } catch (error) { throw dataError(error); }
  }
  async function readDocument(id) {
    checkOpen();
    if (!isStorageId(id)) throw new TypeError("A project document identity is required.");
    const record = await client.json(`documents/${encodeURIComponent(id)}`);
    try {
      validateDocumentMetadata(record);
      if (record.id !== id) throw new Error("The requested image document is invalid.");
    } catch (error) { throw dataError(error); }
    const { imageDigest, ...value } = record;
    const blob = await client.readImage(value.session.image, imageDigest);
    return { ...value, session: { ...value.session, image: { ...value.session.image, blob } } };
  }
  async function stageDocument(document) {
    checkOpen();
    if (document?.thumbnailUrl) validateThumbnail(document.thumbnailUrl);
    const { metadata, blob } = prepareDocument(document, { requireBlob: true });
    // Returning only metadata lets the importer release the original after upload.
    const digest = await client.digest(blob);
    if (!isImageDigest(digest)) throw new TypeError("Invalid original-image fingerprint.");
    checkOpen();
    await client.uploadImage({ ...metadata.session.image, blob }, digest);
    metadata.imageDigest = digest;
    return metadata;
  }
  async function write(project, expectedRevision, documents = [], { onProgress } = {}) {
    checkOpen();
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new TypeError("An expected project revision is required.");
    if (!Number.isSafeInteger(expectedRevision + 1)) throw new RangeError("The project revision is too large.");
    validateBatchMetadata(project);
    if (!Array.isArray(documents)) throw new TypeError("Project documents must be an array.");
    const ids = new Set();
    const items = new Map(project.items.map(item => [item.id, item]));
    const prepared = documents.map(document => prepareDocument(document));
    for (const { metadata: document } of prepared) {
      if (ids.has(document.id) || !items.has(document.id)) throw new TypeError("Saved documents must appear exactly once in the project image list.");
      if (document.session.snapshot.annotations.length !== items.get(document.id).annotationCount) {
        throw new TypeError("The project annotation count does not match its image document.");
      }
      ids.add(document.id);
    }
    // Copy the checkpoint before yielding so later edits belong to the next save.
    const value = structuredClone(project);
    const identities = new Map();
    for (let index = 0; index < prepared.length; index += 1) {
      const item = prepared[index];
      const fileName = item.metadata.session.image.fileName;
      await onProgress?.({ phase: "checking", completed: index, total: prepared.length, fileName });
      try { if (item.blob) item.digest = await client.digest(item.blob); }
      catch (cause) {
        if (!onProgress) throw cause;
        const error = new Error(`Could not check “${fileName}”. ${cause.message || String(cause)}`, { cause });
        error.name = cause.name || "Error";
        throw error;
      }
      if (!isImageDigest(item.digest)) throw new TypeError("Invalid original-image fingerprint.");
      const image = item.metadata.session.image;
      const signature = `${item.digest}:${image.width}:${image.height}`;
      if (identities.has(image.id) && identities.get(image.id) !== signature) {
        throw storageError("ProjectImageIdentityError", "An image identity cannot be reused for different image bytes or dimensions.");
      }
      identities.set(image.id, signature);
      await onProgress?.({ phase: "checking", completed: index + 1, total: prepared.length, fileName });
    }
    // Upload one original at a time. Only the final metadata commit publishes the queue.
    for (let index = 0; index < prepared.length; index += 1) {
      checkOpen();
      const { metadata, blob, digest } = prepared[index];
      const fileName = metadata.session.image.fileName;
      await onProgress?.({ phase: "saving", completed: index, total: prepared.length, fileName });
      if (blob) await client.uploadImage({ ...metadata.session.image, blob }, digest);
      metadata.imageDigest = digest;
      await onProgress?.({ phase: "saving", completed: index + 1, total: prepared.length, fileName });
    }
    checkOpen();
    const saved = await client.json("batch", { method: "PUT", value: {
      expectedRevision, value, documents: prepared.map(item => item.metadata),
    } });
    if (saved.revision !== expectedRevision + 1) throw new Error("Invalid saved project revision.");
    return saved.revision;
  }
  return { read, readDocument, stageDocument, write, close() { closed = true; } };
}
