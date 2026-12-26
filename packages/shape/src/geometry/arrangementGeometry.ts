import type { ResolvedSketchEntity } from "../model/entity";
import type { SketchPoint } from "../model/point";
import { resolvedArcSpan } from "./arcSweep";
import {
  cubicBezierPointAt,
  splitCubicBezier,
  type CubicBezierCurve,
} from "./bezierLineIntersections";
import { cubicDerivativeAt, cubicPowerCoefficients } from "./curveIntersections";
import { modelCoordinateTolerance } from "./numericPolicy";
import { boundedPolynomialRoots, derivativeCoefficients } from "./polynomialRoots";
import { lerp } from "./vector";

export type ArrangementSource = Exclude<ResolvedSketchEntity, { kind: "ellipse" }>;
export type PieceGeometry =
  | { readonly kind: "line"; readonly start: SketchPoint; readonly end: SketchPoint }
  | ({ readonly kind: "bezier" } & CubicBezierCurve)
  | {
      readonly kind: "arc";
      readonly center: SketchPoint;
      readonly radius: number;
      readonly startAngle: number;
      readonly sweep: number;
    };

export function sourcePiece(source: ArrangementSource, t0: number, t1: number): PieceGeometry {
  if (source.kind === "line")
    return {
      kind: "line",
      start: lerp(source.start, source.end, t0),
      end: lerp(source.start, source.end, t1),
    };
  if (source.kind === "bezier") {
    const lo = Math.min(t0, t1),
      hi = Math.max(t0, t1);
    const left = hi === 1 ? source : splitCubicBezier(source, hi)[0];
    const curve = lo === 0 ? left : splitCubicBezier(left, lo / hi)[1];
    return t0 < t1
      ? { ...curve, kind: "bezier" }
      : {
          kind: "bezier",
          start: curve.end,
          control1: curve.control2,
          control2: curve.control1,
          end: curve.start,
        };
  }
  const startAngle = source.kind === "circle" ? 0 : source.startAngle;
  const sweep =
    source.kind === "circle"
      ? 2 * Math.PI
      : resolvedArcSpan(source) * (source.sweepDirection === "positive" ? 1 : -1);
  return {
    kind: "arc",
    center: source.center,
    radius: source.radius,
    startAngle: startAngle + sweep * t0,
    sweep: sweep * (t1 - t0),
  };
}

export function piecePoint(piece: PieceGeometry, t: number): SketchPoint {
  if (piece.kind === "bezier") return cubicBezierPointAt(piece, t);
  if (piece.kind === "line") return lerp(piece.start, piece.end, t);
  const angle = piece.startAngle + piece.sweep * t;
  return {
    x: piece.center.x + piece.radius * Math.cos(angle),
    y: piece.center.y + piece.radius * Math.sin(angle),
  };
}
export function pieceDerivative(piece: PieceGeometry, t: number): SketchPoint {
  if (piece.kind === "bezier") return cubicDerivativeAt(piece, t);
  if (piece.kind === "line")
    return { x: piece.end.x - piece.start.x, y: piece.end.y - piece.start.y };
  const angle = piece.startAngle + piece.sweep * t;
  return {
    x: -piece.radius * piece.sweep * Math.sin(angle),
    y: piece.radius * piece.sweep * Math.cos(angle),
  };
}

export function pieceCommand(piece: PieceGeometry, format: (value: number) => string = String) {
  const end = piecePoint(piece, 1);
  const xy = (p: SketchPoint) => `${format(p.x)} ${format(p.y)}`;
  if (piece.kind === "line") return `L ${xy(end)}`;
  if (piece.kind === "bezier") return `C ${xy(piece.control1)} ${xy(piece.control2)} ${xy(end)}`;
  return `A ${format(piece.radius)} ${format(piece.radius)} 0 ${Math.abs(piece.sweep) > Math.PI ? 1 : 0} ${piece.sweep > 0 ? 1 : 0} ${xy(end)}`;
}
export function boundaryPath(
  pieces: readonly PieceGeometry[],
  format: (value: number) => string = String,
) {
  const start = piecePoint(pieces[0]!, 0);
  return `M ${format(start.x)} ${format(start.y)} ${pieces.map((piece) => pieceCommand(piece, format)).join(" ")} Z`;
}

