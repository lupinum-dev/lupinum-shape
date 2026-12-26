import type { SketchPoint } from "../model/point";
import {
  cubicBezierPointAt,
  splitCubicBezier,
  intersectCubicBezierLine,
  type CubicBezierCurve,
} from "./bezierLineIntersections";
import type { IntersectionCircle } from "./circleIntersections";
import type { IntersectionArc } from "./arcIntersections";
import { resolvedArcSpan, resolvedArcTravel } from "./arcSweep";
import { modelCoordinateTolerance, modelParameterTolerance } from "./numericPolicy";
import { boundedPolynomialRoots, powerCoefficients } from "./polynomialRoots";

export type CurveIntersectionHit = {
  readonly firstParameter: number;
  readonly secondParameter: number;
  readonly point: SketchPoint;
};
export type CurveIntersectionResult =
  | { readonly kind: "miss" | "overlap" }
  | { readonly kind: "intersections"; readonly hits: readonly CurveIntersectionHit[] };

/** Power coefficients of one coordinate, constant first. Kept local to the geometry package. */
export function cubicPowerCoefficients(curve: CubicBezierCurve, axis: "x" | "y") {
  return powerCoefficients(controlPoints(curve).map((point) => point[axis]));
}

/** Cubic/circle roots are a degree-six distance polynomial, including touches. */
export function intersectCubicBezierCircle(
  curve: CubicBezierCurve,
  circle: IntersectionCircle,
): CurveIntersectionResult {
  const x = cubicPowerCoefficients(curve, "x"),
    y = cubicPowerCoefficients(curve, "y");
  x[0]! -= circle.center.x;
  y[0]! -= circle.center.y;
  const coefficients = Array.from({ length: 7 }, () => 0);
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++) coefficients[i + j]! += x[i]! * x[j]! + y[i]! * y[j]!;
  coefficients[0]! -= circle.radius ** 2;
  const tolerance = modelCoordinateTolerance(
    [curve.start, curve.control1, curve.control2, curve.end, circle.center],
    circle.radius,
  );
  const hits = boundedPolynomialRoots(coefficients, tolerance * circle.radius * 2).map(
    (firstParameter) => {
      const point = cubicBezierPointAt(curve, firstParameter);
      const angle = Math.atan2(point.y - circle.center.y, point.x - circle.center.x);
      return { firstParameter, secondParameter: (angle / (2 * Math.PI) + 1) % 1, point };
    },
  );
  return hits.length ? { kind: "intersections", hits } : { kind: "miss" };
}

export function intersectCubicBezierArc(
  curve: CubicBezierCurve,
  arc: IntersectionArc,
): CurveIntersectionResult {
  const result = intersectCubicBezierCircle(curve, arc);
  if (result.kind !== "intersections") return result;
  const span = resolvedArcSpan(arc);
  const hits = result.hits.flatMap((hit) => {
    const travel = resolvedArcTravel(
      arc,
      Math.atan2(hit.point.y - arc.center.y, hit.point.x - arc.center.x),
    );
    const t = travel / span;
    if (t > 1 + modelParameterTolerance) {
      // atan2 can place a start endpoint just below the angular seam.
      if (Math.abs(travel - 2 * Math.PI) > modelParameterTolerance) return [];
      return [{ ...hit, secondParameter: 0 }];
    }
    return [{ ...hit, secondParameter: Math.max(0, Math.min(1, t)) }];
  });
  return hits.length ? { kind: "intersections", hits } : { kind: "miss" };
}

/**
 * Convex control bounds isolate every candidate before Newton solves both
 * parameters. Subdivision also isolates singular tangent roots; Newton's
 * least-distance fallback refines those without inverting a singular Jacobian.
 */
