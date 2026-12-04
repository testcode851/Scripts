import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createAppServer } from "../scripts/dev-server.js";
import { findNativeEdge } from "../src/geometry/native-edge-snap.js";
import { createImageProcessing } from "../src/image/image-processing.js";
import { decodeNativeSamples } from "../src/image/source-decoder.js";
import { fixtures, fixtureFile } from "./support/image-fixtures.js";

for (const fixture of fixtures.filter(file => file.depth === 16)) {
  test(fixture.name + " retains the faint boundary and ignores an isolated hot pixel when snapping", async () => {
    const bytes = new Uint8Array(await fixtureFile(fixture).arrayBuffer());
    const raster = await decodeNativeSamples(bytes);
    assert.deepEqual([raster.width, raster.height], [40, 32]);
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 40; x++) {
        const expected = x === 17 && y === 15 ? 65535 : 30000 + (x % 3) + (x >= 20 ? 12 : 0);
        assert.equal(raster.samples[y * 40 + x], expected);
      }
    }
    const processing = createImageProcessing({ documentRoot: { createElement() { assert.fail("Unexpected canvas read"); } } });
    const analysis = processing.buildNativeAnalysis(raster);
    const pointer = { x: 16, y: 16 };
    const bounds = { minX: 9, minY: 9, maxX: 24, maxY: 23, anchorX: pointer.x, anchorY: pointer.y };
    const edge = findNativeEdge(pointer, analysis, bounds, 40);
    assert.deepEqual(edge, { x: 19, y: 16 });
    const flat = new Uint16Array(raster.samples.length).fill(30000);
    flat[15 * raster.width + 17] = 65535;
    const isolated = processing.buildNativeAnalysis({ width: raster.width, height: raster.height, samples: flat });
    assert.deepEqual(findNativeEdge(pointer, isolated, bounds, 40), pointer);
  });
}

// Set ANNOTATION_TEST_BROWSER to a Chrome/Edge executable to exercise actual canvas,
// image codecs, controls, disk storage and reload through the app's HTTP entry point.
const executable = process.env.ANNOTATION_TEST_BROWSER;
test("browser image workflow preserves originals, masks and edits across closing and reopening a project", {
  skip: !executable && "Set ANNOTATION_TEST_BROWSER to a Chromium executable",
  timeout: 60000,
}, async t => {
  const temp = await realpath(tmpdir());
  const workspace = await mkdtemp(path.join(temp, "annotator-browser-test-"));
  const profile = path.join(workspace, "profile");
  const server = createAppServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = spawn(executable, [
    "--headless", "--disable-background-networking", "--disable-sync", "--no-first-run",
    "--no-default-browser-check", "--disable-gpu", "--remote-debugging-port=0",
    "--user-data-dir=" + profile, "about:blank",
  ], { windowsHide: true, stdio: "ignore" });
  const closed = once(browser, "close");
  let socket;
  t.after(async () => {
    socket?.close();
    browser.kill();
    await closed;
    await server.closeProjectStorage();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    assert.equal(path.dirname(await realpath(workspace)), temp);
    await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  let port;
  const deadline = Date.now() + 10000;
  while (!port && Date.now() < deadline) {
    try { port = Number((await readFile(path.join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (!port) await delay(50);
  }
  assert.ok(port, "Browser did not open its test connection");
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(pages.find(page => page.type === "page").webSocketDebuggerUrl);
  await once(socket, "open");
  let sequence = 0;
  const pending = new Map();
  const errors = [];
  socket.addEventListener("message", event => {
    const { id, result, error, method, params } = JSON.parse(event.data);
    if (method === "Runtime.exceptionThrown") errors.push(params.exceptionDetails.exception?.description || params.exceptionDetails.text);
    if (pending.has(id)) {
      const callback = pending.get(id);
      pending.delete(id);
      if (error) callback.reject(new Error(error.message));
      else callback.resolve(result);
    }
  });
  function send(method, params = {}) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function waitForApp(url) {
    const navigationDeadline = Date.now() + 10000;
    let ready = false;
    while (!ready && Date.now() < navigationDeadline) {
      try {
        const page = await send("Runtime.evaluate", { expression:
          "location.href === " + JSON.stringify(new URL(url).href) + " && document.documentElement?.dataset.appReady === 'true'" });
        ready = page.result.value === true;
      }
      catch (error) { if (!/context/i.test(error.message)) throw error; }
      if (!ready) await delay(50);
    }
    if (!ready) {
      const state = await evaluate("[location.href, document.querySelector('#projectDrawerStatus')?.textContent, document.querySelector('#autosaveStatus')?.textContent]");
      assert.fail("The app did not finish opening " + url + ": " + JSON.stringify(state));
    }
  }
  async function evaluate(expression) {
    const evaluated = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    assert.equal(evaluated.exceptionDetails, undefined,
      evaluated.exceptionDetails?.exception?.description || evaluated.exceptionDetails?.text);
    return evaluated.result.value;
  }
  async function runPage(url, expression) {
    await send("Page.navigate", { url });
    await waitForApp(url);
    return evaluate(expression);
  }
  await send("Runtime.enable");
  const module = "import('/test/support/image-workflow-browser.js')";
  const projectId = await runPage(origin, `${module}.then(m => m.runImageWorkflow(${JSON.stringify(workspace)}))`);
  const projectUrl = origin + "/?project=" + encodeURIComponent(projectId);
  await runPage(projectUrl, module + ".then(m => m.checkReopenedUi())");
  await evaluate(module + ".then(m => m.editAndCloseProject())");
  await waitForApp(origin);
  await evaluate(module + ".then(m => m.openStandaloneImage())");
  await runPage(projectUrl, module + ".then(m => m.checkReopenedUi(2))");
  await evaluate(module + ".then(m => m.checkFailedClose())");
  assert.deepEqual(errors, []);
});
