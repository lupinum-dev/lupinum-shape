import { cubicBezierPoint } from "../geometry/transforms";

type Point = { readonly x: number; readonly y: number };
type Cubic = {
  readonly start: Point;
  readonly control1: Point;
  readonly control2: Point;
  readonly end: Point;
};

export type CurveFit =
  | { readonly kind: "line"; readonly deviation: number }
  | {
      readonly kind: "arc";
      readonly center: Point;
      readonly radius: number;
      readonly sweepDirection: "positive" | "negative";
      readonly deviation: number;
    };

const samples = 33;

/**
 * The simplest exact shape a cubic curve is close to: a straight line, or an arc through its two
 * ends. The arc's centre lies on the perpendicular bisector of the chord, so both ends stay
 * exactly on the circle and nothing else has to move. `deviation` is the largest distance from the
 * curve to the fitted shape; the caller decides whether that is close enough.
 */
export function fitCurve(curve: Cubic): CurveFit {
  const points = Array.from({ length: samples }, (_, index) =>
    cubicBezierPoint(curve, index / (samples - 1)),
  );
  const chord = { x: curve.end.x - curve.start.x, y: curve.end.y - curve.start.y };
  const length = Math.hypot(chord.x, chord.y);
  if (length === 0) return { kind: "line", deviation: Infinity };
  const normal = { x: -chord.y / length, y: chord.x / length };
  const lineDeviation = Math.max(
    ...points.map((point) =>
      Math.abs((point.x - curve.start.x) * normal.x + (point.y - curve.start.y) * normal.y),
    ),
  );
  const middle = { x: (curve.start.x + curve.end.x) / 2, y: (curve.start.y + curve.end.y) / 2 };
  const centerAt = (t: number) => ({ x: middle.x + normal.x * t, y: middle.y + normal.y * t });
  const error = (t: number) => {
    const center = centerAt(t);
    const radius = Math.hypot(curve.start.x - center.x, curve.start.y - center.y);
    return Math.max(
      ...points.map((point) =>
        Math.abs(Math.hypot(point.x - center.x, point.y - center.y) - radius),
      ),
    );
  };
  // The circle through both ends and the curve's middle: design tools place a cubic quarter
  // circle so that its middle lies on the circle, so this is the circle the designer drew.
  const mid = points[(samples - 1) / 2]!;
  const bulge = (mid.x - middle.x) * normal.x + (mid.y - middle.y) * normal.y;
  if (Math.abs(bulge) < 1e-12 * length) return { kind: "line", deviation: lineDeviation };
  const t = (bulge * bulge - (length / 2) ** 2) / (2 * bulge);
  const center = centerAt(t);
  const radius = Math.hypot(curve.start.x - center.x, curve.start.y - center.y);
  // The arc runs from start to end through the curve's middle.
  const angle = (point: Point) => Math.atan2(point.y - center.y, point.x - center.x);
  const travel = (from: number, to: number) =>
    (((to - from) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const positive =
    travel(angle(curve.start), angle(mid)) < travel(angle(curve.start), angle(curve.end));
  const arc: CurveFit = {
    kind: "arc",
    center,
    radius,
    sweepDirection: positive ? "positive" : "negative",
    deviation: error(t),
  };
  return lineDeviation <= arc.deviation ? { kind: "line", deviation: lineDeviation } : arc;
}
