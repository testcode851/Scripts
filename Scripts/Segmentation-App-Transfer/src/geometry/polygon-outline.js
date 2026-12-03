import { clamp } from "./math.js";
import { clonePolygonPoint, flattenPolygon } from "./polygon.js";
import { getSamplingPoints } from "./curve-sampling.js";
import { polygonUnionArea } from "./polygon-union-area.js";

export const POLYGON_FILL_RULE = "nonzero";

export function fitPolygonForExport(points, imageSize) {
  const maxX = Math.max(0, imageSize.width - 1);
  const maxY = Math.max(0, imageSize.height - 1);
  return points.map((point) => {
    const clone = clonePolygonPoint(point);
    clone.x = clamp(clone.x, 0, maxX);
    clone.y = clamp(clone.y, 0, maxY);
    if (clone.curveFrom) {
      clone.curveFrom.x = clamp(clone.curveFrom.x, 0, maxX);
      clone.curveFrom.y = clamp(clone.curveFrom.y, 0, maxY);
    }
    return clone;
  });
}

const finitePoint = point => point && Number.isFinite(point.x) && Number.isFinite(point.y);
const validVertex = point => finitePoint(point) && (!point.curveFrom || finitePoint(point.curveFrom));
const samePoint = (first, second) => first.x === second.x && first.y === second.y;
const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

/** Return the mask's original-image contour. Exports clip nodes and controls before sampling. */
export function sampledPolygonOutline(geometry, imageSize) {
  if (!Array.isArray(geometry?.points) || !geometry.points.every(validVertex)) {
    throw new TypeError("Polygon vertices must be finite coordinates.");
  }
  const sampling = getSamplingPoints(geometry);
  if (!sampling.every(validVertex)) throw new TypeError("Polygon sampling must contain finite coordinates.");
  return flattenPolygon(imageSize ? fitPolygonForExport(sampling, imageSize) : sampling);
}

export function tracePolygonOutline(context, outline) {
  context.beginPath();
  if (!outline.length) return;
  context.moveTo(outline[0].x, outline[0].y);
  for (let index = 1; index < outline.length; index++) {
    context.lineTo(outline[index].x, outline[index].y);
  }
  context.closePath();
}

function normalizedOutline(points) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  const width = maxX - minX;
  const height = maxY - minY;
  if (!Number.isFinite(width) || !Number.isFinite(height)) {
    throw new RangeError("Polygon bounds exceed the supported numeric range.");
  }
  return {
    points: points.map(point => ({ x: (point.x - minX) / (width || 1), y: (point.y - minY) / (height || 1) })),
    width,
    height,
  };
}

function edgesIntersect(first, second, edgeCount) {
  if (first.maxY < second.minY || second.maxY < first.minY) return false;
  const a = cross(first.start, first.end, second.start);
  const b = cross(first.start, first.end, second.end);
  const c = cross(second.start, second.end, first.start);
  const d = cross(second.start, second.end, first.end);
  const adjacent = Math.abs(first.index - second.index) === 1
    || Math.abs(first.index - second.index) === edgeCount - 1;
  if (adjacent) {
    // Adjacent edges always share an endpoint. Count a collinear overlap of positive length.
    if (a !== 0 || b !== 0) return false;
    return Math.min(first.maxX, second.maxX) > Math.max(first.minX, second.minX)
      || Math.min(first.maxY, second.maxY) > Math.max(first.minY, second.minY);
  }
  return (a === 0 || b === 0 || Math.sign(a) !== Math.sign(b))
    && (c === 0 || d === 0 || Math.sign(c) !== Math.sign(d));
}

function hasSelfIntersection(points) {
  const edges = points.map((start, index) => {
    const end = points[(index + 1) % points.length];
    return { start, end, index, minX: Math.min(start.x, end.x), maxX: Math.max(start.x, end.x),
      minY: Math.min(start.y, end.y), maxY: Math.max(start.y, end.y) };
  }).sort((first, second) => first.minX - second.minX);
  // Stop each scan beyond its x extent; separated edges need no orientation checks.
  for (let first = 0; first < edges.length; first += 1) {
    for (let second = first + 1; second < edges.length && edges[second].minX <= edges[first].maxX; second += 1) {
      if (edgesIntersect(edges[first], edges[second], edges.length)) return true;
    }
  }
  return false;
}

function simpleArea({ points, width, height }) {
  if (width === 0 || height === 0) return 0;
  let sum = 0;
  let compensation = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    const contribution = current.x * next.y - next.x * current.y - compensation;
    const updated = sum + contribution;
    compensation = (updated - sum) - contribution;
    sum = updated;
  }
  return (Math.abs(sum) / 2 * width) * height;
}

/** Geometric area of one contour with the same nonzero fill rule used for masks. */
export function measurePolygonOutline(outline) {
  const points = [];
  for (const point of outline) {
    if (!finitePoint(point)) throw new TypeError("Polygon outline must be finite.");
    if (!points.length || !samePoint(point, points.at(-1))) points.push(point);
  }
  if (points.length > 1 && samePoint(points[0], points.at(-1))) points.pop();
  if (points.length < 3) return { area: 0, selfIntersection: false };
  const normalized = normalizedOutline(points);
  const selfIntersection = hasSelfIntersection(normalized.points);
  const area = selfIntersection
    ? polygonUnionArea([points.flatMap(point => [point.x, point.y])])
    : simpleArea(normalized);
  return { area, selfIntersection };
}
