import type { ResolvedSketchEntity } from "../model/entity";
import type { SketchPoint } from "../model/point";
import { piecePoint, sourcePiece, type PieceGeometry } from "./arrangementGeometry";
import { cubicPowerCoefficients } from "./curveIntersections";
import { boundedPolynomialRoots } from "./polynomialRoots";
import { distance } from "./vector";

/** The shortest distance from a point to the drawn entity. */
export function distanceToResolvedEntity(point: SketchPoint, entity: ResolvedSketchEntity) {
  return entity.kind === "ellipse"
    ? distanceToEllipse(point, entity)
    : distanceToPiece(point, sourcePiece(entity, 0, 1));
}

export function distanceToPiece(point: SketchPoint, piece: PieceGeometry): number {
  if (piece.kind === "line") return distanceToSegment(point, piece.start, piece.end);
  const ends = Math.min(
    distance(point, piecePoint(piece, 0)),
    distance(point, piecePoint(piece, 1)),
  );
  if (piece.kind === "arc") {
    const angle = Math.atan2(point.y - piece.center.y, point.x - piece.center.x);
    return angleOnSweep(angle, piece.startAngle, piece.sweep)
      ? Math.abs(distance(point, piece.center) - piece.radius)
      : ends;
  }
  // The nearest point of a cubic is an end or where the line to the point meets it at a right
  // angle: (B(t) - p) · B'(t) = 0, a polynomial of degree 5.
  const product = [0, 0, 0, 0, 0, 0];
  for (const axis of ["x", "y"] as const) {
    const curve = cubicPowerCoefficients(piece, axis);
    curve[0]! -= point[axis];
    for (let i = 0; i < 4; i += 1)
      for (let j = 1; j < 4; j += 1) product[i + j - 1]! += curve[i]! * j * curve[j]!;
  }
  return Math.min(
    ends,
    ...boundedPolynomialRoots(product).map((t) => distance(point, piecePoint(piece, t))),
  );
}

export function distanceToSegment(point: SketchPoint, start: SketchPoint, end: SketchPoint) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return distance(point, start);
  const t = Math.max(
    0,
    Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared),
  );
  return distance(point, { x: start.x + dx * t, y: start.y + dy * t });
}

/** Whether an angle lies on a signed sweep. */
export function angleOnSweep(angle: number, start: number, sweep: number): boolean {
  const turn = 2 * Math.PI;
  if (Math.abs(sweep) >= turn - 1e-9) return true;
  const travel = ((((Math.sign(sweep) || 1) * (angle - start)) % turn) + turn) % turn;
  return travel <= Math.abs(sweep) + 1e-12;
}

/**
 * In the quarter that holds the point, the nearest point of an ellipse is
 * (a²x / (t + a²), b²y / (t + b²)) for the one t that puts it on the ellipse; t only falls,
 * so halving finds it.
 */
function distanceToEllipse(
  point: SketchPoint,
  ellipse: Extract<ResolvedSketchEntity, { kind: "ellipse" }>,
): number {
  let [a, b] = [ellipse.radiusX, ellipse.radiusY];
  let [x, y] = [Math.abs(point.x - ellipse.center.x), Math.abs(point.y - ellipse.center.y)];
  if (a < b) [a, b, x, y] = [b, a, y, x];
  if (y === 0) {
    const reach = (a * a - b * b) / a;
    if (x >= reach) return Math.abs(x - a);
    const cosine = x / reach;
    return Math.hypot(a * cosine - x, b * Math.sqrt(1 - cosine * cosine));
  }
  const onEllipse = (t: number) => ((a * x) / (t + a * a)) ** 2 + ((b * y) / (t + b * b)) ** 2 - 1;
  let low = -b * b + b * y;
  let high = -b * b + Math.hypot(a * x, b * y);
  for (let step = 0; step < 100 && high > low; step += 1) {
    const middle = (low + high) / 2;
    if (middle === low || middle === high) break;
    if (onEllipse(middle) > 0) low = middle;
    else high = middle;
  }
  const t = (low + high) / 2;
  return Math.hypot((a * a * x) / (t + a * a) - x, (b * b * y) / (t + b * b) - y);
}
