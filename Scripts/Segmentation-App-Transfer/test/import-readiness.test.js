import assert from "node:assert/strict";
import test from "node:test";
import { bindFeatureFileEvents } from "../src/controllers/feature-file-events.js";
import { createEmbeddedImageImporter } from "../src/io/embedded-image-import.js";
import { createDocumentWorkflows } from "../src/workflows/document-workflows.js";

test("annotation JSON cannot enter the importer during an ordinary image load", async () => {
  const imageState = { image: { width: 20, height: 20 }, imageLoadStatus: "loading" };
  let applied = 0;
  const importer = createEmbeddedImageImporter({ imageState, loadAnnotationData() { applied++; return true; } });
  const json = { imageWidth: 20, imageHeight: 20, shapes: [] };
  await assert.rejects(importer.load(json), /finish loading/);
  assert.equal(applied, 0);
  imageState.image = { width: 20, height: 20 };
  imageState.imageLoadStatus = "success";
  assert.equal(await importer.load(json), true);
  assert.equal(applied, 1);
});

test("document replacement rejects a pending or changed target before editing", () => {
  const imageState = { image: { width: 20, height: 20 }, imageLoadStatus: "loading" };
  const imported = { annotations: [], imageSize: { width: 20, height: 20 } };
  const commands = [];
  const alerts = [];
  const workflow = createDocumentWorkflows({
    imageState, interactionState: {}, alertFn: text => alerts.push(text),
    executeCommand: (_, payload) => { commands.push(payload); return true; },
    closeLabelEditor: () => assert.fail("Document replacement must stop before editing"),
  });
  assert.equal(workflow.loadAnnotationData(null, { preparedDocument: imported }), false);
  assert.equal(commands.length, 0);
  imageState.imageLoadStatus = "success";
  assert.equal(workflow.loadAnnotationData(null, { preparedDocument: imported }), true);
  imageState.imageLoadStatus = "loading";
  assert.equal(workflow.performLoadAnnotationData(commands[0]), false);
  imageState.image = { width: 20, height: 20 };
  imageState.imageLoadStatus = "success";
  assert.equal(workflow.performLoadAnnotationData(commands[0]), false);
  assert.match(alerts[0], /finish loading/);
  assert.match(alerts[2], /changed/);
});

test("choosing JSON during decode is rejected even if reading it would finish later", () => {
  const jsonInput = { files: [{}], value: "annotations.json" };
  let change;
  const alerts = [];
  bindFeatureFileEvents({
    elements: { jsonInput }, listen(target, type, handler) { if (target === jsonInput) change = handler; },
    FileReaderType: class { constructor() { assert.fail("The file read must not start"); } },
    alertFn: message => alerts.push(message),
    actions: { getAnnotationImportProblem: () => "Wait for the image to finish loading." },
  });
  change({ target: jsonInput });
  assert.equal(jsonInput.value, "");
  assert.match(alerts[0], /finish loading/);
});

test("a delayed JSON file read binds only annotation-only files to the original target", async () => {
  const jsonInput = { files: [{}], value: "annotations.json" };
  const imageState = { image: { width: 20, height: 20 }, imageLoadStatus: "success" };
  const importer = createEmbeddedImageImporter({ imageState });
  const alerts = [];
  const imports = [];
  let change;
  let reader;
  bindFeatureFileEvents({
    elements: { jsonInput }, listen(target, type, handler) { if (target === jsonInput) change = handler; },
    FileReaderType: class { readAsText() { reader = this; } },
    alertFn: message => alerts.push(message),
    actions: {
      getImportGeneration: () => 1,
      getAnnotationImportTarget: () => imageState.image,
      getAnnotationImportProblem: importer.getImportProblem,
      loadAnnotationData: data => imports.push(data),
    },
  });
  for (const data of [{ shapes: [] }, { shapes: [], image_base64: "AA==" }]) {
    change({ target: jsonInput });
    imageState.image = { width: 20, height: 20 };
    reader.result = JSON.stringify(data);
    await reader.onload();
  }
  assert.deepEqual(imports, [{ shapes: [], image_base64: "AA==" }]);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /changed/);
});
