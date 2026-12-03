import { clamp } from "./math.js";

/** Dragging a radius handle to the center produces a valid, zero-area ellipse. */
export function validEllipseGeometry(geometry) {
  if (!geometry) return false;
  const { cx, cy, rx, ry, rotation = 0 } = geometry;
  return [cx, cy, rx, ry, rotation].every(Number.isFinite) && rx >= 0 && ry >= 0;
}

function forEachPolygonNode(points, callback) {
  points.forEach((point) => {
    callback(point);
    if (point.curveFrom) {
      callback(point.curveFrom);
    }
  });
}

/** Bounds include every editable point, including quadratic control handles. */
export function getPolygonNodeBounds(points) {
  if (!Array.isArray(points) || points.length === 0) {
    return null;
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  forEachPolygonNode(points, (point) => {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      return;
    }
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  });
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
    return null;
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
  };
}

export function translatePolygonNodes(points, dx, dy) {
  forEachPolygonNode(points, (point) => {
    point.x += dx;
    point.y += dy;
  });
}

export function scalePolygonNodes(points, center, scaleValue) {
  forEachPolygonNode(points, (point) => {
    point.x = center.x + (point.x - center.x) * scaleValue;
    point.y = center.y + (point.y - center.y) * scaleValue;
  });
}

function clampNodeToBounds(point, bounds) {
  return {
    x: clamp(point.x, bounds.minX, bounds.maxX),
    y: clamp(point.y, bounds.minY, bounds.maxY),
  };
}

export function clampPolygonNodesToBounds(points, bounds) {
  if (!Array.isArray(points) || !bounds) {
    return false;
  }
  let changed = false;
  forEachPolygonNode(points, (point) => {
    const clamped = clampNodeToBounds(point, bounds);
    if (clamped.x !== point.x || clamped.y !== point.y) {
      point.x = clamped.x;
      point.y = clamped.y;
      changed = true;
    }
  });
  return changed;
}

/** Translate to fit, shrinking uniformly only when the nodes span more than the image. */
export function fitPolygonInsideBounds(points, bounds) {
  const polygonBounds = getPolygonNodeBounds(points);
  if (!bounds || !polygonBounds) {
    return false;
  }

  let changed = false;
  if (polygonBounds.width > bounds.width || polygonBounds.height > bounds.height) {
    const scaleX = polygonBounds.width > 0 ? bounds.width / polygonBounds.width : 1;
    const scaleY = polygonBounds.height > 0 ? bounds.height / polygonBounds.height : 1;
    const scaleValue = Math.min(1, scaleX, scaleY);
    if (scaleValue < 1) {
      scalePolygonNodes(points, { x: polygonBounds.cx, y: polygonBounds.cy }, scaleValue);
      changed = true;
    }
  }

  const fittedBounds = getPolygonNodeBounds(points);
  if (!fittedBounds) {
    return changed;
  }
  let dx = 0;
  let dy = 0;
  if (fittedBounds.minX < bounds.minX) {
    dx = bounds.minX - fittedBounds.minX;
  } else if (fittedBounds.maxX > bounds.maxX) {
    dx = bounds.maxX - fittedBounds.maxX;
  }
  if (fittedBounds.minY < bounds.minY) {
    dy = bounds.minY - fittedBounds.minY;
  } else if (fittedBounds.maxY > bounds.maxY) {
    dy = bounds.maxY - fittedBounds.maxY;
  }
  if (dx !== 0 || dy !== 0) {
    translatePolygonNodes(points, dx, dy);
    changed = true;
  }

  return clampPolygonNodesToBounds(points, bounds) || changed;
}

function projectedRadius({ rx, ry }, xFactor, yFactor) {
  return Math.min(Math.max(rx, ry), Math.hypot(rx * xFactor, ry * yFactor));
}

export function fitEllipseInsideBounds(ellipse, bounds) {
  if (!bounds || !ellipse) return false;
  const cos = Math.cos(ellipse.rotation ?? 0);
  const sin = Math.sin(ellipse.rotation ?? 0);
  const maxHalfWidth = (bounds.maxX - bounds.minX) / 2;
  const maxHalfHeight = (bounds.maxY - bounds.minY) / 2;
  let halfWidth = projectedRadius(ellipse, cos, sin);
  let halfHeight = projectedRadius(ellipse, sin, cos);
  let changed = halfWidth > maxHalfWidth || halfHeight > maxHalfHeight;
  if (changed) {
    const scale = Math.min(
      halfWidth > 0 ? maxHalfWidth / halfWidth : 1,
      halfHeight > 0 ? maxHalfHeight / halfHeight : 1,
    );
    ellipse.rx *= scale;
    ellipse.ry *= scale;
    halfWidth = projectedRadius(ellipse, cos, sin);
    halfHeight = projectedRadius(ellipse, sin, cos);
    // A tangent ellipse can round a few ulps outside the box after scaling.
    if (halfWidth > maxHalfWidth || halfHeight > maxHalfHeight) {
      const inset = 1 - 4 * Number.EPSILON;
      ellipse.rx *= inset;
      ellipse.ry *= inset;
      halfWidth = projectedRadius(ellipse, cos, sin);
      halfHeight = projectedRadius(ellipse, sin, cos);
    }
  }
  const cx = clamp(ellipse.cx, bounds.minX + halfWidth, bounds.maxX - halfWidth);
  const cy = clamp(ellipse.cy, bounds.minY + halfHeight, bounds.maxY - halfHeight);
  if (cx !== ellipse.cx || cy !== ellipse.cy) {
    ellipse.cx = cx;
    ellipse.cy = cy;
    changed = true;
  }
  return changed;
}

// For each image axis, the two squared radius projections must fit within the
// squared distance to the nearer edge. Solve for the radius being dragged.
function limitRadiusAtEdge(radius, room, projection, fixedProjection) {
  if (projection === 0 || Math.hypot(radius * projection, fixedProjection) <= room) return radius;
  return Math.sqrt(Math.max(0, (room - fixedProjection) * (room + fixedProjection))) / projection;
}

export function resizeEllipseRadius(ellipse, axis, requestedRadius, bounds) {
  fitEllipseInsideBounds(ellipse, bounds);
  const cos = Math.abs(Math.cos(ellipse.rotation ?? 0));
  const sin = Math.abs(Math.sin(ellipse.rotation ?? 0));
  const xProjection = axis === "rx" ? cos : sin;
  const yProjection = axis === "rx" ? sin : cos;
  const fixedRadius = axis === "rx" ? ellipse.ry : ellipse.rx;
  const roomX = Math.min(ellipse.cx - bounds.minX, bounds.maxX - ellipse.cx);
  const roomY = Math.min(ellipse.cy - bounds.minY, bounds.maxY - ellipse.cy);
  ellipse[axis] = Math.min(
    limitRadiusAtEdge(requestedRadius, roomX, xProjection, fixedRadius * yProjection),
    limitRadiusAtEdge(requestedRadius, roomY, yProjection, fixedRadius * xProjection),
  );
}
