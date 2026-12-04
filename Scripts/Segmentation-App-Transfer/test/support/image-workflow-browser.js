import { fixtures, fixtureFile } from "./image-fixtures.js";
import { createImageProcessing } from "../../src/image/image-processing.js";
import { createImageCache } from "../../src/image/image-cache.js";
import { createMaskRenderer } from "../../src/render/mask-renderer.js";
import { prepareProjectDocument, prepareProjectFile } from "../../src/io/project-images.js";
import { prepareProjectExport } from "../../src/io/project-export.js";
import { createLocalProjectClient } from "../../src/session/local-project-client.js";
import { createProjectStore } from "../../src/session/project-store.js";
import { applySessionSnapshot } from "../../src/session/session-snapshot.js";
import { createAppState } from "../../src/state/create-app-state.js";
import { renderMeasurementTable } from "../../src/analytics/measurement-table.js";

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitFor(predicate, message) {
  const end = performance.now() + 8000;
  while (!predicate()) {
    if (performance.now() > end) throw new Error(message);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

function choose(inputId, file) {
  const input = document.getElementById(inputId);
  const transfer = new DataTransfer();
  transfer.items.add(file);
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

// Only the local, uncompressed entries produced by the app's ZIP writer are needed here.
function zipEntries(bytes) {
  const entries = new Map();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    check(view.getUint16(at + 8, true) === 0, "Expected a stored ZIP entry");
    const length = view.getUint32(at + 18, true);
    const nameLength = view.getUint16(at + 26, true);
    const start = at + 30 + nameLength + view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + nameLength));
    entries.set(name, bytes.subarray(start, start + length));
    at = start + length;
  }
  return entries;
}

function equalBytes(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

const points = [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 2 }, { x: 0, y: 2 }];

function pixels(image) {
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
}

function checkMeasurementTable() {
  const liveColumns = [...document.querySelectorAll("#analyticsTable thead th")].map(cell => cell.textContent);
  check(liveColumns.includes("image_id") && liveColumns.includes("mean_px"), "Live table headings at startup");
  const table = document.createElement("table");
  table.createTHead();
  table.createTBody();
  const strand = { strand_id: 7, n_measurements: 2, low_transect_count: true, mean_px: 5 };
  renderMeasurementTable(table, "synthetic", [strand], { umPerPixel: 0.5 });
  const headers = [...table.tHead.rows[0].cells].map(cell => cell.textContent);
  const row = table.tBodies[0].rows[0];
  check(row.dataset.strandId === "7" && row.classList.contains("analytics-low-count"), "Measurement row identity and flag");
  check(row.cells[headers.indexOf("image_id")].textContent === "synthetic", "Measurement image ID");
  check(row.cells[headers.indexOf("mean_um")].textContent === "2.5", "Calibrated measurement");
  check(row.cells[headers.indexOf("median_um")].title === "No value", "Missing measurement tooltip");
}

