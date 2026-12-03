import { readStoredClassCatalog } from "../src/model/class-catalog.js";
import { isObject, validateBatchMetadata, validateDocumentMetadata, validateSessionMetadata } from "../src/session/project-schema.js";
import { checked, failure, invalid } from "./project-storage-errors.js";

function validatePreferences(value) {
  if (!isObject(value) || Object.keys(value).some(key => key !== "activeClass")
    || (value.activeClass !== null && (typeof value.activeClass !== "string" || value.activeClass.length > 1024))) {
    invalid("Invalid active class preference.");
  }
  if (value.activeClass !== null) {
    let choice;
    try { choice = JSON.parse(value.activeClass); } catch { invalid("Invalid active class preference."); }
    if (!isObject(choice) || choice.version !== 1 || !Number.isSafeInteger(choice.id) || choice.id < 0
      || typeof choice.name !== "string" || !choice.name.trim()) invalid("Invalid active class preference.");
  }
}

function requireCurrentRevision(head, expectedRevision, section) {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || !Number.isSafeInteger(expectedRevision + 1)) {
    invalid("A valid expected revision is required.");
  }
  if (head.revision === expectedRevision) return;
  if (section === "catalog") {
    throw failure(409, "ClassCatalogConflictError", "Another tab changed the class catalog. Reload it before saving.");
  }
  throw failure(409, section === "batch" ? "ProjectConflictError" : "SessionConflictError",
    "Another tab changed the saved project. Reload before saving over it.");
}

function mergeBatchDocuments(batch, existing, suppliedDocuments) {
  checked(validateBatchMetadata, batch);
  if (!Array.isArray(suppliedDocuments)) invalid("Project documents must be an array.");
  const supplied = new Map();
  const ids = new Set(batch.items.map(item => item.id));
  for (const document of suppliedDocuments) {
    checked(validateDocumentMetadata, document);
    if (!ids.has(document.id) || supplied.has(document.id)) {
      invalid("Saved documents must appear exactly once in the image list.");
    }
    supplied.set(document.id, document);
  }
  const documents = {};
  for (const item of batch.items) {
    let document = supplied.get(item.id);
    if (!document) {
      if (!Object.hasOwn(existing, item.id)) invalid("A document is missing from the image batch.");
      document = existing[item.id];
      checked(validateDocumentMetadata, document);
    }
    if (document.session.snapshot.annotations.length !== item.annotationCount) {
      invalid("The image queue's annotation count does not match the document.");
    }
    documents[item.id] = document;
  }
  return documents;
}

/** Serialize all writes with uploads for the same project. Read the revision only after acquiring the lock. */
export function createProjectManifestRepository({ serial, readManifest, writeManifest, publish }) {
  function write(projectId, section, { expectedRevision, value, documents }) {
    return serial(projectId, async () => {
      const previous = await readManifest(projectId);
      if (section === "preferences") {
        validatePreferences(value);
        await writeManifest(projectId, { ...previous, preferences: value });
        return { value };
      }
      if (!["batch", "session", "catalog"].includes(section)) invalid("Unknown project metadata section.");
      requireCurrentRevision(previous[section], expectedRevision, section);
      const next = { ...previous };
      if (section === "batch") next.documents = mergeBatchDocuments(value, previous.documents, documents || []);
      if (section === "session" && value !== null) checked(validateSessionMetadata, value);
      if (section === "catalog") value = checked(readStoredClassCatalog, value);
      const revision = expectedRevision + 1;
      next[section] = { revision, value };
      // publish verifies every image reference, atomically writes the manifest, then cleans up.
      await publish(projectId, previous, next);
      return { revision };
    });
  }
  return { write };
}
