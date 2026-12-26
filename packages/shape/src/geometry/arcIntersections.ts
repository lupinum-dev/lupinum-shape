import type { SketchPoint } from "../model/point";
import {
  modelCoordinateTolerance,
  modelGeometryDegeneracyTolerance,
  modelParameterTolerance,
} from "./numericPolicy";
import {
  intersectCircles,
  intersectInfiniteLineCircle,
  intersectLineCircle,
  type IntersectionCircle,
} from "./circleIntersections";
import type { LineSegment } from "./segmentIntersections";
import { resolvedArcSpan, resolvedArcTravel } from "./arcSweep";

export type IntersectionArc = IntersectionCircle & {
  readonly endAngle: number;
  readonly startAngle: number;
  readonly sweepDirection: "negative" | "positive";
};

export type LineArcIntersectionHit = {
  readonly arcParameter: number;
  readonly point: SketchPoint;
  readonly segmentParameter: number;
};
export type CircleArcIntersectionHit = {
  readonly arcParameter: number;
  readonly circleParameter: number;
  readonly point: SketchPoint;
};
export type ArcArcIntersectionHit = {
  readonly firstArcParameter: number;
  readonly point: SketchPoint;
  readonly secondArcParameter: number;
};

type BoundedResult<Hit, Degenerate> =
  | { readonly kind: "miss" }
  | { readonly kind: "degenerate"; readonly geometry: Degenerate }
  | { readonly kind: "overlap" }
  | { readonly kind: "unsupported"; readonly reason: string }
  | { readonly hit: Hit; readonly kind: "tangent" }
  | { readonly hits: readonly [Hit] | readonly [Hit, Hit]; readonly kind: "intersections" };

export type LineArcIntersectionResult = BoundedResult<
  LineArcIntersectionHit,
  "arc" | "both" | "line"
>;
export type CircleArcIntersectionResult = BoundedResult<
  CircleArcIntersectionHit,
  "arc" | "both" | "circle"
>;
export type ArcArcIntersectionResult = BoundedResult<
  ArcArcIntersectionHit,
  "both" | "first" | "second"
>;

export function intersectLineArc(
  line: LineSegment,
  arc: IntersectionArc,
): LineArcIntersectionResult {
  const arcError = arcIssue(arc);
  if (arcError === "unsupported")
    return { kind: "unsupported", reason: "Arc sweep exceeds one full turn" };
  const result = intersectLineCircle(line, arc);
  if (arcError || result.kind === "degenerate") {
    const lineInvalid =
      result.kind === "degenerate" && (result.geometry === "line" || result.geometry === "both");
    return {
      geometry: arcError && lineInvalid ? "both" : arcError ? "arc" : "line",
      kind: "degenerate",
    };
  }
  if (result.kind === "miss" || result.kind === "overlap") return result;
  if (result.kind === "tangent") {
    const hit = lineArcHit(arc, result.hit);
    return hit ? { hit, kind: "tangent" } : { kind: "miss" };
  }
  return intersectionResult(
    result.hits.flatMap((hit) => {
      const bounded = lineArcHit(arc, hit);
      return bounded ? [bounded] : [];
    }),
  );
}

/** Intersects the infinite carrier Line with the bounded Arc sweep. */
export function intersectInfiniteLineArc(
  line: LineSegment,
  arc: IntersectionArc,
): LineArcIntersectionResult {
  const arcError = arcIssue(arc);
  if (arcError === "unsupported")
    return { kind: "unsupported", reason: "Arc sweep exceeds one full turn" };
  const result = intersectInfiniteLineCircle(line, arc);
  if (arcError || result.kind === "degenerate") {
    const lineInvalid =
      result.kind === "degenerate" && (result.geometry === "line" || result.geometry === "both");
    return {
      geometry: arcError && lineInvalid ? "both" : arcError ? "arc" : "line",
      kind: "degenerate",
    };
  }
  if (result.kind === "miss" || result.kind === "overlap") return result;
  if (result.kind === "tangent") {
    const hit = lineArcHit(arc, result.hit);
    return hit ? { hit, kind: "tangent" } : { kind: "miss" };
  }
  return intersectionResult(
    result.hits.flatMap((hit) => {
      const bounded = lineArcHit(arc, hit);
      return bounded ? [bounded] : [];
    }),
  );
}

export function intersectCircleArc(
  circle: IntersectionCircle,
  arc: IntersectionArc,
): CircleArcIntersectionResult {
  const arcError = arcIssue(arc);
  if (arcError === "unsupported")
    return { kind: "unsupported", reason: "Arc sweep exceeds one full turn" };
  const result = intersectCircles(circle, arc);
  if (arcError || result.kind === "degenerate") {
    const circleInvalid =
      result.kind === "degenerate" && (result.circles === "first" || result.circles === "both");
    return {
      geometry: arcError && circleInvalid ? "both" : arcError ? "arc" : "circle",
      kind: "degenerate",
    };
  }
  if (result.kind === "miss" || result.kind === "overlap") return result;
  if (result.kind === "tangent") {
    const hit = circleArcHit(arc, result.hit);
    return hit ? { hit, kind: "tangent" } : { kind: "miss" };
  }
  return intersectionResult(
    result.hits.flatMap((hit) => {
      const bounded = circleArcHit(arc, hit);
      return bounded ? [bounded] : [];
    }),
  );
}

