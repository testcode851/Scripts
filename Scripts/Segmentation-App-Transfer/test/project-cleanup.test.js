import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import test from "node:test";
import { createLocalProjectService } from "../scripts/local-project-service.js";
import { DEFAULT_SETTINGS } from "../src/config/settings.js";
import { captureSessionSnapshot } from "../src/session/session-snapshot.js";
import { createAppState } from "../src/state/create-app-state.js";

const original = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const digest = createHash("sha256").update(original).digest("hex");

async function startService() {
  const service = createLocalProjectService();
  let token;
  async function request(resource, method, body, headers = {}) {
    const input = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
      url: "/api/projects" + resource, method, socket: { remoteAddress: "127.0.0.1" },
      headers: { host: "localhost", "x-project-token": token, ...headers },
    });
    const output = new PassThrough();
    output.writeHead = status => { output.statusCode = status; };
    const chunks = [];
    output.on("data", chunk => chunks.push(chunk));
    await service.handle(input, output);
    const bytes = Buffer.concat(chunks);
    assert.ok(output.statusCode >= 200 && output.statusCode < 300, bytes.toString());
    return bytes;
  }
  token = JSON.parse(await request("", "GET")).token;
  return {
    request,
    async post(resource, value) {
      return JSON.parse(await request(resource, "POST", JSON.stringify(value), { "content-type": "application/json" }));
    },
    close: service.close,
  };
}

async function disposableProject(t) {
  const parent = await mkdtemp(path.join(tmpdir(), "annotator-cleanup-"));
  let app = await startService();
  t.after(async () => {
    await app.close();
    assert.equal(path.dirname(parent), path.resolve(tmpdir()));
    await rm(parent, { recursive: true, force: true });
  });
  let project = await app.post("", { name: "sample", location: parent });
  return {
    get project() { return project; },
    get app() { return app; },
    async reopen() {
      await app.close();
      app = await startService();
      project = await app.post("/open", { folder: project.folder });
    },
    async upload(imageId) {
      await app.request(`/${project.id}/images/${imageId}`, "PUT", original, {
        "x-image-digest": digest, "x-image-width": "1", "x-image-height": "1",
      });
    },
  };
}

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