export function intersectCubicBeziers(
  first: CubicBezierCurve,
  second: CubicBezierCurve,
): CurveIntersectionResult {
  const anchors = [...controlPoints(first), ...controlPoints(second)];
  const tolerance = modelCoordinateTolerance(
    anchors,
    Math.max(boxSize(bounds(first)), boxSize(bounds(second))),
  );
  if (coincidentCurves(first, second, tolerance)) return { kind: "overlap" };
  const roundoff =
    Math.max(...anchors.flatMap((p) => [Math.abs(p.x), Math.abs(p.y)]), 1) * Number.EPSILON * 16;
  const hits: CurveIntersectionHit[] = [];
  const stack = [{ a: first, b: second, a0: 0, a1: 1, b0: 0, b1: 1, depth: 0 }];
  while (stack.length) {
    const node = stack.pop()!;
    const aBounds = bounds(node.a),
      bBounds = bounds(node.b);
    if (!boxesOverlap(aBounds, bBounds, roundoff)) continue;
    if (node.depth >= 80 || Math.max(boxSize(aBounds), boxSize(bBounds)) <= tolerance * 4) {
      const hit = refinePair(
        first,
        second,
        (node.a0 + node.a1) / 2,
        (node.b0 + node.b1) / 2,
        tolerance,
      );
      if (
        hit &&
        !hits.some(
          (previous) =>
            Math.abs(previous.firstParameter - hit.firstParameter) < modelParameterTolerance * 8 &&
            Math.abs(previous.secondParameter - hit.secondParameter) < modelParameterTolerance * 8,
        )
      )
        hits.push(hit);
      continue;
    }
    if (boxSize(aBounds) >= boxSize(bBounds)) {
      const [left, right] = splitCubicBezier(node.a, 0.5),
        mid = (node.a0 + node.a1) / 2;
      stack.push(
        { ...node, a: left, a1: mid, depth: node.depth + 1 },
        { ...node, a: right, a0: mid, depth: node.depth + 1 },
      );
    } else {
      const [left, right] = splitCubicBezier(node.b, 0.5),
        mid = (node.b0 + node.b1) / 2;
      stack.push(
        { ...node, b: left, b1: mid, depth: node.depth + 1 },
        { ...node, b: right, b0: mid, depth: node.depth + 1 },
      );
    }
  }
  hits.sort((a, b) => a.firstParameter - b.firstParameter || a.secondParameter - b.secondParameter);
  return hits.length ? { kind: "intersections", hits } : { kind: "miss" };
}

