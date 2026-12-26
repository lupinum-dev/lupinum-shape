import {
  add,
  distance,
  end,
  pointAt,
  start,
  sub,
  tangent,
  times,
  cross,
  dot,
  type Loop,
  type Piece,
  type Point,
} from "./outline";

/**
 * Letters may be drawn from strokes that overlap, even within one outline; font renderers hide
 * that. The engine paints even-odd, so an overlap would become a hole. This cuts the outlines
 * where they cross and keeps only the edges between paint and no paint. The same holds for a line
 * that runs over itself. `unit` is the size of a detail that does not matter: 1 in font units.
 */
export function untangle(loops: readonly Loop[], unit = 1): readonly Loop[] {
  const edges = loops.flatMap((loop) => (loop.kind === "pieces" ? loop.pieces : []));
  const cuts = edges.map((): number[] => []);
  const boxes = edges.map(boxOf);
  edges.forEach((a, i) => {
    for (let j = i + 1; j < edges.length; j += 1) {
      if (!touch(boxes[i]!, boxes[j]!)) continue;
      for (const [t, u] of meetings(a, edges[j]!, unit)) {
        if (inner(t)) cuts[i]!.push(t);
        if (inner(u)) cuts[j]!.push(u);
      }
    }
  });
  if (cuts.every((list) => !list.length)) return loops;

  const outline = edges.flatMap((edge) => polyline(edge));
  const kept: Piece[] = [];
  edges.forEach((edge, i) => {
    const at = [0, ...cuts[i]!.sort((a, b) => a - b), 1];
    for (let k = 0; k + 1 < at.length; k += 1) {
      if (at[k + 1]! - at[k]! < 1e-5) continue;
      const part = between(edge, at[k]!, at[k + 1]!);
      const middle = pointAt(part, 0.5);
      const along = sub(pointAt(part, 0.51), pointAt(part, 0.49));
      // Close beside the piece: where outlines meet at a flat angle, the paint between is thin.
      const side = times(
        { x: -along.y, y: along.x },
        (0.02 * unit) / (Math.hypot(along.x, along.y) || 1),
      );
      const painted = (p: Point) => winding(outline, p) !== 0;
      if (painted(add(middle, side)) === painted(sub(middle, side))) continue;
      const twin = kept.some(
        (other) =>
          distance(start(other), start(part)) < 0.05 * unit &&
          distance(end(other), end(part)) < 0.05 * unit &&
          distance(pointAt(other, 0.5), middle) < 0.05 * unit,
      );
      if (!twin) kept.push(part);
    }
  });
  return chained(kept, unit) ?? loops;
}

function chained(edges: Piece[], unit: number): Loop[] | null {
  const left = [...edges];
  const loops: Loop[] = [];
  while (left.length) {
    const pieces: Piece[] = [left.shift()!];
    while (distance(end(pieces.at(-1)!), start(pieces[0]!)) > 0.05 * unit) {
      const last = pieces.at(-1)!;
      const next = left
        .filter((edge) => distance(start(edge), end(last)) < 0.05 * unit)
        // Where outlines touch, the straightest way on keeps each of them whole.
        .sort(
          (a, b) => dot(tangent(b, 0), tangent(last, 1)) - dot(tangent(a, 0), tangent(last, 1)),
        )[0];
      if (!next) return null;
      left.splice(left.indexOf(next), 1);
      pieces.push(next.kind === "arc" ? next : { ...next, a: end(last) });
    }
    const first = start(pieces[0]!);
    const last = pieces.pop()!;
    pieces.push(last.kind === "arc" ? last : { ...last, b: first });
    loops.push({ kind: "pieces", pieces });
  }
  return loops;
}

const inner = (t: number) => t > 1e-5 && t < 1 - 1e-5;

