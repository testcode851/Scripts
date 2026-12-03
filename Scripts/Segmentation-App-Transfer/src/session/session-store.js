import { localProjectClient } from "./local-project-client.js";
import { isImageDigest, validateSavedRevision, validateSessionMetadata } from "./project-schema.js";

function storageError(name, message, options) {
  const error = new Error(message, options);
  error.name = name;
  return error;
}

/** Stores recovery metadata and original image files in the current local project. */
export function createSessionStore({ client = localProjectClient } = {}) {
  let closed = false;
  function checkOpen() {
    if (closed) throw storageError("SessionStorageClosedError", "Session storage is closed.");
  }
  async function read() {
    checkOpen();
    const head = await client.json("session");
    try {
      validateSavedRevision(head);
      if (head.value !== null) {
        validateSessionMetadata(head.value);
        if (head.value.image && !isImageDigest(head.value.image.digest)) throw new TypeError("Invalid original-image fingerprint.");
      }
    } catch (cause) {
      throw storageError("SessionStorageDataError", `The saved project record is invalid: ${cause.message}`, { cause });
    }
    if (head.value === null || head.value.image === null) return head;
    const { digest, ...image } = head.value.image;
    const blob = await client.readImage(image, digest);
    return { revision: head.revision, value: { ...head.value, image: { ...image, blob } } };
  }
  async function update(value, expectedRevision) {
    checkOpen();
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new TypeError("An expected session revision is required.");
    if (!Number.isSafeInteger(expectedRevision + 1)) throw new RangeError("The session revision is too large.");
    let metadata = value;
    if (value !== null) {
      const { blob, ...image } = value?.image || {};
      metadata = structuredClone({ ...value, image: value?.image === null ? null : image });
      validateSessionMetadata(metadata);
      if (metadata.image !== null) {
        if (!(blob instanceof Blob) || !blob.size) throw new TypeError("A session image needs a nonempty original file.");
        metadata.image.digest = await client.uploadImage({ ...metadata.image, blob });
        if (!isImageDigest(metadata.image.digest)) throw new TypeError("Invalid original-image fingerprint.");
      }
    }
    checkOpen();
    const saved = await client.json("session", { method: value === null ? "DELETE" : "PUT", value: {
      expectedRevision, ...(value === null ? {} : { value: metadata }),
    } });
    if (saved.revision !== expectedRevision + 1) throw new Error("Invalid saved session revision.");
    return saved.revision;
  }
  return {
    read,
    write(value, expectedRevision) {
      if (value === null) return Promise.reject(new TypeError("Use clear() to remove a saved session."));
      return update(value, expectedRevision);
    },
    clear: expectedRevision => update(null, expectedRevision),
    close() { closed = true; },
  };
}
