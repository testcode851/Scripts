import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createProjectManifestRepository } from "../scripts/project-manifest-repository.js";
import { disposableProject } from "./support/project-service.js";

const emptyBatch = name => ({ version: 1, id: "batch", name, activeId: null, items: [] });

test("a failed publication leaves the previous head available for an identical retry", async () => {
  let stored = { batch: { revision: 0, value: null }, documents: {} };
  const initial = structuredClone(stored);
  let writable = false;
  const repository = createProjectManifestRepository({
    serial: (_, operation) => operation(),
    readManifest: () => stored,
    publish(_, previous, next) {
      assert.equal(previous, stored);
      if (!writable) throw new Error("Disk write failed");
      stored = next;
    },
  });
  const change = { expectedRevision: 0, value: emptyBatch("retry") };
  await assert.rejects(repository.write("test", "batch", change), /Disk write failed/);
  assert.deepEqual(stored, initial);
  writable = true;
  assert.deepEqual(await repository.write("test", "batch", change), { revision: 1 });
  assert.deepEqual(stored.batch, { revision: 1, value: change.value });
});

test("two saves from the same revision serialize and the losing writer can retry", async t => {
  const { project, app } = await disposableProject(t);
  const url = `/${project.id}/batch`;
  const save = (name, expectedRevision) => app.json(url, "PUT", { expectedRevision, value: emptyBatch(name) });
  const outcomes = await Promise.allSettled([save("first", 0), save("second", 0)]);
  assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1);
  const loser = outcomes.findIndex(result => result.status === "rejected");
  assert.equal(outcomes[loser].reason.status, 409);
  assert.equal(outcomes[loser].reason.name, "ProjectConflictError");
  const saved = await app.json(url, "GET");
  assert.equal(saved.revision, 1);
  assert.equal(saved.value.name, loser === 0 ? "second" : "first");
  assert.deepEqual(await save("retried", saved.revision), { revision: 2 });
  assert.deepEqual(await app.json(url, "GET"), { revision: 2, value: emptyBatch("retried") });
});

test("a missing document rejects a batch before publishing or advancing its revision", async t => {
  const { project, app } = await disposableProject(t);
  const manifest = path.join(project.folder, "project.json");
  const before = await readFile(manifest);
  const value = emptyBatch("missing document");
  value.items.push({ id: "one", name: "one.png", status: "not-started", annotationCount: 0 });
  await assert.rejects(app.json(`/${project.id}/batch`, "PUT", { expectedRevision: 0, value }),
    { name: "ProjectStorageDataError", status: 400 });
  assert.deepEqual(await readFile(manifest), before);
  assert.deepEqual(await app.json(`/${project.id}/batch`, "PUT", { expectedRevision: 0, value: emptyBatch("fixed") }),
    { revision: 1 });
});

test("preferences survive revisioned writes and stale session deletes preserve the manifest", async t => {
  const { project, app } = await disposableProject(t);
  const prefix = `/${project.id}`;
  const preference = { activeClass: JSON.stringify({ version: 1, id: 2, name: "strand" }) };
  assert.deepEqual(await app.json(prefix + "/preferences", "PUT", { value: preference }), { value: preference });
  assert.deepEqual(await app.json(prefix + "/session", "DELETE", { expectedRevision: 0 }), { revision: 1 });
  const manifest = path.join(project.folder, "project.json");
  const before = await readFile(manifest);
  await assert.rejects(app.json(prefix + "/session", "DELETE", { expectedRevision: 0 }),
    { name: "SessionConflictError", status: 409 });
  await assert.rejects(app.json(prefix + "/preferences", "PUT", { value: { activeClass: "{broken" } }),
    { name: "ProjectStorageDataError", status: 400 });
  assert.deepEqual(await readFile(manifest), before);
  assert.deepEqual(await app.json(prefix + "/preferences", "GET"), { value: preference });
});
