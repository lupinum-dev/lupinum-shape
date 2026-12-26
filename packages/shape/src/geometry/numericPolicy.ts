import type { SketchPoint } from "../model/point";

export const modelCoordinateEnvelope = 1e6;
export const modelMinimumIntentionalFeature = 1e-4;
export const modelCoordinateToleranceFloor = 1e-9;
export const modelRelativeToleranceFactor = 1e-12;
export const modelAngularToleranceFloor = 1e-12;
export const modelParameterTolerance = 1e-10;
export const modelGeometryDegeneracyTolerance = 1e-6;
export const modelSolverGoalTolerance = modelGeometryDegeneracyTolerance * 2;

/**
 * Package-owned model-space classification band. Callers provide geometry,
 * never an epsilon: local feature scale, coordinate magnitude, and the adopted
 * absolute floor jointly determine the band.
 */
export function modelCoordinateTolerance(
  points: readonly SketchPoint[],
  featureScale: number = modelMinimumIntentionalFeature,
) {
  const maximumCoordinate = points.reduce(
    (maximum, point) => Math.max(maximum, Math.abs(point.x), Math.abs(point.y)),
    0,
  );
  return Math.max(
    modelCoordinateToleranceFloor,
    Math.abs(featureScale) * modelRelativeToleranceFactor,
    maximumCoordinate * Number.EPSILON * 8,
  );
}

export function modelPointsCoincide(first: SketchPoint, second: SketchPoint) {
  const tolerance = modelCoordinateTolerance([first, second]);
  return Math.abs(first.x - second.x) <= tolerance && Math.abs(first.y - second.y) <= tolerance;
}

export function modelScalarsDiffer(
  first: number,
  second: number,
  points: readonly SketchPoint[] = [],
  featureScale = Math.max(Math.abs(first), Math.abs(second)),
) {
  return Math.abs(first - second) > modelCoordinateTolerance(points, featureScale);
}

export function modelAngularTolerance(
  firstLength: number,
  secondLength: number,
  points: readonly SketchPoint[],
) {
  const minimumLength = Math.min(Math.abs(firstLength), Math.abs(secondLength));
  if (minimumLength === 0) return Number.POSITIVE_INFINITY;
  return Math.max(
    modelAngularToleranceFloor,
    (modelCoordinateTolerance(points, Math.max(firstLength, secondLength)) * 4) / minimumLength,
  );
}
