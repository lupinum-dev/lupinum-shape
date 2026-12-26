import { filledPieces } from "../analysis/outline";
import { piecePoint, type PieceGeometry } from "../geometry/arrangementGeometry";
import type { ShapeDocument } from "../model/shapeDocument";

/**
 * How far the filled outline of a mark moved between two drawings: the largest distance from a
 * point on either outline to the other outline. This is what a viewer sees change; a share of
 * the area is not, because a thin ring loses area fast while its edge barely moves.
 */
export type Outline = { readonly points: readonly Point[]; readonly segments: readonly Chord[] };

type Point = { readonly x: number; readonly y: number };
type Chord = { readonly a: Point; readonly b: Point };

/** Arcs and curves become chords this fine: well under the tight tolerance on any mark. */
const arcStep = Math.PI / 128;
const curveSteps = 48;

export function outlineOf(document: ShapeDocument): Outline {
  const segments = filledPieces(document).flatMap((piece) =>
    piece.loops.flatMap((loop) => loop.flatMap(chords)),
  );
  return { points: segments.map((segment) => segment.a), segments };
}

/**
 * The outline shift, or the first shift found above `limit` (then at least that much): enough to
 * decide whether a change is safe and to say by how much it is not.
 */
export function outlineShift(before: Outline, after: Outline, limit: number) {
  return Math.max(oneWay(after.points, before, limit), oneWay(before.points, after, limit));
}

function oneWay(points: readonly Point[], target: Outline, limit: number) {
  if (!points.length || !target.segments.length)
    return points.length || target.segments.length ? Infinity : 0;
  // At least the limit, so the 3 × 3 cells around a point hold every segment within it; at least
  // 1 % of the outline, so one long slanted line does not fill thousands of cells.
  const xs = target.points.map((point) => point.x);
  const ys = target.points.map((point) => point.y);
  const size = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const cell = Math.max(limit, size / 100, 1e-9);
  const grid = new Map<string, Chord[]>();
  for (const segment of target.segments) {
    const [x0, x1] = [segment.a.x, segment.b.x].sort((p, q) => p - q);
    const [y0, y1] = [segment.a.y, segment.b.y].sort((p, q) => p - q);
    for (let i = Math.floor(x0! / cell); i <= Math.floor(x1! / cell); i += 1)
      for (let j = Math.floor(y0! / cell); j <= Math.floor(y1! / cell); j += 1) {
        const key = `${i},${j}`;
        const bucket = grid.get(key);
        if (bucket) bucket.push(segment);
        else grid.set(key, [segment]);
      }
  }
  let largest = 0;
  for (const point of points) {
    const i = Math.floor(point.x / cell);
    const j = Math.floor(point.y / cell);
    let nearest = Infinity;
    for (let di = -1; di <= 1; di += 1)
      for (let dj = -1; dj <= 1; dj += 1)
        for (const segment of grid.get(`${i + di},${j + dj}`) ?? [])
          nearest = Math.min(nearest, distanceToSegment(point, segment));
    if (nearest <= limit) {
      largest = Math.max(largest, nearest);
      continue;
    }
    // Beyond the limit: measure this point against the whole outline and stop.
    for (const segment of target.segments)
      nearest = Math.min(nearest, distanceToSegment(point, segment));
    return Math.max(largest, nearest);
  }
  return largest;
}

function chords(piece: PieceGeometry): Chord[] {
  const steps =
    piece.kind === "line"
      ? 1
      : piece.kind === "arc"
        ? Math.max(1, Math.ceil(Math.abs(piece.sweep) / arcStep))
        : curveSteps;
  const points = Array.from({ length: steps + 1 }, (_, index) => piecePoint(piece, index / steps));
  return points.slice(1).map((b, index) => ({ a: points[index]!, b }));
}

function distanceToSegment(point: Point, { a, b }: Chord) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t =
    length > 0
      ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length))
      : 0;
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
}
