import { emptyClassCatalog, normalizeClassCatalog, readStoredClassCatalog } from "../model/class-catalog.js";
import { localProjectClient } from "./local-project-client.js";

const validRevision = value => Number.isSafeInteger(value) && value >= 0;

export function createClassCatalogStore({
  client = localProjectClient,
  backingStore = {
    read: () => client.json("catalog"),
    async write(value, expectedRevision) {
      const saved = await client.json("catalog", { method: "PUT", value: { value, expectedRevision } });
      return saved.revision;
    },
  },
} = {}) {
  let closed = false;

  function checkOpen() {
    if (closed) throw new Error("Class catalog storage is closed.");
  }

  async function load() {
    checkOpen();
    const record = await backingStore.read();
    if (!record || !validRevision(record.revision) || (record.revision === 0 && record.value !== null)) {
      throw new Error("Invalid saved class catalog revision.");
    }
    if (record.value === null) return { revision: record.revision, catalog: emptyClassCatalog() };
    try {
      return { revision: record.revision, catalog: readStoredClassCatalog(record.value) };
    } catch (cause) {
      const error = new Error(`The saved class catalog is invalid. Import a backup or create a replacement in Classes, then Apply. ${cause.message}`, { cause });
      error.name = "ClassCatalogDataError";
      error.catalogRevision = record.revision;
      throw error;
    }
  }

  async function save(catalog, expectedRevision) {
    checkOpen();
    if (!validRevision(expectedRevision)) throw new TypeError("An expected class catalog revision is required.");
    if (!Number.isSafeInteger(expectedRevision + 1)) throw new RangeError("The class catalog revision is too large.");
    const revision = await backingStore.write(normalizeClassCatalog(catalog), expectedRevision);
    if (revision !== expectedRevision + 1) throw new Error("Invalid saved class catalog revision.");
    return revision;
  }

  return {
    load,
    save,
    close() {
      if (closed) return;
      closed = true;
      backingStore.close?.();
    },
  };
}