/** Green's theorem; three-point Gaussian quadrature is exact for cubic edges. */
export function boundaryArea(pieces: readonly PieceGeometry[]): number {
  const origin = piecePoint(pieces[0]!, 0);
  return pieces.reduce((area, piece) => {
    if (piece.kind === "arc") {
      const a = piece.startAngle,
        b = a + piece.sweep;
      return (
        area +
        (piece.radius ** 2 * piece.sweep +
          piece.radius *
            ((piece.center.x - origin.x) * (Math.sin(b) - Math.sin(a)) -
              (piece.center.y - origin.y) * (Math.cos(b) - Math.cos(a)))) /
          2
      );
    }
    const nodes = [0.5 - Math.sqrt(3 / 5) / 2, 0.5, 0.5 + Math.sqrt(3 / 5) / 2],
      weights = [5 / 18, 4 / 9, 5 / 18];
    return (
      area +
      nodes.reduce((integral, t, i) => {
        const p = piecePoint(piece, t),
          d = pieceDerivative(piece, t);
        return integral + (weights[i]! * ((p.x - origin.x) * d.y - (p.y - origin.y) * d.x)) / 2;
      }, 0)
    );
  }, 0);
}

function verticalCriticalParameters(piece: PieceGeometry): number[] {
  if (piece.kind === "line") return [0, 1];
  if (piece.kind === "bezier") {
    const slope = derivativeCoefficients(cubicPowerCoefficients(piece, "y"));
    return [0, ...boundedPolynomialRoots(slope).filter((t) => t > 0 && t < 1), 1];
  }
  const values = [0, 1];
  const lo = Math.min(piece.startAngle, piece.startAngle + piece.sweep),
    hi = Math.max(piece.startAngle, piece.startAngle + piece.sweep);
  for (let k = Math.ceil((lo - Math.PI / 2) / Math.PI); Math.PI / 2 + k * Math.PI < hi; k++) {
    const t = (Math.PI / 2 + k * Math.PI - piece.startAngle) / piece.sweep;
    if (t > 0 && t < 1) values.push(t);
  }
  return values.sort((a, b) => a - b);
}

/** Half-open monotone spans count ray crossings without counting tangent roots. */
export function boundaryCrossings(pieces: readonly PieceGeometry[], y: number): number[] {
  return signedBoundaryCrossings(pieces, y).map((crossing) => crossing.x);
}

/** Signed ray crossings preserve SVG nonzero winding, including self-crossing curves. */
export function boundaryWinding(pieces: readonly PieceGeometry[], point: SketchPoint): number {
  return signedBoundaryCrossings(pieces, point.y)
    .filter((crossing) => crossing.x > point.x)
    .reduce((sum, crossing) => sum + crossing.direction, 0);
}

export function signedBoundaryCrossings(pieces: readonly PieceGeometry[], y: number) {
  const crossings: { x: number; direction: number }[] = [];
  // Neighbouring pieces compute their shared vertex separately, a circle even its own seam, so
  // one vertex can have two ordinates. A ray between them would miss both pieces: a vertex this
  // close to the ray counts as on it, which puts it on the same side for both.
  const tolerance = modelCoordinateTolerance(
    pieces.flatMap((piece) => [piecePoint(piece, 0), piecePoint(piece, 1)]),
  );
  const above = (point: SketchPoint) => point.y > y + tolerance;
  for (const piece of pieces) {
    const parameters = verticalCriticalParameters(piece);
    for (let i = 1; i < parameters.length; i++) {
      let lo = parameters[i - 1]!,
        hi = parameters[i]!;
      const a = piecePoint(piece, lo),
        b = piecePoint(piece, hi);
      if (above(a) === above(b)) continue;
      const direction = above(b) ? 1 : -1;
      if (a.y > y === b.y > y) {
        // The lower vertex lies on the ray.
        crossings.push({ x: (above(a) ? b : a).x, direction });
        continue;
      }
      for (let iteration = 0; iteration < 60; iteration++) {
        const mid = (lo + hi) / 2;
        if (piecePoint(piece, mid).y > y === a.y > y) lo = mid;
        else hi = mid;
      }
      crossings.push({ x: piecePoint(piece, (lo + hi) / 2).x, direction });
    }
  }
  return crossings.sort((a, b) => a.x - b.x);
}

