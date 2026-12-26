import type { SketchPoint } from "@lupinum/shape/model";
import type { Bounds } from "@lupinum/shape/geometry";

/** Screen-space point in CSS pixels, origin at the canvas top-left. */
export type ScreenPoint = { readonly x: number; readonly y: number };

/**
 * World is model space, which uses SVG coordinates (y points down), like the
 * engine, SVG import/export and the agent. `scale` is CSS pixels per model
 * unit and `center` is the model point shown at the middle of the canvas.
 */
export type Camera = {
  readonly center: SketchPoint;
  readonly scale: number;
  readonly width: number;
  readonly height: number;
};

export const minScale = 0.02;
export const maxScale = 400;

export function worldToScreen(camera: Camera, point: SketchPoint): ScreenPoint {
  return {
    x: (point.x - camera.center.x) * camera.scale + camera.width / 2,
    y: (point.y - camera.center.y) * camera.scale + camera.height / 2,
  };
}

export function screenToWorld(camera: Camera, point: ScreenPoint): SketchPoint {
  return {
    x: (point.x - camera.width / 2) / camera.scale + camera.center.x,
    y: (point.y - camera.height / 2) / camera.scale + camera.center.y,
  };
}

/** Zooms so the model point under `anchor` stays under the pointer. */
export function zoomAt(camera: Camera, anchor: ScreenPoint, factor: number): Camera {
  const scale = clamp(camera.scale * factor, minScale, maxScale);
  const before = screenToWorld(camera, anchor);
  const next = { ...camera, scale };
  const after = screenToWorld(next, anchor);
  return {
    ...next,
    center: { x: camera.center.x + before.x - after.x, y: camera.center.y + before.y - after.y },
  };
}

export function panBy(camera: Camera, dx: number, dy: number): Camera {
  return {
    ...camera,
    center: { x: camera.center.x - dx / camera.scale, y: camera.center.y - dy / camera.scale },
  };
}

export function fitBounds(camera: Camera, bounds: Bounds | null, margin = 72): Camera {
  if (!bounds) return { ...camera, center: { x: 0, y: 0 }, scale: 2 };
  const width = Math.max(bounds.maxX - bounds.minX, 1);
  const height = Math.max(bounds.maxY - bounds.minY, 1);
  const scale = clamp(
    Math.min((camera.width - margin * 2) / width, (camera.height - margin * 2) / height),
    minScale,
    maxScale,
  );
  return {
    ...camera,
    center: { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 },
    scale,
  };
}

/** Model-space rectangle currently visible, used to draw infinite helpers. */
export function visibleBounds(camera: Camera): Bounds {
  const topLeft = screenToWorld(camera, { x: 0, y: 0 });
  const bottomRight = screenToWorld(camera, { x: camera.width, y: camera.height });
  return {
    maxX: bottomRight.x,
    maxY: bottomRight.y,
    minX: topLeft.x,
    minY: topLeft.y,
  };
}

/** A round grid step (1, 2, 5 × 10ⁿ) that stays at least `minPixels` apart. */
export function gridStep(camera: Camera, minPixels = 14): number {
  const raw = minPixels / camera.scale;
  const power = 10 ** Math.floor(Math.log10(raw));
  for (const factor of [1, 2, 5, 10]) {
    if (factor * power >= raw) return factor * power;
  }
  return 10 * power;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}
