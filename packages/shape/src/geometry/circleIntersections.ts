import type { SketchPoint } from "../model/point";
import {
  modelCoordinateTolerance,
  modelGeometryDegeneracyTolerance,
  modelParameterTolerance,
} from "./numericPolicy";
import type { LineSegment } from "./segmentIntersections";
import { add, dot, lerp, scale, subtract } from "./vector";

export type IntersectionCircle = {
  readonly center: SketchPoint;
  readonly radius: number;
};

export type LineCircleIntersectionHit = {
  readonly circleParameter: number;
  readonly point: SketchPoint;
  readonly segmentParameter: number;
};

export type LineCircleIntersectionResult =
  | { readonly kind: "miss" }
  | { readonly kind: "degenerate"; readonly geometry: "both" | "circle" | "line" }
  | { readonly kind: "overlap" }
  | { readonly hit: LineCircleIntersectionHit; readonly kind: "tangent" }
  | {
      readonly hits:
        | readonly [LineCircleIntersectionHit]
        | readonly [LineCircleIntersectionHit, LineCircleIntersectionHit];
      readonly kind: "intersections";
    };

export type CircleCircleIntersectionHit = {
  readonly firstCircleParameter: number;
  readonly point: SketchPoint;
  readonly secondCircleParameter: number;
};

export type CircleCircleIntersectionResult =
  | { readonly kind: "miss" }
  | { readonly kind: "degenerate"; readonly circles: "both" | "first" | "second" }
  | { readonly kind: "overlap" }
  | { readonly hit: CircleCircleIntersectionHit; readonly kind: "tangent" }
  | {
      readonly hits: readonly [CircleCircleIntersectionHit, CircleCircleIntersectionHit];
      readonly kind: "intersections";
    };

/** Intersects a bounded line segment with a circle. */
export function intersectLineCircle(
  line: LineSegment,
  circle: IntersectionCircle,
): LineCircleIntersectionResult {
  return intersectLineCircleWithDomain(line, circle, true);
}

/** Intersects the infinite carrier Line with a bounded Circle. */
export function intersectInfiniteLineCircle(
  line: LineSegment,
  circle: IntersectionCircle,
): LineCircleIntersectionResult {
  return intersectLineCircleWithDomain(line, circle, false);
}

function intersectLineCircleWithDomain(
  line: LineSegment,
  circle: IntersectionCircle,
  boundedLine: boolean,
): LineCircleIntersectionResult {
  const direction = subtract(line.end, line.start);
  const length = Math.hypot(direction.x, direction.y);
  const lineDegenerate = !Number.isFinite(length) || length <= modelGeometryDegeneracyTolerance;
  const circleDegenerate =
    !finitePoint(circle.center) ||
    !Number.isFinite(circle.radius) ||
    circle.radius <= modelGeometryDegeneracyTolerance;
  if (lineDegenerate || circleDegenerate) {
    return {
      geometry: lineDegenerate && circleDegenerate ? "both" : lineDegenerate ? "line" : "circle",
      kind: "degenerate",
    };
  }

  const relativeStart = subtract(line.start, circle.center);
  const lengthSquared = dot(direction, direction);
  const closestParameter = -dot(relativeStart, direction) / lengthSquared;
  const closest = add(relativeStart, scale(direction, closestParameter));
  const closestDistanceSquared = dot(closest, closest);
  const radiusSquared = circle.radius * circle.radius;
  const coordinateTolerance = modelCoordinateTolerance(
    [line.start, line.end, circle.center],
    circle.radius,
  );
  const squaredTolerance = coordinateTolerance * (2 * circle.radius + coordinateTolerance);
  const discriminant = radiusSquared - closestDistanceSquared;

  if (discriminant < -squaredTolerance) return { kind: "miss" };
  if (Math.abs(discriminant) <= squaredTolerance) {
    if (boundedLine && !parameterOnSegment(closestParameter)) return { kind: "miss" };
    return {
      hit: lineCircleHit(
        line,
        circle,
        boundedLine ? clampParameter(closestParameter) : closestParameter,
      ),
      kind: "tangent",
    };
  }

  const parameterOffset = Math.sqrt(Math.max(0, discriminant) / lengthSquared);
  const parameters = [closestParameter - parameterOffset, closestParameter + parameterOffset]
    .filter((parameter) => !boundedLine || parameterOnSegment(parameter))
    .map((parameter) => (boundedLine ? clampParameter(parameter) : parameter))
    .sort((first, second) => first - second);
  if (parameters.length === 0) return { kind: "miss" };
  if (parameters.length === 1) {
    return { hits: [lineCircleHit(line, circle, parameters[0]!)], kind: "intersections" };
  }
  return {
    hits: [
      lineCircleHit(line, circle, parameters[0]!),
      lineCircleHit(line, circle, parameters[1]!),
    ],
    kind: "intersections",
  };
}