/** Parameters of the places where two edges cross or lie on each other. */
function meetings(a: Piece, b: Piece, unit: number): [number, number][] {
  if (a.kind === "line" && b.kind === "line") {
    const u = sub(a.b, a.a);
    const v = sub(b.b, b.a);
    const d = cross(u, v);
    if (Math.abs(d) > 1e-9 * dot(u, u) ** 0.5 * dot(v, v) ** 0.5) {
      const t = cross(sub(b.a, a.a), v) / d;
      const s = cross(sub(b.a, a.a), u) / d;
      return t > -1e-9 && t < 1 + 1e-9 && s > -1e-9 && s < 1 + 1e-9 ? [[t, s]] : [];
    }
    if (Math.abs(cross(sub(b.a, a.a), u)) > 0.01 * unit * dot(u, u) ** 0.5) return [];
    const onA = (p: Point) => dot(sub(p, a.a), u) / dot(u, u);
    const onB = (p: Point) => dot(sub(p, b.a), v) / dot(v, v);
    return [
      [onA(b.a), 0],
      [onA(b.b), 0],
      [0, onB(a.a)],
      [0, onB(a.b)],
    ];
  }
  const found: [number, number][] = [];
  const visit = (t0: number, t1: number, u0: number, u1: number, depth: number) => {
    if (found.length > 12) return;
    if (!touch(boxOf(between(a, t0, t1)), boxOf(between(b, u0, u1)))) return;
    if (depth === 0) {
      const hit = refine(a, b, (t0 + t1) / 2, (u0 + u1) / 2, unit);
      if (hit && !found.some(([t, u]) => Math.abs(t - hit[0]) + Math.abs(u - hit[1]) < 1e-4))
        found.push(hit);
      return;
    }
    const t = (t0 + t1) / 2;
    const u = (u0 + u1) / 2;
    visit(t0, t, u0, u, depth - 1);
    visit(t0, t, u, u1, depth - 1);
    visit(t, t1, u0, u, depth - 1);
    visit(t, t1, u, u1, depth - 1);
  };
  visit(0, 1, 0, 1, 7);
  return found;
}

function refine(a: Piece, b: Piece, t: number, u: number, unit: number): [number, number] | null {
  const slope = (edge: Piece, at: number) =>
    times(sub(pointAt(edge, at + 1e-4), pointAt(edge, at - 1e-4)), 5000);
  for (let i = 0; i < 12; i += 1) {
    const gap = sub(pointAt(b, u), pointAt(a, t));
    if (Math.hypot(gap.x, gap.y) < 1e-7) break;
    const da = slope(a, t);
    const db = slope(b, u);
    const d = cross(da, db);
    if (Math.abs(d) < 1e-9) return null;
    t += cross(gap, db) / d;
    u += cross(gap, da) / d;
  }
  const near = distance(pointAt(a, t), pointAt(b, u)) < 1e-3 * unit;
  return near && t > -1e-6 && t < 1 + 1e-6 && u > -1e-6 && u < 1 + 1e-6 ? [t, u] : null;
}

function between(edge: Piece, from: number, to: number): Piece {
  if (edge.kind === "arc") {
    const at = (t: number) => edge.from + (edge.to - edge.from) * t;
    return { ...edge, from: at(from), to: at(to) };
  }
  const a = pointAt(edge, from);
  const b = pointAt(edge, to);
  if (edge.kind === "line") return { kind: "line", a, b };
  const third = (to - from) / 3;
  const slope = (t: number): Point => {
    const s = 1 - t;
    return add(
      add(times(sub(edge.c1, edge.a), 3 * s * s), times(sub(edge.c2, edge.c1), 6 * s * t)),
      times(sub(edge.b, edge.c2), 3 * t * t),
    );
  };
  return {
    kind: "cubic",
    a,
    c1: add(a, times(slope(from), third)),
    c2: sub(b, times(slope(to), third)),
    b,
  };
}

type Extent = readonly [number, number, number, number];
function boxOf(edge: Piece): Extent {
  if (edge.kind === "arc") {
    const ends = [start(edge), pointAt(edge, 0.5), end(edge)];
    // An arc bulges past the chords between these points by no more than this.
    const bulge = edge.r * (1 - Math.cos(Math.min(Math.PI, Math.abs(edge.to - edge.from) / 4)));
    const xs = ends.map((p) => p.x);
    const ys = ends.map((p) => p.y);
    return [
      Math.min(...xs) - bulge,
      Math.min(...ys) - bulge,
      Math.max(...xs) + bulge,
      Math.max(...ys) + bulge,
    ];
  }
  const points = edge.kind === "line" ? [edge.a, edge.b] : [edge.a, edge.c1, edge.c2, edge.b];
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
const touch = (a: Extent, b: Extent) =>
  a[0] <= b[2] + 1e-6 && b[0] <= a[2] + 1e-6 && a[1] <= b[3] + 1e-6 && b[1] <= a[3] + 1e-6;

function polyline(edge: Piece): [Point, Point][] {
  const steps = edge.kind === "line" ? 1 : 512;
  return Array.from({ length: steps }, (_, i) => [
    pointAt(edge, i / steps),
    pointAt(edge, (i + 1) / steps),
  ]);
}

function winding(outline: readonly (readonly [Point, Point])[], p: Point) {
  let count = 0;
  for (const [a, b] of outline) {
    if (a.y <= p.y === b.y <= p.y) continue;
    if (a.x + ((p.y - a.y) / (b.y - a.y)) * (b.x - a.x) > p.x) count += b.y > a.y ? 1 : -1;
  }
  return count;
}
