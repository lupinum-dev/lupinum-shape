import type { SketchPoint } from "../model/point";
import {
  modelCoordinateTolerance,
  modelGeometryDegeneracyTolerance,
  modelParameterTolerance,
} from "./numericPolicy";
import {
  boundedPolynomialRoots,
  derivativeCoefficients,
  polynomialValue,
  powerCoefficients,
} from "./polynomialRoots";
import type { LineSegment } from "./segmentIntersections";
import { cross, distance, dot, lerp, subtract } from "./vector";

export type CubicBezierCurve = {
  readonly control1: SketchPoint;
  readonly control2: SketchPoint;
  readonly end: SketchPoint;
  readonly start: SketchPoint;
};

export type BezierLineIntersectionHit = {
  readonly bezierParameter: number;
  readonly lineParameter: number;
  readonly point: SketchPoint;
  readonly root: "repeated" | "simple";
};

export type BezierLineIntersectionResult =
  | { readonly kind: "miss" }
  | { readonly kind: "degenerate"; readonly geometry: "bezier" | "both" | "line" }
  | { readonly kind: "overlap" }
  | { readonly hits: readonly BezierLineIntersectionHit[]; readonly kind: "intersections" }
  | { readonly hits: readonly [BezierLineIntersectionHit]; readonly kind: "tangent" };

/** Intersects a bounded cubic Bezier with a bounded line segment using package-owned tolerances. */
export function intersectCubicBezierLine(
  bezier: CubicBezierCurve,
  line: LineSegment,
): BezierLineIntersectionResult {
  return intersectCubicBezierLineWithDomain(bezier, line, true);
}

/** Intersects a bounded cubic Bezier with the infinite carrier Line. */
export function intersectCubicBezierInfiniteLine(
  bezier: CubicBezierCurve,
  line: LineSegment,
): BezierLineIntersectionResult {
  return intersectCubicBezierLineWithDomain(bezier, line, false);
}

function intersectCubicBezierLineWithDomain(
  bezier: CubicBezierCurve,
  line: LineSegment,
  boundedLine: boolean,
): BezierLineIntersectionResult {
  const lineVector = subtract(line.end, line.start);
  const lineLength = Math.hypot(lineVector.x, lineVector.y);
  const bezierDegenerate = cubicControlPolygonLength(bezier) <= modelGeometryDegeneracyTolerance;
  const lineDegenerate = lineLength <= modelGeometryDegeneracyTolerance;
  if (bezierDegenerate || lineDegenerate) {
    return {
      geometry: bezierDegenerate && lineDegenerate ? "both" : bezierDegenerate ? "bezier" : "line",
      kind: "degenerate",
    };
  }

  // Signed distances are formed after subtracting the line origin. This keeps
  // irrelevant translations out of the polynomial coefficients.
  const distances = [bezier.start, bezier.control1, bezier.control2, bezier.end].map(
    (point) => cross(subtract(point, line.start), lineVector) / lineLength,
  );
  const anchors = [
    bezier.start,
    bezier.control1,
    bezier.control2,
    bezier.end,
    line.start,
    line.end,
  ];
  const coordinateTolerance = modelCoordinateTolerance(
    anchors,
    Math.max(lineLength, cubicControlPolygonLength(bezier)),
  );
  const lineLengthSquared = lineLength * lineLength;
  if (distances.every((value) => Math.abs(value) <= coordinateTolerance)) {
    return boundedLine
      ? collinearResult(bezier, line, lineVector, lineLengthSquared)
      : { kind: "overlap" };
  }

  const polynomial = powerCoefficients(distances);
  const derivative = derivativeCoefficients(polynomial);
  const roots = boundedPolynomialRoots(polynomial, coordinateTolerance);
  const hits = roots.flatMap((bezierParameter): BezierLineIntersectionHit[] => {
    const point = cubicBezierPointAt(bezier, bezierParameter);
    const lineParameter = dot(subtract(point, line.start), lineVector) / lineLengthSquared;
    if (boundedLine && !parameterOnSegment(lineParameter)) return [];
    const slope = polynomialValue(derivative, bezierParameter);
    return [
      {
        bezierParameter,
        lineParameter: boundedLine ? canonicalParameter(lineParameter) : lineParameter,
        point,
        root: Math.abs(slope) <= coordinateTolerance * 16 ? "repeated" : "simple",
      },
    ];
  });

  if (hits.length === 0) return { kind: "miss" };
  if (hits.length === 1 && hits[0]?.root === "repeated") {
    return { hits: [hits[0]], kind: "tangent" };
  }
  return { hits, kind: "intersections" };
}

function collinearResult(
  bezier: CubicBezierCurve,
  line: LineSegment,
  lineVector: SketchPoint,
  lineLengthSquared: number,
): BezierLineIntersectionResult {
  const projections = [bezier.start, bezier.control1, bezier.control2, bezier.end].map(
    (point) => dot(subtract(point, line.start), lineVector) / lineLengthSquared,
  );
  const polynomial = powerCoefficients(projections);
  const parameters = [0, ...boundedPolynomialRoots(derivativeCoefficients(polynomial)), 1];
  const projected = parameters.map((parameter) => polynomialValue(polynomial, parameter));
  const minimum = Math.min(...projected);
  const maximum = Math.max(...projected);
  return maximum < -modelParameterTolerance || minimum > 1 + modelParameterTolerance
    ? { kind: "miss" }
    : { kind: "overlap" };
}

/** Evaluates a cubic through the same de Casteljau construction used for splitting. */
export function cubicBezierPointAt(curve: CubicBezierCurve, parameter: number): SketchPoint {
  const t = canonicalParameter(parameter);
  const first = lerp(curve.start, curve.control1, t);
  const second = lerp(curve.control1, curve.control2, t);
  const third = lerp(curve.control2, curve.end, t);
  const fourth = lerp(first, second, t);
  const fifth = lerp(second, third, t);
  return lerp(fourth, fifth, t);
}

/** Splits a cubic exactly at its canonical parameter using de Casteljau points. */
export function splitCubicBezier(
  curve: CubicBezierCurve,
  parameter: number,
): readonly [CubicBezierCurve, CubicBezierCurve] {
  const t = canonicalParameter(parameter);
  const first = lerp(curve.start, curve.control1, t);
  const second = lerp(curve.control1, curve.control2, t);
  const third = lerp(curve.control2, curve.end, t);
  const fourth = lerp(first, second, t);
  const fifth = lerp(second, third, t);
  const split = lerp(fourth, fifth, t);
  return [
    { start: curve.start, control1: first, control2: fourth, end: split },
    { start: split, control1: fifth, control2: third, end: curve.end },
  ];
}

function parameterOnSegment(parameter: number) {
  return parameter >= -modelParameterTolerance && parameter <= 1 + modelParameterTolerance;
}

function canonicalParameter(parameter: number) {
  if (parameter <= modelParameterTolerance) return 0;
  if (parameter >= 1 - modelParameterTolerance) return 1;
  return parameter;
}

function cubicControlPolygonLength(curve: CubicBezierCurve) {
  return (
    distance(curve.start, curve.control1) +
    distance(curve.control1, curve.control2) +
    distance(curve.control2, curve.end)
  );
}