function refinePair(
  a: CubicBezierCurve,
  b: CubicBezierCurve,
  t: number,
  u: number,
  tolerance: number,
): CurveIntersectionHit | null {
  for (let i = 0; i < 50; i++) {
    const p = cubicBezierPointAt(a, t),
      q = cubicBezierPointAt(b, u);
    const dx = p.x - q.x,
      dy = p.y - q.y;
    const da = cubicDerivativeAt(a, t),
      db = cubicDerivativeAt(b, u);
    const det = da.y * db.x - da.x * db.y;
    let dt: number, du: number;
    if (Math.abs(det) > Math.hypot(da.x, da.y) * Math.hypot(db.x, db.y) * 1e-14) {
      dt = (dx * db.y - dy * db.x) / det;
      du = (da.y * dx - da.x * dy) / det;
    } else {
      dt = -(dx * da.x + dy * da.y) / (da.x ** 2 + da.y ** 2 || 1);
      du = (dx * db.x + dy * db.y) / (db.x ** 2 + db.y ** 2 || 1);
    }
    const nextT = Math.max(0, Math.min(1, t + dt)),
      nextU = Math.max(0, Math.min(1, u + du));
    if (Math.max(Math.abs(nextT - t), Math.abs(nextU - u)) < 2e-15) break;
    t = nextT;
    u = nextU;
  }
  const da = cubicDerivativeAt(a, t),
    db = cubicDerivativeAt(b, u);
  if (
    Math.abs(da.x * db.y - da.y * db.x) <=
    Math.hypot(da.x, da.y) * Math.hypot(db.x, db.y) * 1e-4
  ) {
    const crossingT = t,
      crossingU = u;
    // Near a double root the position equations lose precision. Align the
    // tangents as well as the positions along the common tangent, then verify
    // the original two position equations to reject a near miss.
    for (let i = 0; i < 50; i++) {
      const p = cubicBezierPointAt(a, t),
        q = cubicBezierPointAt(b, u);
      const d = cubicDerivativeAt(a, t),
        e = cubicDerivativeAt(b, u);
      const dd = secondDerivativeAt(a, t),
        ee = secondDerivativeAt(b, u);
      const length = Math.hypot(d.x, d.y);
      if (length === 0) break;
      const gx = d.x / length,
        gy = d.y / length;
      const position = (p.x - q.x) * gx + (p.y - q.y) * gy;
      const tangent = d.x * e.y - d.y * e.x;
      const g0 = length,
        g1 = -(e.x * gx + e.y * gy);
      const h0 = dd.x * e.y - dd.y * e.x,
        h1 = d.x * ee.y - d.y * ee.x;
      const det = g0 * h1 - g1 * h0;
      if (det === 0) break;
      const dt = (-position * h1 + g1 * tangent) / det;
      const du = (-g0 * tangent + position * h0) / det;
      t = Math.max(0, Math.min(1, t + dt));
      u = Math.max(0, Math.min(1, u + du));
      if (Math.max(Math.abs(dt), Math.abs(du)) < 2e-15) break;
    }
    const p = cubicBezierPointAt(a, t),
      q = cubicBezierPointAt(b, u);
    // A shallow transverse crossing also has nearly parallel tangents. Keep
    // its position root when the tangent equations lead to a separate point.
    if (Math.hypot(p.x - q.x, p.y - q.y) > tolerance) {
      t = crossingT;
      u = crossingU;
    }
  }
  const p = cubicBezierPointAt(a, t),
    q = cubicBezierPointAt(b, u);
  return Math.hypot(p.x - q.x, p.y - q.y) <= tolerance
    ? { firstParameter: t, secondParameter: u, point: p }
    : null;
}

function secondDerivativeAt(curve: CubicBezierCurve, t: number): SketchPoint {
  const value = (axis: "x" | "y") =>
    6 *
    ((1 - t) * (curve.control2[axis] - 2 * curve.control1[axis] + curve.start[axis]) +
      t * (curve.end[axis] - 2 * curve.control2[axis] + curve.control1[axis]));
  return { x: value("x"), y: value("y") };
}

export function cubicDerivativeAt(curve: CubicBezierCurve, t: number): SketchPoint {
  const value = (axis: "x" | "y") =>
    3 *
    ((1 - t) ** 2 * (curve.control1[axis] - curve.start[axis]) +
      2 * (1 - t) * t * (curve.control2[axis] - curve.control1[axis]) +
      t ** 2 * (curve.end[axis] - curve.control2[axis]));
  return { x: value("x"), y: value("y") };
}

/** A cubic has at most one proper self-crossing; solve its two parameters. */
export function cubicSelfIntersection(curve: CubicBezierCurve): CurveIntersectionHit | null {
  const x = cubicPowerCoefficients(curve, "x"),
    y = cubicPowerCoefficients(curve, "y");
  const denominator = x[3]! * y[2]! - y[3]! * x[2]!;
  if (
    Math.abs(denominator) <=
    Number.EPSILON * Math.max(Math.abs(x[3]! * y[2]!), Math.abs(y[3]! * x[2]!))
  )
    return null;
  const sum = -(x[3]! * y[1]! - y[3]! * x[1]!) / denominator;
  const product =
    sum ** 2 +
    (Math.abs(x[3]!) >= Math.abs(y[3]!)
      ? (x[2]! * sum + x[1]!) / x[3]!
      : (y[2]! * sum + y[1]!) / y[3]!);
  const discriminant = sum ** 2 - 4 * product;
  if (discriminant <= 0) return null;
  const t = (sum - Math.sqrt(discriminant)) / 2,
    u = (sum + Math.sqrt(discriminant)) / 2;
  if (t < 0 || u > 1 || u - t <= modelParameterTolerance) return null;
  return { firstParameter: t, secondParameter: u, point: cubicBezierPointAt(curve, t) };
}

