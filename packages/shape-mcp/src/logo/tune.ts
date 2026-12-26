import { buildLogo, type Logo } from "./build";
import { boundsOf, joinBounds } from "./bounds";
import { LogoError } from "./errors";
import {
  contains,
  distance,
  follow,
  moveLoop,
  sample,
  scaleAbout,
  shift,
  type Loop,
  type Motion,
  type Point,
} from "./outline";
import type { LogoSpec } from "./spec";
import type { Trace } from "./trace";

/**
 * Move the plain numbers in "let" until the outline lies on a reference. The structure stays the
 * agent's: which circles there are and how they touch. Damped least squares on the distance from
 * points of the reference outline to the logo's outline.
 */
export async function tuneToReference(
  spec: LogoSpec,
  trace: Trace,
  names: readonly string[] | undefined,
  budget = 20_000,
): Promise<{ spec: LogoSpec; before: number; after: number }> {
  const lets = spec.let ?? {};
  const free = (names ?? Object.keys(lets)).filter((name) => {
    if (!(name in lets)) throw new LogoError(`"let" has no "${name}" to tune`);
    return typeof lets[name] === "number";
  });
  if (!free.length) throw new LogoError('Tuning moves the plain numbers in "let"; there are none');
  const first = await buildLogo(spec);
  const targets = alignTo(first, trace);
  const size = Math.max(first.box.maxX - first.box.minX, first.box.maxY - first.box.minY);
  const at = (values: readonly number[]): LogoSpec => ({
    ...spec,
    let: { ...lets, ...Object.fromEntries(free.map((name, i) => [name, values[i]!])) },
  });
  const errors = async (values: readonly number[]) => {
    try {
      const logo = await buildLogo(at(values));
      return residuals(logo, targets);
    } catch (error) {
      if (error instanceof LogoError) return null;
      throw error;
    }
  };
  const cost = (e: readonly number[]) => e.reduce((sum, v) => sum + v * v, 0) / e.length;
  let values = free.map((name) => lets[name] as number);
  let current = (await errors(values))!;
  const before = Math.sqrt(cost(current));
  let damping = 1e-2;
  const end = performance.now() + budget;
  for (let round = 0; round < 40 && performance.now() < end; round += 1) {
    const columns: number[][] = [];
    for (let i = 0; i < values.length; i += 1) {
      const step = 2e-3 * size;
      const plus = await errors(values.map((v, j) => (j === i ? v + step : v)));
      const minus = await errors(values.map((v, j) => (j === i ? v - step : v)));
      const high = plus ?? current;
      const low = minus ?? current;
      const span = (plus ? step : 0) + (minus ? step : 0);
      columns.push(high.map((v, k) => (span ? (v - low[k]!) / span : 0)));
    }
    let better = false;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const delta = solve(columns, current, damping);
      const next = values.map((v, i) => v + delta[i]!);
      const e = await errors(next);
      if (e && cost(e) < cost(current) * (1 - 1e-5)) {
        better = cost(e) < cost(current) * (1 - 1e-3);
        values = next;
        current = e;
        damping = Math.max(1e-7, damping / 4);
        break;
      }
      damping *= 5;
    }
    if (!better) break;
  }
  const digits = Math.max(0, 4 - Math.floor(Math.log10(size)));
  return {
    spec: at(values.map((v) => Number(v.toFixed(digits)))),
    before,
    after: Math.sqrt(cost(current)),
  };
}

/** Moves the reference onto the logo, so that both can be laid over each other. */
export function placeReference(logo: Logo, trace: Trace): Motion {
  const box = logo.box;
  const k = Math.max(
    (box.maxX - box.minX) / (trace.box.maxX - trace.box.minX),
    (box.maxY - box.minY) / (trace.box.maxY - trace.box.minY),
  );
  // Drawn in the coordinates `measure` gives, the reference already lies in place.
  const same =
    Math.abs(k - 1) < 0.15 && Math.hypot(box.minX - trace.box.minX, box.minY - trace.box.minY) < 15;
  return same
    ? shift(0, 0)
    : follow(
        scaleAbout({ x: 0, y: 0 }, k),
        shift(
          (box.minX + box.maxX - (trace.box.minX + trace.box.maxX) * k) / 2,
          (box.minY + box.maxY - (trace.box.minY + trace.box.maxY) * k) / 2,
        ),
      );
}

function alignTo(logo: Logo, trace: Trace): Point[] {
  const motion = placeReference(logo, trace);
  const loops = trace.loops.flatMap((part) => part.loops.map((loop) => moveLoop(loop, motion)));
  const all = joinBounds(loops.map(boundsOf))!;
  const step = Math.max(all.maxX - all.minX, all.maxY - all.minY) / 60;
  return loops.flatMap((loop) => evenly(loop, step));
}

function evenly(loop: Loop, step: number): Point[] {
  const dense = sample(loop, 32);
  const result: Point[] = [];
  let left = 0;
  dense.forEach((a, i) => {
    const b = dense[(i + 1) % dense.length]!;
    const length = distance(a, b);
    while (left < length) {
      const t = left / length;
      result.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      left += step;
    }
    left -= length;
  });
  return result;
}

function residuals(logo: Logo, targets: readonly Point[]): number[] {
  const outlines = logo.fills.flatMap((fill) => fill.outline.map((loop) => sample(loop, 40)));
  return targets.map((p) => {
    let best = Infinity;
    let count = 0;
    for (const points of outlines) {
      if (contains(points, p)) count += 1;
      points.forEach((a, i) => {
        const b = points[(i + 1) % points.length]!;
        const ex = b.x - a.x;
        const ey = b.y - a.y;
        const length = ex * ex + ey * ey;
        const t = length
          ? Math.max(0, Math.min(1, ((p.x - a.x) * ex + (p.y - a.y) * ey) / length))
          : 0;
        const d = Math.hypot(p.x - a.x - ex * t, p.y - a.y - ey * t);
        if (d < best) best = d;
      });
    }
    return count % 2 ? best : -best;
  });
}

function solve(columns: readonly number[][], e: readonly number[], damping: number): number[] {
  const n = columns.length;
  const m = columns.map((a, i) => [
    ...columns.map((b, j) => {
      let sum = 0;
      for (let k = 0; k < e.length; k += 1) sum += a[k]! * b[k]!;
      return i === j ? sum * (1 + damping) + 1e-9 : sum;
    }),
    -a.reduce((sum, v, k) => sum + v * e[k]!, 0),
  ]);
  for (let i = 0; i < n; i += 1) {
    let pivot = i;
    for (let row = i + 1; row < n; row += 1)
      if (Math.abs(m[row]![i]!) > Math.abs(m[pivot]![i]!)) pivot = row;
    [m[i], m[pivot]] = [m[pivot]!, m[i]!];
    for (let row = 0; row < n; row += 1) {
      if (row === i || !m[i]![i]) continue;
      const k = m[row]![i]! / m[i]![i]!;
      for (let column = i; column <= n; column += 1) m[row]![column]! -= k * m[i]![column]!;
    }
  }
  return m.map((row, i) => (row[i] ? row[n]! / row[i]! : 0));
}