export function strictlyContains(
  boundaries: readonly (readonly PieceGeometry[])[],
  point: SketchPoint,
) {
  const pieces = boundaries.flat();
  if (pieces.some((piece) => pointOnPiece(piece, point))) return false;
  return boundaryCrossings(pieces, point.y).filter((x) => x > point.x).length % 2 === 1;
}

export function pointOnPiece(piece: PieceGeometry, point: SketchPoint) {
  const tolerance = modelCoordinateTolerance([point, piecePoint(piece, 0), piecePoint(piece, 1)]);
  if (piece.kind === "arc") {
    if (
      Math.abs(Math.hypot(point.x - piece.center.x, point.y - piece.center.y) - piece.radius) >
      tolerance
    )
      return false;
    const angle = Math.atan2(point.y - piece.center.y, point.x - piece.center.x);
    const travel =
      (((piece.sweep > 0 ? angle - piece.startAngle : piece.startAngle - angle) % (2 * Math.PI)) +
        2 * Math.PI) %
      (2 * Math.PI);
    return (
      travel <= Math.abs(piece.sweep) + tolerance / piece.radius ||
      2 * Math.PI - travel <= tolerance / piece.radius
    );
  }
  if (piece.kind === "line") {
    const dx = piece.end.x - piece.start.x,
      dy = piece.end.y - piece.start.y;
    const t = Math.max(
      0,
      Math.min(
        1,
        ((point.x - piece.start.x) * dx + (point.y - piece.start.y) * dy) /
          (dx ** 2 + dy ** 2 || 1),
      ),
    );
    const p = piecePoint(piece, t);
    return Math.hypot(p.x - point.x, p.y - point.y) <= tolerance;
  }
  // Pick the axis with the larger range, so horizontal cubics still classify.
  const x = cubicPowerCoefficients(piece, "x"),
    y = cubicPowerCoefficients(piece, "y");
  const coefficients =
    Math.max(...x.slice(1).map(Math.abs)) >= Math.max(...y.slice(1).map(Math.abs)) ? x : y;
  coefficients[0]! -= coefficients === x ? point.x : point.y;
  return [0, 1, ...boundedPolynomialRoots(coefficients, tolerance)].some((t) => {
    const p = piecePoint(piece, t);
    return Math.hypot(p.x - point.x, p.y - point.y) <= tolerance;
  });
}

/** Exact scanlines between distinct model-space vertical extrema find an interior interval. */
export function interiorSample(
  boundaries: readonly (readonly PieceGeometry[])[],
): SketchPoint | null {
  const pieces = boundaries.flat();
  const ys = [
    ...new Set(
      pieces.flatMap((piece) =>
        verticalCriticalParameters(piece).map((t) => piecePoint(piece, t).y),
      ),
    ),
  ].sort((a, b) => a - b);
  const tolerance = modelCoordinateTolerance(
    pieces.flatMap((piece) => [piecePoint(piece, 0), piecePoint(piece, 1)]),
  );
  let best: SketchPoint | null = null,
    width = 0;
  for (let i = 1; i < ys.length; i++) {
    // Shared contacts reconstruct to slightly different ordinates on each curve.
    // A scanline in that numerical gap can cross only one side of a pinch and
    // return a witness in another face. It is not a model-space interior interval.
    if (ys[i]! - ys[i - 1]! <= tolerance) continue;
    const y = (ys[i - 1]! + ys[i]!) / 2;
    const xs = boundaryCrossings(pieces, y);
    for (let j = 1; j < xs.length; j += 2) {
      const candidate = { x: (xs[j - 1]! + xs[j]!) / 2, y };
      if (xs[j]! - xs[j - 1]! > width && strictlyContains(boundaries, candidate)) {
        best = candidate;
        width = xs[j]! - xs[j - 1]!;
      }
    }
  }
  return best;
}