export async function runImageWorkflow(parent) {
  await waitFor(() => document.documentElement.dataset.appReady === "true", "App startup");
  checkMeasurementTable();
  const processing = createImageProcessing({ documentRoot: document });
  const maskRenderer = createMaskRenderer({ documentRoot: document });
  const documents = [];
  for (const fixture of fixtures) {
    const entry = await prepareProjectFile(fixtureFile(fixture), { imageProcessing: processing });
    const snapshot = entry.session.snapshot;
    snapshot.annotations = [{ id: "strand", type: "polygon", label: "reference", color: "#123456", geometry: { points } }];
    snapshot.calibration = { version: 1, source: "manual", umPerPixel: 0.5,
      imageWidth: snapshot.imageSize.width, imageHeight: snapshot.imageSize.height };
    if (fixture.depth === 16) Object.assign(snapshot.display, { blackLevel: 30000, whiteLevel: 30014 });
    documents.push({ ...entry, id: entry.session.image.id });
  }
  const project = await createLocalProjectClient().create("image-workflow", parent);
  const store = createProjectStore({ client: createLocalProjectClient({ projectId: project.id }) });
  const batch = { id: "batch", version: 1, name: "image-workflow", activeId: documents[0].id,
    items: documents.map(doc => ({ id: doc.id, name: doc.session.image.fileName, status: "in-progress", annotationCount: 1 })) };
  await store.write(batch, 0, documents);
  store.close();
  const reader = createProjectStore({ client: createLocalProjectClient({ projectId: project.id }) });
  const reopened = [];
  for (const item of (await reader.read()).value.items) reopened.push(await reader.readDocument(item.id));
  reader.close();
  const { blob, manifest } = await prepareProjectExport({ documents: reopened, project: batch, maskRenderer }).build();
  const files = zipEntries(new Uint8Array(await blob.arrayBuffer()));
  let jsonForUi;
  for (const [index, fixture] of fixtures.entries()) {
    const expected = new Uint8Array(await fixtureFile(fixture).arrayBuffer());
    const saved = reopened[index];
    const restored = await prepareProjectDocument(saved, processing);
    const state = createAppState({});
    const cache = createImageCache({ imageState: state.image, settingsState: state.settings, imageProcessing: processing });
    cache.install(restored);
    applySessionSnapshot(restored.snapshot, { imageState: state.image, annotationState: state.annotations,
      interactionState: state.interaction, settingsState: state.settings, labelColorAssignments: new Map() });
    const paths = manifest.images[index].files;
    check(equalBytes(expected, new Uint8Array(await restored.originalFile.arrayBuffer())), fixture.name + " restored original");
    check(equalBytes(expected, files.get(paths.image)), fixture.name + " batch original");
    check(JSON.stringify(state.annotations.annotations[0].geometry.points) === JSON.stringify(points), fixture.name + " restored outline");
    check(state.image.calibration.umPerPixel === 0.5, fixture.name + " restored calibration");
    const restoredPixels = pixels(cache.getActiveImageSource());
    if (fixture.depth === 16) {
      check(state.settings.blackLevel === 30000 && state.settings.whiteLevel === 30014, fixture.name + " restored display");
      check(restoredPixels[0] === 0 && restoredPixels[4 * 20] === 255, fixture.name + " displayed native window");
    } else {
      const expectedRgb = fixture.mime === "image/png" ? [50, 50, 50] : [24, 48, 96];
      check(equalBytes(restoredPixels.subarray(0, 3), expectedRgb), fixture.name + " decoded color");
    }
    const jsonFile = new File([files.get(paths.annotations)], "outlines.json", { type: "application/json" });
    const imported = await prepareProjectFile(jsonFile, { imageProcessing: processing });
    const snapshot = imported.session.snapshot;
    check(equalBytes(expected, new Uint8Array(await imported.session.image.blob.arrayBuffer())), fixture.name + " embedded original");
    check(JSON.stringify(snapshot.annotations[0].geometry.points) === JSON.stringify(points), fixture.name + " embedded outline");
    check(snapshot.calibration.umPerPixel === 0.5, fixture.name + " embedded calibration");
    const mask = maskRenderer.render({ annotations: snapshot.annotations, imageSize: snapshot.imageSize });
    const bitmap = await createImageBitmap(new Blob([files.get(paths.mask)], { type: "image/png" }));
    const rgba = pixels(bitmap);
    check(equalBytes(rgba, pixels(mask)), fixture.name + " mask after embedded import");
    bitmap.close();
    for (let y = 0; y < mask.height; y++) {
      for (let x = 0; x < mask.width; x++) {
        check(rgba[(y * mask.width + x) * 4] === (x < 3 && y < 2 ? 255 : 0), fixture.name + " mask alignment");
      }
    }
    if (index === 0) jsonForUi = jsonFile;
  }
  choose("imageInput", fixtureFile(fixtures[2]));
  await waitFor(() => document.getElementById("metaImageName").textContent === "gray.png", "Open Image via file input");
  choose("jsonInput", jsonForUi);
  await waitFor(() => document.getElementById("metaImageName").textContent === "faint.tif"
    && document.getElementById("labelListCount").textContent === "1", "Open embedded TIFF and outline via JSON input");
  return project.id;
}

export async function checkReopenedUi(annotationCount = 1) {
  await waitFor(() => document.documentElement.dataset.appReady === "true"
    && document.getElementById("metaImageName").textContent === "faint.tif", "Reopen active TIFF from project");
  check(document.getElementById("blackLevel").value === "30000", "Restored black level control");
  check(document.getElementById("whiteLevel").value === "30014", "Restored white level control");
  check(document.getElementById("labelListCount").textContent === String(annotationCount), "Restored outline count");
  check(document.getElementById("projectImageCount").textContent === String(fixtures.length), "Restored batch size");
}

function showCloseProject() {
  if (document.getElementById("projectDrawer").hidden) document.getElementById("projectDrawerToggle").click();
  const close = document.getElementById("localProjectClose");
  check(close?.getClientRects().length && !close.disabled, "Close project is available in the Images panel");
  return close;
}

async function duplicateOutline(expectedCount) {
  document.querySelector('[data-annotation-id="strand"]').click();
  document.getElementById("duplicateSelectedAnnotation").click();
  await waitFor(() => document.getElementById("labelListCount").textContent === String(expectedCount), "Duplicate outline before closing");
}

export async function editAndCloseProject() {
  await duplicateOutline(2);
  showCloseProject().click();
}

export async function openStandaloneImage() {
  check(document.getElementById("localProjectName").textContent === "No project open", "Closed project");
  check(document.getElementById("labelListCount").textContent === "0", "Empty editor after closing project");
  const fixture = fixtureFile(fixtures[2]);
  choose("imageInput", new File([fixture], "separate.png", { type: fixture.type }));
  await waitFor(() => document.getElementById("metaImageName").textContent === "separate.png", "Open a standalone image");
  check(document.getElementById("projectImageCount").textContent === "0", "Standalone file is outside the batch");
}

export async function checkFailedClose() {
  await duplicateOutline(3);
  const projectUrl = location.href;
  const fetch = window.fetch;
  const error = "Test project write failed";
  window.fetch = (url, options) => {
    if (options?.method === "PUT" && String(url).endsWith("/batch")) {
      return Promise.resolve(Response.json({ error: { message: error } }, { status: 503 }));
    }
    return fetch(url, options);
  };
  try {
    showCloseProject().click();
    await waitFor(() => document.getElementById("autosaveStatus").textContent.includes(error), "Show failed save");
    check(location.href === projectUrl && document.getElementById("localProjectName").textContent === "image-workflow",
      "Failed save keeps project open");
    check(document.getElementById("labelListCount").textContent === "3", "Failed save keeps unsaved annotations in the editor");
  } finally {
    window.fetch = fetch;
  }
}
