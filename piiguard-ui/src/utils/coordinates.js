/**
 * Coordinate conversion and hit-testing utilities between viewport screen space
 * and original-image pixel coordinates.
 */

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export function clientToImagePoint(clientX, clientY, stageRect, imageWidth, imageHeight) {
  if (!stageRect || stageRect.width <= 0 || stageRect.height <= 0 || imageWidth <= 0 || imageHeight <= 0) {
    return { x: 0, y: 0 };
  }
  const relX = (clientX - stageRect.left) / stageRect.width;
  const relY = (clientY - stageRect.top) / stageRect.height;
  return {
    x: clamp(relX * imageWidth, 0, imageWidth),
    y: clamp(relY * imageHeight, 0, imageHeight),
  };
}

export function normalizeRect(start, end, imageWidth, imageHeight) {
  const x1 = clamp(Math.min(start.x, end.x), 0, imageWidth);
  const y1 = clamp(Math.min(start.y, end.y), 0, imageHeight);
  const x2 = clamp(Math.max(start.x, end.x), 0, imageWidth);
  const y2 = clamp(Math.max(start.y, end.y), 0, imageHeight);
  return {
    x: x1,
    y: y1,
    width: Math.max(0, x2 - x1),
    height: Math.max(0, y2 - y1),
  };
}

export function pointsToBoundingBox(points, strokeWidth, imageWidth, imageHeight) {
  if (!points || points.length === 0) {
    return { x: 0, y: 0, width: 1, height: 1 };
  }
  const pad = Math.max(2, (strokeWidth || 24) / 2);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const x1 = clamp(minX - pad, 0, Math.max(0, imageWidth - 1));
  const y1 = clamp(minY - pad, 0, Math.max(0, imageHeight - 1));
  const x2 = clamp(maxX + pad, x1 + 1, imageWidth);
  const y2 = clamp(maxY + pad, y1 + 1, imageHeight);
  return {
    x: x1,
    y: y1,
    width: Math.max(1, x2 - x1),
    height: Math.max(1, y2 - y1),
  };
}

export function pointInBox(point, bbox, tolerance = 0) {
  return (
    point.x >= bbox.x - tolerance &&
    point.x <= bbox.x + bbox.width + tolerance &&
    point.y >= bbox.y - tolerance &&
    point.y <= bbox.y + bbox.height + tolerance
  );
}

export function distancePointToSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq, 0, 1);
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  return Math.hypot(p.x - projX, p.y - projY);
}

export function pointHitsBrushStroke(point, points, strokeWidth = 24, eraserRadius = 10) {
  if (!points || points.length === 0) return false;
  const hitRadius = strokeWidth / 2 + eraserRadius;
  if (points.length === 1) {
    return Math.hypot(point.x - points[0].x, point.y - points[0].y) <= hitRadius;
  }
  for (let i = 0; i < points.length - 1; i++) {
    if (distancePointToSegment(point, points[i], points[i + 1]) <= hitRadius) {
      return true;
    }
  }
  return false;
}

export function computeFitTransform(viewportW, viewportH, imageW, imageH, padding = 32) {
  if (viewportW <= 0 || viewportH <= 0 || imageW <= 0 || imageH <= 0) {
    return { scale: 1, x: 0, y: 0 };
  }
  const availW = Math.max(100, viewportW - padding * 2);
  const availH = Math.max(100, viewportH - padding * 2);
  const scale = Math.min(availW / imageW, availH / imageH, 2.0);
  const x = (viewportW - imageW * scale) / 2;
  const y = (viewportH - imageH * scale) / 2;
  return { scale, x, y };
}
