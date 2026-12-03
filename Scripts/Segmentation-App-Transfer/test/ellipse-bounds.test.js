import assert from "node:assert/strict";
import test from "node:test";
import { fitEllipseInsideBounds, resizeEllipseRadius } from "../src/geometry/shape-transform.js";
import { exportLlnlDocument } from "../src/io/annotation-export.js";
import { parseAnnotationDocument } from "../src/io/annotation-document.js";
import { inspectAnnotationQuality } from "../src/quality/annotation-quality.js";

test("a collapsed ellipse and its neighboring polygon survive an LLNL JSON round trip", () => {
  const points = [{ x: 1, y: 1 }, { x: 5, y: 1 }, { x: 1, y: 5 }];
  const geometry = { cx: 8, cy: 8, rx: 0, ry: 3, rotation: 0 };
  const doc = exportLlnlDocument({
    imageName: "strands.tif", imageSize: { width: 20, height: 20 },
    annotations: [
      { type: "ellipse", label: "collapsed", geometry },
      { type: "polygon", label: "strand", geometry: { points } },
    ],
  });
  const imported = parseAnnotationDocument(JSON.parse(JSON.stringify(doc)));
  assert.equal(imported.annotations.length, 2);
  const ellipse = imported.annotations.find(shape => shape.type === "ellipse");
  assert.deepEqual(ellipse.geometry, geometry);
  const polygon = imported.annotations.find(shape => shape.type === "polygon");
  assert.deepEqual(polygon.geometry.points.map(({ x, y }) => ({ x, y })), points);
  assert.deepEqual(inspectAnnotationQuality(imported.annotations).issues[0].codes, ["zero-area"]);
  doc.shapes.find(shape => shape.shape_type === "ellipse").ellipse.rx = -1;
  assert.throws(() => parseAnnotationDocument(doc), /radii/);
});

test("a quarter-turned ellipse clears the top edge without shrinking", () => {
  const ellipse = { cx: 50, cy: 10, rx: 30, ry: 5, rotation: Math.PI / 2 };
  const bounds = { minX: 0, minY: 0, maxX: 99, maxY: 99, width: 99, height: 99 };

  assert.equal(fitEllipseInsideBounds(ellipse, bounds), true);
  assert.deepEqual(ellipse, { cx: 50, cy: 30, rx: 30, ry: 5, rotation: Math.PI / 2 });
  assert.equal(fitEllipseInsideBounds(ellipse, bounds), false);
});

test("an oversized diagonal ellipse shrinks uniformly to fit the shorter image axis", () => {
  const ellipse = { cx: 5, cy: 3, rx: 100, ry: 20, rotation: Math.PI / 4 };
  const bounds = { minX: 0, minY: 0, maxX: 119, maxY: 59, width: 119, height: 59 };

  fitEllipseInsideBounds(ellipse, bounds);

  const halfHeight = Math.hypot(ellipse.rx, ellipse.ry) / Math.SQRT2;
  assert.ok(Math.abs(halfHeight - 29.5) < 1e-10);
  assert.ok(Math.abs(ellipse.cx - 29.5) < 1e-10);
  assert.ok(Math.abs(ellipse.cy - 29.5) < 1e-10);
  assert.ok(Math.abs(ellipse.rx / ellipse.ry - 5) < 1e-12);
  assert.equal(ellipse.rotation, Math.PI / 4);
});

test("a resize stops at the rotated boundary with the center and other radius fixed", () => {
  const ellipse = { cx: 5, cy: 50, rx: 3, ry: 4, rotation: Math.PI / 4 };
  const bounds = { minX: 0, minY: 0, maxX: 99, maxY: 99, width: 99, height: 99 };

  resizeEllipseRadius(ellipse, "rx", 20, bounds);

  const halfWidth = Math.hypot(ellipse.rx, ellipse.ry) / Math.SQRT2;
  assert.ok(Math.abs(halfWidth - 5) < 1e-12);
  assert.equal(ellipse.cx, 5);
  assert.equal(ellipse.cy, 50);
  assert.equal(ellipse.ry, 4);
});

test("LLNL export keeps an oblique ellipse inside the image after serialization", () => {
  const geometry = { cx: 1, cy: 98, rx: 9, ry: 1, rotation: Math.PI / 4 };
  const doc = exportLlnlDocument({
    annotations: [{ type: "ellipse", label: "strand", geometry }],
    imageSize: { width: 100, height: 100 },
  });
  const { ellipse, points } = JSON.parse(JSON.stringify(doc)).shapes[0];
  const extent = Math.hypot(ellipse.rx, ellipse.ry) / Math.SQRT2;

  assert.equal(ellipse.rotation, geometry.rotation);
  assert.ok(ellipse.cx - extent >= -1e-12);
  assert.ok(ellipse.cy + extent <= 99 + 1e-12);
  assert.deepEqual(points, [[ellipse.cx, ellipse.cy], [ellipse.rx, ellipse.ry]]);
  assert.equal(geometry.cx, 1);
  assert.equal(geometry.cy, 98);
});
