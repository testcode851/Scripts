import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createProjectController } from "../src/session/project-controller.js";
import { createSessionAutosave } from "../src/session/session-autosave.js";

async function checkSavePermission(createController) {
  let allowed = false;
  let scheduled = null;
  let writes = 0;
  const controller = createController({
    canSave: () => allowed,
    setTimeoutFn(callback) {
      scheduled = callback;
      return callback;
    },
    clearTimeoutFn() { scheduled = null; },
  }, async (_value, revision) => {
    writes += 1;
    return revision + 1;
  });

  await controller.initialize();
  controller.notifyChange();
  assert.equal(scheduled, null);
  assert.equal(await controller.flush(), false);
  assert.equal(writes, 0);

  allowed = true;
  controller.notifyChange();
  assert.equal(typeof scheduled, "function");
  allowed = false;
  scheduled();
  await setImmediate();
  assert.equal(writes, 0);
  assert.equal(controller.hasUnsavedChanges, true);

  allowed = true;
  assert.equal(await controller.flush(), true);
  assert.equal(writes, 1);
  assert.equal(controller.hasUnsavedChanges, false);
}

test("session autosave checks permission when scheduling and when writing", () => {
  return checkSavePermission((options, write) => createSessionAutosave({
    ...options,
    store: { read: () => ({ revision: 0, value: null }), write },
    capture: () => ({ image: null, snapshot: {} }),
  }));
});

test("batch autosave checks permission when scheduling and when writing", () => {
  const image = { fileName: "sample.png" };
  const snapshot = { imageName: image.fileName, annotations: [], polygonDraft: { currentPolygon: [] } };
  const entry = { id: "one", session: { image, snapshot } };
  const project = {
    activeId: entry.id,
    items: [{ id: entry.id, name: image.fileName, annotationCount: 0, status: "not-started" }],
  };

  return checkSavePermission((options, write) => createProjectController({
    ...options,
    store: { read: () => ({ revision: 1, value: project }), readDocument: () => entry, write },
    capture: () => entry,
    prepareDocument: value => value,
    commitDocument() {},
  }));
});
