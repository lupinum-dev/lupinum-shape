import { end, onCircle, pointAt, start, type Loop, type Piece, type Point } from "./outline";

export type Box = {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
};

export function boxOf(points: readonly Point[]): Box {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
  };
}

export function joinBounds(boxes: readonly (Box | null)[]): Box | null {
  const real = boxes.filter((box) => box !== null);
  if (!real.length) return null;
  return {
    minX: Math.min(...real.map((box) => box.minX)),
    minY: Math.min(...real.map((box) => box.minY)),
    maxX: Math.max(...real.map((box) => box.maxX)),
    maxY: Math.max(...real.map((box) => box.maxY)),
  };
}

export function boundsOf(loop: Loop): Box {
  if (loop.kind === "pieces") return boxOf(loop.pieces.flatMap(extremes));
  const { c, r } = loop;
  return { minX: c.x - r, minY: c.y - r, maxX: c.x + r, maxY: c.y + r };
}

function extremes(piece: Piece): Point[] {
  const ends = [start(piece), end(piece)];
  if (piece.kind === "line") return ends;
  if (piece.kind === "arc") {
    const low = Math.min(piece.from, piece.to);
    const high = Math.max(piece.from, piece.to);
    const quarter = Math.PI / 2;
    for (let k = Math.ceil(low / quarter); k * quarter <= high; k += 1)
      ends.push(onCircle(piece.c, piece.r, k * quarter));
    return ends;
  }
  for (const axis of ["x", "y"] as const) {
    const [p0, p1, p2, p3] = [piece.a[axis], piece.c1[axis], piece.c2[axis], piece.b[axis]];
    const a = -p0 + 3 * p1 - 3 * p2 + p3;
    const b = 2 * (p0 - 2 * p1 + p2);
    const c = p1 - p0;
    const roots =
      Math.abs(a) < 1e-12
        ? Math.abs(b) < 1e-12
          ? []
          : [-c / b]
        : [1, -1].map((sign) => (-b + sign * Math.sqrt(b * b - 4 * a * c)) / (2 * a));
    for (const t of roots) if (t > 0 && t < 1) ends.push(pointAt(piece, t));
  }
  return ends;
}