export function intersectArcs(
  first: IntersectionArc,
  second: IntersectionArc,
): ArcArcIntersectionResult {
  const firstIssue = arcIssue(first);
  const secondIssue = arcIssue(second);
  if (firstIssue === "unsupported" || secondIssue === "unsupported")
    return { kind: "unsupported", reason: "Arc sweep exceeds one full turn" };
  const firstInvalid = firstIssue === "degenerate";
  const secondInvalid = secondIssue === "degenerate";
  if (firstInvalid || secondInvalid)
    return {
      geometry: firstInvalid && secondInvalid ? "both" : firstInvalid ? "first" : "second",
      kind: "degenerate",
    };
  const result = intersectCircles(first, second);
  if (result.kind === "degenerate") return { geometry: result.circles, kind: "degenerate" };
  if (result.kind === "miss") return result;
  if (result.kind === "overlap") return coincidentArcResult(first, second);
  if (result.kind === "tangent") {
    const hit = arcArcHit(first, second, result.hit.point);
    return hit ? { hit, kind: "tangent" } : { kind: "miss" };
  }
  return intersectionResult(
    result.hits.flatMap(({ point }) => {
      const hit = arcArcHit(first, second, point);
      return hit ? [hit] : [];
    }),
  );
}

function coincidentArcResult(
  first: IntersectionArc,
  second: IntersectionArc,
): ArcArcIntersectionResult {
  const firstMid = pointOnArc(first, 0.5);
  const secondMid = pointOnArc(second, 0.5);
  if (arcParameter(second, firstMid) !== null || arcParameter(first, secondMid) !== null)
    return { kind: "overlap" };
  const endpoints = [
    { other: second, point: pointOnArc(first, 0) },
    { other: second, point: pointOnArc(first, 1) },
    { other: first, point: pointOnArc(second, 0) },
    { other: first, point: pointOnArc(second, 1) },
  ];
  if (
    endpoints.some(({ other, point }) => {
      const parameter = arcParameter(other, point);
      return parameter !== null && parameter > 0 && parameter < 1;
    })
  )
    return { kind: "overlap" };
  const points = endpoints
    .filter(({ other, point }) => arcParameter(other, point) !== null)
    .map(({ point }) => point)
    .filter(
      (point, index, all) => all.findIndex((candidate) => samePoint(candidate, point)) === index,
    );
  return intersectionResult(points.map((point) => arcArcHit(first, second, point)!));
}

function lineArcHit(
  arc: IntersectionArc,
  hit: { readonly point: SketchPoint; readonly segmentParameter: number },
) {
  const parameter = arcParameter(arc, hit.point);
  return parameter === null
    ? null
    : { arcParameter: parameter, point: hit.point, segmentParameter: hit.segmentParameter };
}

function circleArcHit(
  arc: IntersectionArc,
  hit: { readonly firstCircleParameter: number; readonly point: SketchPoint },
) {
  const parameter = arcParameter(arc, hit.point);
  return parameter === null
    ? null
    : { arcParameter: parameter, circleParameter: hit.firstCircleParameter, point: hit.point };
}

function arcArcHit(
  first: IntersectionArc,
  second: IntersectionArc,
  point: SketchPoint,
): ArcArcIntersectionHit | null {
  const firstParameter = arcParameter(first, point);
  const secondParameter = arcParameter(second, point);
  return firstParameter === null || secondParameter === null
    ? null
    : { firstArcParameter: firstParameter, point, secondArcParameter: secondParameter };
}

function arcParameter(arc: IntersectionArc, point: SketchPoint): number | null {
  const coordinateTolerance = modelCoordinateTolerance([arc.center, point], arc.radius);
  if (pointsWithin(point, pointOnArc(arc, 0), coordinateTolerance)) return 0;
  if (pointsWithin(point, pointOnArc(arc, 1), coordinateTolerance)) return 1;
  const angle = Math.atan2(point.y - arc.center.y, point.x - arc.center.x);
  const span = resolvedArcSpan(arc);
  const travel = resolvedArcTravel(arc, angle);
  if (travel > span + modelParameterTolerance * Math.max(1, span)) return null;
  const parameter = travel / span;
  if (parameter <= modelParameterTolerance) return 0;
  if (parameter >= 1 - modelParameterTolerance) return 1;
  return parameter;
}

function pointsWithin(first: SketchPoint, second: SketchPoint, tolerance: number) {
  return Math.hypot(first.x - second.x, first.y - second.y) <= tolerance;
}

function arcIssue(arc: IntersectionArc): "degenerate" | "unsupported" | null {
  if (
    !Number.isFinite(arc.center.x) ||
    !Number.isFinite(arc.center.y) ||
    !Number.isFinite(arc.radius) ||
    arc.radius <= modelGeometryDegeneracyTolerance ||
    !Number.isFinite(arc.startAngle) ||
    !Number.isFinite(arc.endAngle) ||
    !Number.isFinite(arc.endAngle)
  )
    return "degenerate";
  const raw =
    arc.sweepDirection === "positive"
      ? arc.endAngle - arc.startAngle
      : arc.startAngle - arc.endAngle;
  if (Math.abs(raw) > 2 * Math.PI + modelParameterTolerance) return "unsupported";
  return resolvedArcSpan(arc) <= modelParameterTolerance ? "degenerate" : null;
}

function pointOnArc(arc: IntersectionArc, parameter: number) {
  const direction = arc.sweepDirection === "positive" ? 1 : -1;
  const angle = arc.startAngle + direction * resolvedArcSpan(arc) * parameter;
  return {
    x: arc.center.x + Math.cos(angle) * arc.radius,
    y: arc.center.y + Math.sin(angle) * arc.radius,
  };
}

function intersectionResult<Hit>(hits: readonly Hit[]): BoundedResult<Hit, never> {
  if (hits.length === 0) return { kind: "miss" };
  return hits.length === 1
    ? { hits: [hits[0]!], kind: "intersections" }
    : { hits: [hits[0]!, hits[1]!], kind: "intersections" };
}

function samePoint(first: SketchPoint, second: SketchPoint) {
  return Math.hypot(first.x - second.x, first.y - second.y) <= modelGeometryDegeneracyTolerance;
}
