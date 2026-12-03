import { sampledPolygonOutline, measurePolygonOutline } from "../geometry/polygon-outline.js";
import { inspectAnnotationPairs } from "./annotation-pairs.js";
import { validEllipseGeometry } from "../geometry/shape-transform.js";

// Flag positive areas below this threshold, measured in original-image pixels squared.
export const SMALL_REGION_AREA_PX2 = 4;

function inspectPolygon(geometry) {
  const { area, selfIntersection } = measurePolygonOutline(sampledPolygonOutline(geometry));
  return { area, codes: selfIntersection ? ["self-intersection"] : [] };
}

function inspectEllipse(geometry) {
  if (!validEllipseGeometry(geometry)) {
    throw new TypeError("Ellipse geometry must contain finite coordinates and nonnegative radii.");
  }
  return { area: geometry.rx * geometry.ry * Math.PI, codes: [] };
}

/**
 * Issues follow document order. typeIndex counts from zero within each shape type.
 * Polygon areas use the same curve samples as mask export.
 */
export function inspectAnnotationQuality(annotations, {
  smallRegionArea = SMALL_REGION_AREA_PX2, includeEllipses = true,
  includeDuplicates = false, includeOverlaps = false, pairOptions = {},
} = {}) {
  if (!Number.isFinite(smallRegionArea) || smallRegionArea < 0) {
    throw new RangeError("The small-region threshold must be a finite nonnegative area.");
  }
  const issues = [];
  const typeCounts = { polygon: 0, ellipse: 0 };
  const knownAreas = includeDuplicates || includeOverlaps ? new Map() : null;
  let checkedCount = 0;
  for (const annotation of Array.isArray(annotations) ? annotations : []) {
    const type = annotation?.type;
    if (type !== "polygon" && type !== "ellipse") continue;
    const typeIndex = typeCounts[type]++;
    if (type === "ellipse" && !includeEllipses) continue;
    checkedCount += 1;
    let area = null;
    let codes;
    try {
      ({ area, codes } = type === "polygon" ? inspectPolygon(annotation.geometry) : inspectEllipse(annotation.geometry));
      if (!Number.isFinite(area)) throw new RangeError("Annotation area exceeds the supported numeric range.");
      if (area === 0) codes.push("zero-area");
      else if (area < smallRegionArea) codes.push("small-region");
    } catch {
      area = null;
      codes = ["invalid-geometry"];
    }
    knownAreas?.set(annotation, area);
    if (codes.length) issues.push({ annotationId: annotation.id, type, typeIndex, label: annotation.label, codes, area });
  }
  if (includeDuplicates || includeOverlaps) {
    const pairs = inspectAnnotationPairs(annotations, { ...pairOptions, includeDuplicates, includeOverlaps, includeEllipses, knownAreas });
    const byId = new Map(issues.map(issue => [issue.annotationId, issue]));
    for (const pairIssue of pairs.issues) {
      const existing = byId.get(pairIssue.annotationId);
      if (existing) Object.assign(existing, pairIssue, { codes: [...existing.codes, ...pairIssue.codes] });
      else byId.set(pairIssue.annotationId, pairIssue);
    }
    const ordered = (Array.isArray(annotations) ? annotations : []).filter(annotation => byId.has(annotation?.id)).map(annotation => byId.get(annotation.id));
    return { checkedCount, issues: ordered, pairSummary: pairs.pairSummary };
  }
  return { checkedCount, issues };
}
