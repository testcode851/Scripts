import { createInteractionReset } from "../state/interaction-reset.js";

export function createToolActions(options) {
  const {
    interactionState,
    polygonTool,
    clearVertexSelection,
    setTool,
    syncToolStrip,
    redraw,
    onDocumentChange = () => {},
  } = options;
  const interactionReset = createInteractionReset(interactionState);

  function toggleVertexEditMode() {
    const endsGeometryEdit = interactionState.isDrawing
      && Boolean(interactionState.activeVertex || interactionState.activeAnnotationDrag);
    interactionState.vertexEditEnabled = !interactionState.vertexEditEnabled;
    interactionReset.clearGeometryInteraction();
    interactionReset.stopDrawing();
    if (!interactionState.vertexEditEnabled) clearVertexSelection();
    syncToolStrip();
    redraw();
    if (endsGeometryEdit) onDocumentChange();
  }

  function toggleCurveSegmentMode() {
    if (
      interactionState.vertexEditEnabled ||
      interactionState.tool !== polygonTool ||
      interactionState.currentPolygon.length === 0
    ) {
      return false;
    }
    interactionState.curveSegmentMode = !interactionState.curveSegmentMode;
    if (!interactionState.curveSegmentMode) {
      interactionState.currentCurveControl = null;
    }
    syncToolStrip();
    redraw();
    return true;
  }

  return {
    switchTool: setTool,
    toggleCurveSegmentMode,
    toggleVertexEditMode,
  };
}