/** Intersects two circles; hit ordering is argument-independent. */
export function intersectCircles(
  first: IntersectionCircle,
  second: IntersectionCircle,
): CircleCircleIntersectionResult {
  const firstDegenerate = invalidCircle(first);
  const secondDegenerate = invalidCircle(second);
  if (firstDegenerate || secondDegenerate) {
    return {
      circles: firstDegenerate && secondDegenerate ? "both" : firstDegenerate ? "first" : "second",
      kind: "degenerate",
    };
  }

  const offset = subtract(second.center, first.center);
  const centerDistance = Math.hypot(offset.x, offset.y);
  const tolerance = modelCoordinateTolerance(
    [first.center, second.center],
    Math.max(first.radius, second.radius),
  );
  if (centerDistance <= tolerance) {
    return Math.abs(first.radius - second.radius) <= tolerance
      ? { kind: "overlap" }
      : { kind: "miss" };
  }

  const radiusSum = first.radius + second.radius;
  const radiusDifference = Math.abs(first.radius - second.radius);
  if (centerDistance > radiusSum + tolerance || centerDistance < radiusDifference - tolerance) {
    return { kind: "miss" };
  }

  const along =
    (first.radius * first.radius -
      second.radius * second.radius +
      centerDistance * centerDistance) /
    (2 * centerDistance);
  const heightSquared = first.radius * first.radius - along * along;
  const squaredTolerance = tolerance * (2 * first.radius + tolerance);
  const unit = scale(offset, 1 / centerDistance);
  const base = add(first.center, scale(unit, along));
  if (
    Math.abs(centerDistance - radiusSum) <= tolerance ||
    Math.abs(centerDistance - radiusDifference) <= tolerance ||
    Math.abs(heightSquared) <= squaredTolerance
  ) {
    return { hit: circleCircleHit(first, second, base), kind: "tangent" };
  }
  if (heightSquared < 0) return { kind: "miss" };

  const perpendicular = { x: -unit.y, y: unit.x };
  const height = Math.sqrt(heightSquared);
  const points = [
    add(base, scale(perpendicular, height)),
    add(base, scale(perpendicular, -height)),
  ].sort(comparePoints);
  return {
    hits: [circleCircleHit(first, second, points[0]!), circleCircleHit(first, second, points[1]!)],
    kind: "intersections",
  };
}

function lineCircleHit(
  line: LineSegment,
  circle: IntersectionCircle,
  segmentParameter: number,
): LineCircleIntersectionHit {
  const point = lerp(line.start, line.end, segmentParameter);
  return { circleParameter: circleParameter(circle, point), point, segmentParameter };
}

function circleCircleHit(
  first: IntersectionCircle,
  second: IntersectionCircle,
  point: SketchPoint,
): CircleCircleIntersectionHit {
  return {
    firstCircleParameter: circleParameter(first, point),
    point,
    secondCircleParameter: circleParameter(second, point),
  };
}

function circleParameter(circle: IntersectionCircle, point: SketchPoint) {
  const angle = Math.atan2(point.y - circle.center.y, point.x - circle.center.x);
  const parameter = angle < 0 ? angle / (2 * Math.PI) + 1 : angle / (2 * Math.PI);
  return parameter >= 1 - modelParameterTolerance ? 0 : parameter;
}

function invalidCircle(circle: IntersectionCircle) {
  return (
    !finitePoint(circle.center) ||
    !Number.isFinite(circle.radius) ||
    circle.radius <= modelGeometryDegeneracyTolerance
  );
}

function finitePoint(point: SketchPoint) {
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}

function parameterOnSegment(value: number) {
  return value >= -modelParameterTolerance && value <= 1 + modelParameterTolerance;
}

function clampParameter(value: number) {
  if (value <= modelParameterTolerance) return 0;
  if (value >= 1 - modelParameterTolerance) return 1;
  return value;
}

function comparePoints(first: SketchPoint, second: SketchPoint) {
  return first.x === second.x ? first.y - second.y : first.x - second.x;
}
