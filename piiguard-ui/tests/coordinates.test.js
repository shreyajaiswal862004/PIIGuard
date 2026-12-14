import { describe, test, expect } from 'vitest';
import {
  clientToImagePoint,
  computeFitTransform,
  normalizeRect,
  pointHitsBrushStroke,
  pointInBox,
  pointsToBoundingBox,
} from '../src/utils/coordinates.js';

describe('PIIGuard Coordinate & Geometry Utilities', () => {
  test('converts client viewport coordinates to exact original image coordinates across zoom/scale', () => {
    // Stage is 2000x1000 original image, displayed at 50% scale (1000x500) offset by (100, 50)
    const stageRect = { left: 100, top: 50, width: 1000, height: 500 };
    const pt = clientToImagePoint(600, 300, stageRect, 2000, 1000);
    expect(pt).toEqual({ x: 1000, y: 500 });
  });

  test('clamps out-of-bounds client clicks to original image dimensions', () => {
    const stageRect = { left: 100, top: 50, width: 500, height: 500 };
    expect(clientToImagePoint(0, 0, stageRect, 1200, 800)).toEqual({ x: 0, y: 0 });
    expect(clientToImagePoint(900, 900, stageRect, 1200, 800)).toEqual({ x: 1200, y: 800 });
  });

  test('normalizes drag rectangle drawn in any direction', () => {
    const rect = normalizeRect({ x: 300, y: 400 }, { x: 120, y: 150 }, 1000, 800);
    expect(rect).toEqual({ x: 120, y: 150, width: 180, height: 250 });
  });

  test('computes bounding box around brush stroke points with stroke radius padding', () => {
    const bbox = pointsToBoundingBox(
      [
        { x: 100, y: 200 },
        { x: 250, y: 260 },
      ],
      20,
      1000,
      1000
    );
    expect(bbox).toEqual({ x: 90, y: 190, width: 170, height: 80 });
  });

  test('hit-tests box and brush stroke accurately for eraser and selection', () => {
    expect(pointInBox({ x: 50, y: 60 }, { x: 40, y: 50, width: 30, height: 30 })).toBe(true);
    expect(pointInBox({ x: 10, y: 10 }, { x: 40, y: 50, width: 30, height: 30 })).toBe(false);

    const stroke = [
      { x: 100, y: 100 },
      { x: 200, y: 100 },
    ];
    expect(pointHitsBrushStroke({ x: 150, y: 108 }, stroke, 24, 6)).toBe(true);
    expect(pointHitsBrushStroke({ x: 150, y: 200 }, stroke, 24, 6)).toBe(false);
  });

  test('computes centered fit transform for varying viewport sizes', () => {
    const fit = computeFitTransform(1000, 600, 2000, 1000, 50);
    // Available: 900 x 500 -> scale = min(900/2000=0.45, 500/1000=0.5) = 0.45
    expect(fit.scale).toBeCloseTo(0.45, 4);
    expect(fit.x).toBeCloseTo(50, 4);
    expect(fit.y).toBeCloseTo((600 - 1000 * 0.45) / 2, 4);
  });
});
