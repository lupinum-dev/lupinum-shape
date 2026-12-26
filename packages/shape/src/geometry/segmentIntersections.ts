import type { SketchPoint } from "../model/point";
import {
  modelAngularTolerance,
  modelCoordinateTolerance,
  modelGeometryDegeneracyTolerance,
  modelParameterTolerance,
} from "./numericPolicy";
import { cross, dot, lerp, subtract } from "./vector";

export type LineSegment = {
  readonly end: SketchPoint;
  readonly start: SketchPoint;
};

export type SegmentIntersectionHit = {
  readonly firstParameter: number;
  readonly point: SketchPoint;
  readonly secondParameter: number;
};

export type SegmentIntersectionResult =
  | { readonly kind: "miss" }
  | { readonly kind: "degenerate"; readonly segments: "both" | "first" | "second" }
  | {
      readonly firstParameters: readonly [number, number];
      readonly kind: "overlap";
      readonly secondParameters: readonly [number, number];
    }
  | { readonly hits: readonly [SegmentIntersectionHit]; readonly kind: "intersections" };

/** Intersects two bounded line segments using the package-owned numeric policy. */
export function intersectLineSegments(
  first: LineSegment,
  second: LineSegment,
): SegmentIntersectionResult {
  const firstVector = subtract(first.end, first.start);
  const secondVector = subtract(second.end, second.start);
  const firstLength = Math.hypot(firstVector.x, firstVector.y);
  const secondLength = Math.hypot(secondVector.x, secondVector.y);
  const firstDegenerate = firstLength <= modelGeometryDegeneracyTolerance;
  const secondDegenerate = secondLength <= modelGeometryDegeneracyTolerance;
  if (firstDegenerate || secondDegenerate) {
    return {
      kind: "degenerate",
      segments: firstDegenerate && secondDegenerate ? "both" : firstDegenerate ? "first" : "second",
    };
  }

  const anchors = [first.start, first.end, second.start, second.end];
  const denominator = cross(firstVector, secondVector);
  const determinantTolerance =
    modelAngularTolerance(firstLength, secondLength, anchors) * firstLength * secondLength;
  const offset = subtract(second.start, first.start);

  if (Math.abs(denominator) <= determinantTolerance) {
    const coordinateTolerance = modelCoordinateTolerance(
      anchors,
      Math.max(firstLength, secondLength),
    );
    if (Math.abs(cross(offset, firstVector)) > coordinateTolerance * firstLength) {
      return { kind: "miss" };
    }
    return collinearIntersection(first, second, firstVector, secondVector);
  }

  const firstParameter = cross(offset, secondVector) / denominator;
  const secondParameter = cross(offset, firstVector) / denominator;
  if (!parameterOnSegment(firstParameter) || !parameterOnSegment(secondParameter)) {
    return { kind: "miss" };
  }
  return intersectionHit(
    first,
    second,
    clampParameter(firstParameter),
    clampParameter(secondParameter),
  );
}

function collinearIntersection(
  first: LineSegment,
  second: LineSegment,
  firstVector: SketchPoint,
  secondVector: SketchPoint,
): SegmentIntersectionResult {
  const firstLengthSquared = dot(firstVector, firstVector);
  const secondLengthSquared = dot(secondVector, secondVector);
  const firstRange = sortedRange(
    dot(subtract(second.start, first.start), firstVector) / firstLengthSquared,
    dot(subtract(second.end, first.start), firstVector) / firstLengthSquared,
  );
  const overlapStart = Math.max(0, firstRange[0]);
  const overlapEnd = Math.min(1, firstRange[1]);
  if (overlapEnd < overlapStart - modelParameterTolerance) return { kind: "miss" };

  if (Math.abs(overlapEnd - overlapStart) <= modelParameterTolerance) {
    const firstParameter = clampParameter((overlapStart + overlapEnd) / 2);
    const point = lerp(first.start, first.end, firstParameter);
    const secondParameter = clampParameter(
      dot(subtract(point, second.start), secondVector) / secondLengthSquared,
    );
    return intersectionHit(first, second, firstParameter, secondParameter);
  }

  const secondRange = sortedRange(
    dot(subtract(first.start, second.start), secondVector) / secondLengthSquared,
    dot(subtract(first.end, second.start), secondVector) / secondLengthSquared,
  );
  return {
    firstParameters: [clampParameter(overlapStart), clampParameter(overlapEnd)],
    kind: "overlap",
    secondParameters: [
      clampParameter(Math.max(0, secondRange[0])),
      clampParameter(Math.min(1, secondRange[1])),
    ],
  };
}

function intersectionHit(
  first: LineSegment,
  second: LineSegment,
  firstParameter: number,
  secondParameter: number,
): SegmentIntersectionResult {
  const firstPoint = lerp(first.start, first.end, firstParameter);
  const secondPoint = lerp(second.start, second.end, secondParameter);
  return {
    hits: [
      {
        firstParameter,
        point: {
          x: (firstPoint.x + secondPoint.x) / 2,
          y: (firstPoint.y + secondPoint.y) / 2,
        },
        secondParameter,
      },
    ],
    kind: "intersections",
  };
}

function parameterOnSegment(value: number) {
  return value >= -modelParameterTolerance && value <= 1 + modelParameterTolerance;
}

function clampParameter(value: number) {
  if (value <= modelParameterTolerance) return 0;
  if (value >= 1 - modelParameterTolerance) return 1;
  return value;
}

function sortedRange(first: number, second: number): [number, number] {
  return first <= second ? [first, second] : [second, first];
}
