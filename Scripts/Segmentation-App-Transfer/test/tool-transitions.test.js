import assert from "node:assert/strict";
import test from "node:test";
import { createToolActions } from "../src/controllers/tool-actions.js";
import { createToolController } from "../src/controllers/tool-controller.js";
import { createAppState } from "../src/state/create-app-state.js";

test("a shortcut ends vertex editing once and only a toolbar re-selection toggles the tool off", () => {
  const interactionState = createAppState({}).interaction;
  Object.assign(interactionState, { isDrawing: true, vertexEditEnabled: true, activeVertex: {} });
  let saves = 0;
  let redraws = 0;
  let toolbarUpdates = 0;
  const options = {
    interactionState, clearVertexSelection() {}, redraw() { redraws++; }, onDocumentChange() { saves++; },
  };
  const controller = createToolController({ ...options, tools: { polygon: "polygon", ellipse: "ellipse" },
    buttons: { ellipse: { classList: { toggle() { toolbarUpdates++; } } } },
    closeCanvasLabelEditor() {}, closeCanvasContextMenu() {}, syncCanvasCursor() {} });
  const shortcuts = createToolActions({ ...options, setTool: controller.setTool, syncToolStrip: controller.syncToolStripUI });
  shortcuts.switchTool("ellipse");
  assert.equal(interactionState.vertexEditEnabled, false);
  assert.equal(interactionState.activeVertex, null);
  assert.deepEqual([saves, redraws, toolbarUpdates], [1, 1, 1]);
  shortcuts.switchTool("ellipse");
  assert.equal(interactionState.tool, "ellipse");
  controller.selectDrawingTool("ellipse");
  assert.equal(interactionState.tool, null);
  assert.deepEqual([saves, redraws, toolbarUpdates], [1, 3, 3]);
});
