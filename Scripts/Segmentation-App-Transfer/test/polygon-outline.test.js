import assert from "node:assert/strict";
import test from "node:test";
import { exportCocoDocument } from "../src/io/annotation-export.js";
import { inspectAnnotationQuality } from "../src/quality/annotation-quality.js";
import { createAnnotationSelection } from "../src/workflows/annotation-selection.js";

const imageSize = { width: 50, height: 50 };
const square = [[5, 5], [15, 5], [15, 15], [5, 15]];

function polygon(vertices, id = "outline") {
  return { id, type: "polygon", label: "strand", color: "#112233",
    geometry: { points: vertices.map(([x, y]) => ({ x, y })) } };
}

function coco(annotations) {
  return exportCocoDocument({ annotations, imageSize, imageName: "sample.tif" }).annotations;
}

for (const [name, vertices, expectedArea] of [
  ["simple", square, 100],
  ["crossed", [[5, 5], [15, 15], [5, 15], [15, 5]], 50],
  ["retraced twice", [...square, ...square], 100],
  ["retraced in reverse", [...square, square[0], ...square.slice(1).reverse()], 0],
]) {
  test(`COCO and quality use the filled area of a ${name} polygon`, () => {
    const shape = polygon(vertices);
    const [record] = coco([shape]);
    const review = inspectAnnotationQuality([shape], { smallRegionArea: 101 });
    assert.equal(review.issues[0].area, expectedArea);
    assert.equal(record.area, expectedArea);
    assert.deepEqual(record.segmentation, [vertices.flat()]);
  });
}

test("multipart COCO area counts the overlap only once and retains clipped coordinates", () => {
  const first = polygon([[-2, 0], [10, 0], [10, 10], [0, 10]], "first");
  const second = polygon([[5, 0], [15, 0], [15, 10], [5, 10]], "second");
  const identity = { instanceKey: "same-instance", categoryId: 1, categoryName: "strand" };
  first.coco = identity;
  second.coco = identity;
  const [record] = coco([first, second]);
  assert.equal(record.area, 150);
  assert.deepEqual(record.segmentation, [[0, 0, 10, 0, 10, 10, 0, 10], [5, 0, 15, 0, 15, 10, 5, 10]]);
});

test("a zoomed retraced outline is hit-tested in original coordinates with the mask fill rule", () => {
  const points = [];
  const context = {
    beginPath() { points.length = 0; }, closePath() {},
    moveTo(x, y) { points.push([x, y]); }, lineTo(x, y) { points.push([x, y]); },
    isPointInPath(x, y, rule) {
      assert.deepEqual([x, y, rule], [10, 10, "nonzero"]);
      assert.deepEqual(points, [...square, ...square]);
      return true;
    },
  };
  const selection = createAnnotationSelection({
    documentRoot: { createElement: () => ({ getContext: () => context }) },
    annotationState: { annotations: [polygon([...square, ...square])] }, interactionState: {},
    coordinates: {
      scalePoint: ({ x, y }) => ({ x: x * 2 + 5, y: y * 2 + 3 }),
      unscalePoint: ({ x, y }) => ({ x: (x - 5) / 2, y: (y - 3) / 2 }),
    },
  });
  assert.equal(selection.findAnnotationAtPoint({ x: 25, y: 23 })?.id, "outline");
});
