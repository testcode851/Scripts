import assert from "node:assert/strict";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { DEFAULT_SETTINGS } from "../src/config/settings.js";
import { captureSessionSnapshot } from "../src/session/session-snapshot.js";
import { createAppState } from "../src/state/create-app-state.js";
import { disposableProject, onePixelPng as original, onePixelPngDigest as digest } from "./support/project-service.js";

test("opening a project removes an abandoned upload and preserves user files", async (t) => {
  const fixture = await disposableProject(t);
  const { project } = fixture;
  const images = path.join(project.folder, "images");
  const reference = path.join(images, "reference.png");
  const unrelatedTemp = path.join(images, "upload-abc.tmp");
  await writeFile(reference, original);
  await writeFile(unrelatedTemp, "user-owned");
  await fixture.upload("abandoned");
  assert.ok((await readdir(images)).length > 2);
  await fixture.reopen();
  assert.deepEqual(await readFile(reference), original);
  assert.equal(await readFile(unrelatedTemp, "utf8"), "user-owned");
  assert.deepEqual((await readdir(images)).sort(), ["reference.png", "upload-abc.tmp"]);
});

test("a saved original reopens byte for byte, including legacy flat PNG files", async t => {
  const fixture = await disposableProject(t);
  await fixture.upload("one");
  const state = createAppState(DEFAULT_SETTINGS);
  state.image.imageName = "original.png";
  state.image.imageSize = { width: 1, height: 1 };
  const snapshot = captureSessionSnapshot({ imageState: state.image, annotationState: state.annotations,
    interactionState: state.interaction, settingsState: state.settings, labelColorAssignments: [] });
  const image = { id: "one", fileName: "original.png", fileType: "image/png",
    width: 1, height: 1, lastModified: 0, digest };
  await fixture.app.request(`/${fixture.project.id}/session`, "PUT", JSON.stringify({
    expectedRevision: 0, value: { schemaVersion: 1, savedAt: 0, snapshot, image },
  }), { "content-type": "application/json" });
  await fixture.reopen();
  assert.deepEqual(await fixture.app.request(`/${fixture.project.id}/images/one`, "GET"), original);

  // Recreate the legacy on-disk convention: no format or storage-key fields.
  const manifestPath = path.join(fixture.project.folder, "project.json");
  const manifest = JSON.parse(await readFile(manifestPath));
  delete manifest.images.one.format;
  delete manifest.images.one.storageKey;
  const images = path.join(fixture.project.folder, "images");
  await writeFile(path.join(images, "one.png"), original);
  await writeFile(manifestPath, JSON.stringify(manifest));
  await fixture.reopen();
  assert.deepEqual(await fixture.app.request(`/${fixture.project.id}/images/one`, "GET"), original);
  assert.deepEqual(await readdir(images), ["one.png"]);
});
