import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { createLocalProjectService } from "../../scripts/local-project-service.js";

export const onePixelPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
export const onePixelPngDigest = createHash("sha256").update(onePixelPng).digest("hex");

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
    if (output.statusCode >= 400) {
      const { error } = JSON.parse(bytes);
      throw Object.assign(new Error(error.message), { name: error.name, status: output.statusCode });
    }
    assert.ok(output.statusCode >= 200 && output.statusCode < 300, bytes.toString());
    return bytes;
  }
  token = JSON.parse(await request("", "GET")).token;
  async function json(resource, method, value) {
    return JSON.parse(await request(resource, method, JSON.stringify(value), { "content-type": "application/json" }));
  }
  return {
    request, json,
    post: (resource, value) => json(resource, "POST", value),
    close: service.close,
  };
}

export async function disposableProject(t) {
  const parent = await mkdtemp(path.join(tmpdir(), "annotator-project-"));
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
      await app.request(`/${project.id}/images/${imageId}`, "PUT", onePixelPng, {
        "x-image-digest": onePixelPngDigest, "x-image-width": "1", "x-image-height": "1",
      });
    },
  };
}
