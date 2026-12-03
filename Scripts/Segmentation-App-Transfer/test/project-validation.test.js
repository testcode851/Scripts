import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SETTINGS } from "../src/config/settings.js";
import { createLocalProjectClient } from "../src/session/local-project-client.js";
import { createProjectStore } from "../src/session/project-store.js";
import { createSessionStore } from "../src/session/session-store.js";
import { captureSessionSnapshot } from "../src/session/session-snapshot.js";
import { createAppState } from "../src/state/create-app-state.js";
import { disposableProject, onePixelPngDigest } from "./support/project-service.js";

const digest = "a".repeat(64);
function sample() {
  const width = 1, height = 1, name = "sample.png";
  const state = createAppState(DEFAULT_SETTINGS);
  Object.assign(state.image, { imageName: name, imageSize: { width, height } });
  const snapshot = captureSessionSnapshot({ imageState: state.image, settingsState: state.settings,
    annotationState: state.annotations, interactionState: state.interaction, labelColorAssignments: [] });
  const image = { id: "original", width, height, fileName: name, fileType: "image/png", lastModified: 0 };
  const document = { id: "one", session: { schemaVersion: 1, savedAt: 0, snapshot, image },
    displaySize: { width, height }, imageDigest: digest };
  const project = { version: 1, id: "project", name: "Batch", activeId: "one",
    items: [{ id: "one", name, status: "not-started", annotationCount: 0 }] };
  return { document, project };
}

const invalidMetadata = [
  ["long batch name", ({ project }) => { project.name = "a".repeat(161); }],
  ["large thumbnail", ({ project }) => { project.items[0].thumbnailUrl = "data:image/png;base64," + "A".repeat(100000); }],
  ["fractional display dimensions", ({ document }) => { document.displaySize.width = 1.5; }],
  ["reserved image identity", ({ document }) => { document.session.image.id = "constructor"; }],
  ["missing file metadata", ({ document }) => { delete document.session.image.fileType; }],
];

for (const [description, change] of invalidMetadata) {
  test(`batch rejects ${description} before any upload`, async () => {
    const data = sample();
    data.document.session.image.blob = new Blob(["original"]);
    change(data);
    const calls = [];
    const store = createProjectStore({ client: {
      digest() { calls.push("hash"); return digest; },
      uploadImage() { calls.push("upload"); },
      json() { calls.push("commit"); return { revision: 1 }; },
    } });
    await assert.rejects(store.write(data.project, 0, [data.document]), Error);
    assert.deepEqual(calls, []);
  });
}

test("a temporary original-image retrieval failure keeps its transport status and cause", async () => {
  const { document } = sample();
  const failure = Object.assign(new Error("Unavailable", { cause: new Error("offline") }), { status: 503 });
  const store = createProjectStore({ client: {
    json: () => document, readImage() { throw failure; },
  } });
  await assert.rejects(store.readDocument(document.id), error => error === failure);
});

test("invalid metadata retains its validation cause and avoids downloading the image", async () => {
  const { document } = sample();
  document.imageDigest = "broken";
  const store = createProjectStore({ client: { json: () => document } });
  await assert.rejects(store.readDocument(document.id),
    error => error.name === "ProjectStorageDataError" && error.cause instanceof Error);
});

test("a genuine fingerprint mismatch has a distinct integrity error", async () => {
  const client = createLocalProjectClient({ projectId: "p", fetchFn: async path => {
    if (path === "/api/projects") return Response.json({ token: "token", projects: [{ id: "p" }] });
    if (path.endsWith("/preferences")) return Response.json({ value: {} });
    return new Response("different original");
  } });
  await assert.rejects(client.readImage({ id: "one", width: 1, height: 1 }, digest),
    { name: "ProjectImageIntegrityError" });
});

test("the HTTP service rejects the same invalid metadata and accepts the version-1 boundary", async t => {
  const fixture = await disposableProject(t);
  const resource = `/${fixture.project.id}/batch`;
  await fixture.upload("original");
  for (const [, change] of invalidMetadata) {
    const data = sample();
    data.document.imageDigest = onePixelPngDigest;
    change(data);
    await assert.rejects(fixture.app.json(resource, "PUT", {
      expectedRevision: 0, value: data.project, documents: [data.document],
    }), { status: 400, name: "ProjectStorageDataError" });
  }
  const data = sample();
  data.project.name = "a".repeat(160);
  data.document.imageDigest = onePixelPngDigest;
  assert.deepEqual(await fixture.app.json(resource, "PUT", {
    expectedRevision: 0, value: data.project, documents: [data.document],
  }), { revision: 1 });
});

test("staged import validates the future queue thumbnail before hashing the original", async () => {
  const { document } = sample();
  document.thumbnailUrl = "data:image/png;base64," + "A".repeat(100000);
  document.session.image.blob = new Blob(["original"]);
  let calls = 0;
  const store = createProjectStore({ client: { digest() { calls++; return digest; }, uploadImage() { calls++; } } });
  await assert.rejects(store.stageDocument(document), Error);
  assert.equal(calls, 0);
});

test("session-only saves check metadata before uploading the original, and still accept empty sessions", async () => {
  const { session } = sample().document;
  session.image.blob = new Blob(["original"]);
  session.image.width = 1.5;
  const calls = [];
  const store = createSessionStore({ client: {
    uploadImage() { calls.push("upload"); return digest; },
    json() { calls.push("save"); return { revision: 1 }; },
  } });
  await assert.rejects(store.write(session, 0), Error);
  assert.deepEqual(calls, []);
  session.image = null;
  assert.equal(await store.write(session, 0), 1);
  assert.deepEqual(calls, ["save"]);
});
