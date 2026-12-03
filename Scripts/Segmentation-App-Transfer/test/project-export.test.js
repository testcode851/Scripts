import assert from "node:assert/strict";
import test from "node:test";
import { prepareProjectExport } from "../src/io/project-export.js";
import { captureSessionSnapshot } from "../src/session/session-snapshot.js";
import { createAppState } from "../src/state/create-app-state.js";
import { onePixelPng } from "./support/project-service.js";

test("batch ZIP uses the same prepared documents and warnings the user reviewed", async () => {
  const state = createAppState({});
  const size = { width: 1, height: 1 };
  Object.assign(state.image, { imageName: "sample.png", imageSize: size });
  state.annotations.annotations = [{ id: "outline", type: "ellipse", label: "strand",
    color: "#112233", geometry: { cx: 0, cy: 0, rx: 0, ry: 0, rotation: 0 } }];
  const snapshot = captureSessionSnapshot({ imageState: state.image, annotationState: state.annotations,
    interactionState: state.interaction, labelColorAssignments: [] });
  const image = { ...size, fileName: "sample.png", blob: new Blob([onePixelPng], { type: "image/png" }) };
  const document = { id: "one", session: { schemaVersion: 1, image, snapshot } };
  let catalogReads = 0;
  const batch = prepareProjectExport({ documents: [document], includeMasks: false,
    getClassCatalog() { catalogReads++; return null; } });
  assert.equal(batch.inspection.warningCount, 1);
  snapshot.annotations.length = 0;
  image.fileName = "changed.png";
  const { manifest, inspection } = await batch.build();
  assert.equal(catalogReads, 1);
  assert.equal(inspection, batch.inspection);
  assert.equal(manifest.images[0].annotationCount, 1);
  assert.equal(manifest.images[0].qualityWarningCount, 1);
  assert.equal(manifest.images[0].imageName, "sample.png");
});
