import { LogoError } from "./errors";
import { distance, type Point } from "./outline";

/** What a circle must touch: another circle from outside or inside, a line, or a point. */
export type Touch =
  | { readonly kind: "circle"; readonly c: Point; readonly r: number; readonly inside: boolean }
  | { readonly kind: "line"; readonly p: Point; readonly n: Point }
  | { readonly kind: "point"; readonly p: Point };

/**
 * The circle that touches everything asked for. With a radius it needs two touches, without one
 * three. Several circles can fit; the one nearest to `near` is returned.
 */
export function touchingCircle(
  touches: readonly Touch[],
  radius: number | undefined,
  near: Point,
  where: string,
): { c: Point; r: number } {
  const wanted = radius === undefined ? 3 : 2;
  if (touches.length !== wanted)
    throw new LogoError(
      `${where}: a touching circle needs ${wanted} touches ${radius === undefined ? "without" : "with"} a radius, not ${touches.length}`,
    );
  const size = Math.max(
    1e-6,
    radius ?? 0,
    ...touches.map((touch) =>
      touch.kind === "circle"
        ? touch.r + distance(touch.c, near)
        : touch.kind === "point"
          ? distance(touch.p, near)
          : 0,
    ),
  );
  const error = (touch: Touch, [x, y, r]: readonly number[]) => {
    const p = { x: x!, y: y! };
    if (touch.kind === "point") return distance(p, touch.p) - r!;
    // The side of the line that `near` is on.
    if (touch.kind === "line") {
      const side = (q: Point) => (q.x - touch.p.x) * touch.n.x + (q.y - touch.p.y) * touch.n.y;
      return side(p) * (Math.sign(side(near)) || 1) - r!;
    }
    return distance(p, touch.c) - (touch.inside ? Math.abs(touch.r - r!) : touch.r + r!);
  };
  let best: { c: Point; r: number } | null = null;
  const directions = Array.from({ length: 12 }, (_, i) => (i / 12) * 2 * Math.PI);
  const starts = [
    near,
    ...[0.15, 0.5, 1].flatMap((reach) =>
      directions.map((angle) => ({
        x: near.x + reach * size * Math.cos(angle),
        y: near.y + reach * size * Math.sin(angle),
      })),
    ),
  ];
  for (const from of starts) {
    const found = newton(
      (v) => touches.map((touch) => error(touch, radius === undefined ? v : [...v, radius])),
      radius === undefined ? [from.x, from.y, size / 4] : [from.x, from.y],
      size,
    );
    if (!found) continue;
    const r = radius ?? found[2]!;
    if (r <= 0) continue;
    const c = { x: found[0]!, y: found[1]! };
    if (!best || distance(c, near) < distance(best.c, near) - 1e-9 * size) best = { c, r };
  }
  if (!best)
    throw new LogoError(
      `${where}: no circle touches all of these; change the radius, or "in" for "out"`,
    );
  return best;
}

function newton(
  f: (v: readonly number[]) => number[],
  initial: readonly number[],
  size: number,
): number[] | null {
  let v = [...initial];
  const n = v.length;
  for (let step = 0; step < 60; step += 1) {
    const value = f(v);
    if (value.every((e) => Math.abs(e) < 1e-12 * size)) return v;
    const h = 1e-7 * size;
    const columns = v.map((_, i) => {
      const moved = f(v.map((x, j) => (j === i ? x + h : x)));
      return moved.map((e, row) => (e - value[row]!) / h);
    });
    const matrix = value.map((e, row) => [...columns.map((column) => column[row]!), -e]);
    const delta = eliminate(matrix, n);
    if (!delta) return null;
    const length = Math.hypot(...delta);
    const k = length > size / 2 ? size / 2 / length : 1;
    v = v.map((x, i) => x + k * delta[i]!);
  }
  return f(v).every((e) => Math.abs(e) < 1e-9 * size) ? v : null;
}

function eliminate(m: number[][], n: number): number[] | null {
  for (let i = 0; i < n; i += 1) {
    let pivot = i;
    for (let row = i + 1; row < n; row += 1)
      if (Math.abs(m[row]![i]!) > Math.abs(m[pivot]![i]!)) pivot = row;
    if (Math.abs(m[pivot]![i]!) < 1e-9) return null;
    [m[i], m[pivot]] = [m[pivot]!, m[i]!];
    for (let row = 0; row < n; row += 1) {
      if (row === i) continue;
      const k = m[row]![i]! / m[i]![i]!;
      for (let column = i; column <= n; column += 1) m[row]![column]! -= k * m[i]![column]!;
    }
  }
  return m.slice(0, n).map((row, i) => row[n]! / row[i]!);
}