function controlPoints(c: CubicBezierCurve) {
  return [c.start, c.control1, c.control2, c.end];
}
function bounds(c: CubicBezierCurve) {
  const points = controlPoints(c);
  return {
    minX: Math.min(...points.map((p) => p.x)),
    maxX: Math.max(...points.map((p) => p.x)),
    minY: Math.min(...points.map((p) => p.y)),
    maxY: Math.max(...points.map((p) => p.y)),
  };
}
type Box = ReturnType<typeof bounds>;
function boxSize(b: Box) {
  return Math.max(b.maxX - b.minX, b.maxY - b.minY);
}
function boxesOverlap(a: Box, b: Box, e: number) {
  return (
    a.minX <= b.maxX + e && b.minX <= a.maxX + e && a.minY <= b.maxY + e && b.minY <= a.maxY + e
  );
}
function sameCurve(a: CubicBezierCurve, b: CubicBezierCurve, e: number) {
  return controlPoints(a).every(
    (p, i) => Math.hypot(p.x - controlPoints(b)[i]!.x, p.y - controlPoints(b)[i]!.y) <= e,
  );
}
export function cubicParametersAt(curve: CubicBezierCurve, point: SketchPoint): number[] {
  const box = bounds(curve);
  const axis = box.maxX - box.minX >= box.maxY - box.minY ? "x" : "y";
  const coefficients = cubicPowerCoefficients(curve, axis);
  coefficients[0]! -= point[axis];
  const tolerance = modelCoordinateTolerance([...controlPoints(curve), point], boxSize(box));
  return boundedPolynomialRoots(coefficients, tolerance).filter((t) => {
    const p = cubicBezierPointAt(curve, t);
    return Math.hypot(p.x - point.x, p.y - point.y) <= tolerance;
  });
}
function coincidentCurves(a: CubicBezierCurve, b: CubicBezierCurve, e: number) {
  if (sameCurve(a, b, e) || sameCurve(a, reverseCurve(b), e)) return true;
  const onLine = (curve: CubicBezierCurve) =>
    intersectCubicBezierLine(curve, { start: a.start, end: a.end }).kind === "overlap";
  if (onLine(a) && onLine(b)) {
    const boxA = bounds(a),
      boxB = bounds(b);
    const axis = boxA.maxX - boxA.minX >= boxA.maxY - boxA.minY ? "x" : "y";
    const min = axis === "x" ? Math.max(boxA.minX, boxB.minX) : Math.max(boxA.minY, boxB.minY);
    const max = axis === "x" ? Math.min(boxA.maxX, boxB.maxX) : Math.min(boxA.maxY, boxB.maxY);
    if (max - min > e) return true;
  }
  const pairs = [
    ...cubicParametersAt(a, b.start).map((t) => ({ t, u: 0 })),
    ...cubicParametersAt(a, b.end).map((t) => ({ t, u: 1 })),
    ...cubicParametersAt(b, a.start).map((u) => ({ t: 0, u })),
    ...cubicParametersAt(b, a.end).map((u) => ({ t: 1, u })),
  ];
  const section = (curve: CubicBezierCurve, t: number, u: number) => {
    const lo = Math.min(t, u),
      hi = Math.max(t, u);
    const left = splitCubicBezier(curve, hi)[0];
    const result = lo === 0 ? left : splitCubicBezier(left, lo / hi)[1];
    return t < u ? result : reverseCurve(result);
  };
  return pairs.some((first, i) =>
    pairs
      .slice(i + 1)
      .some(
        (second) =>
          Math.abs(first.t - second.t) > modelParameterTolerance &&
          Math.abs(first.u - second.u) > modelParameterTolerance &&
          sameCurve(section(a, first.t, second.t), section(b, first.u, second.u), e),
      ),
  );
}
function reverseCurve(c: CubicBezierCurve): CubicBezierCurve {
  return { start: c.end, control1: c.control2, control2: c.control1, end: c.start };
}
