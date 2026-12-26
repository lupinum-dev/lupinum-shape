import type { SketchPoint } from "../model/point";

/** Plane vector arithmetic: the one definition every geometry file uses. */
export function add(first: SketchPoint, second: SketchPoint): SketchPoint {
  return { x: first.x + second.x, y: first.y + second.y };
}

export function subtract(first: SketchPoint, second: SketchPoint): SketchPoint {
  return { x: first.x - second.x, y: first.y - second.y };
}

export function scale(point: SketchPoint, factor: number): SketchPoint {
  return { x: point.x * factor, y: point.y * factor };
}

export function dot(first: SketchPoint, second: SketchPoint): number {
  return first.x * second.x + first.y * second.y;
}

export function cross(first: SketchPoint, second: SketchPoint): number {
  return first.x * second.y - first.y * second.x;
}

export function distance(first: SketchPoint, second: SketchPoint): number {
  return Math.hypot(second.x - first.x, second.y - first.y);
}

export function midpoint(first: SketchPoint, second: SketchPoint): SketchPoint {
  return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
}

export function lerp(first: SketchPoint, second: SketchPoint, parameter: number): SketchPoint {
  return {
    x: first.x + (second.x - first.x) * parameter,
    y: first.y + (second.y - first.y) * parameter,
  };
}
