import { importSupportedSvg } from "@lupinum/shape/export";
import { rebuildRegions } from "@lupinum/shape/geometry";
import { boundsOf, joinBounds, type Box } from "./bounds";
import { LogoError } from "./errors";
import {
  distance,
  end,
  moveLoop,
  pointAt,
  scaleAbout,
  shift,
  follow,
  start,
  tau,
  type Loop,
  type Piece,
  type Point,
} from "./outline";
import { readPath } from "./svgPath";

/** A part of a drawn outline, as the simplest exact shape that follows it. */
export type Traced =
  | { readonly kind: "line"; readonly a: Point; readonly b: Point; readonly off: number }
  | {
      readonly kind: "arc";
      readonly c: Point;
      readonly r: number;
      readonly from: number;
      readonly to: number;
      readonly off: number;
    }
  | { readonly kind: "curve"; readonly a: Point; readonly b: Point; readonly loop: Loop };

export type TracedPart = {
  readonly fill: string;
  readonly box: Box;
  readonly loops: readonly {
    readonly circle?: { readonly c: Point; readonly r: number };
    readonly edges: readonly Traced[];
  }[];
};
export type Trace = {
  readonly parts: readonly TracedPart[];
  readonly box: Box;
  readonly loops: readonly { readonly fill: string; readonly loops: readonly Loop[] }[];
};

/** Longer side of a traced mark; its centre sits at 0, 0. */
export const tracedSize = 100;

/**
 * The lines and circles in a drawn mark. Design files store circles as free curves, and often one
 * arc as several of them: neighbours that fit one circle within `tolerance` are read as one.
 */
export function traceSvg(svg: string, tolerance = 0.12): Trace {
  const imported = importSupportedSvg(svg);
  if (!imported.ok)
    throw new LogoError(
      `The SVG cannot be read: ${imported.losses
        .slice(0, 4)
        .map((loss) => loss.detail)
        .join("; ")}`,
    );
  const rebuilt = rebuildRegions(imported.sketch);
  const raw = rebuilt.regions.flatMap((region, i) => {
    const fill = imported.sketch.regions[i]?.fill;
    return region.d
      ? [
          {
            fill: typeof fill === "string" ? fill : "gradient",
            loops: readPath(region.d, "The SVG"),
          },
        ]
      : [];
  });
  const box = joinBounds(raw.flatMap(({ loops }) => loops.map(boundsOf)));
  if (!box) throw new LogoError("The SVG has no filled shape");
  const k = tracedSize / Math.max(box.maxX - box.minX, box.maxY - box.minY);
  const motion = follow(
    shift(-(box.minX + box.maxX) / 2, -(box.minY + box.maxY) / 2),
    scaleAbout({ x: 0, y: 0 }, k),
  );
  const loops = raw.map(({ fill, loops: own }) => ({
    fill,
    loops: own.map((loop) => moveLoop(loop, motion)),
  }));
  return {
    loops,
    box: joinBounds(loops.flatMap((part) => part.loops.map(boundsOf)))!,
    parts: loops.map((part) => ({
      fill: part.fill,
      box: joinBounds(part.loops.map(boundsOf))!,
      loops: part.loops.map((loop) => {
        if (loop.kind === "circle") return { circle: { c: loop.c, r: loop.r }, edges: [] };
        return readLoop(loop.pieces, tolerance);
      }),
    })),
  };
}

const steps = 12;
const pointsOf = (piece: Piece) =>
  Array.from({ length: steps + 1 }, (_, i) => pointAt(piece, i / steps));

function readLoop(pieces: readonly Piece[], tolerance: number) {
  const all = pieces.flatMap((piece) => pointsOf(piece).slice(1));
  const whole = fitCircle(all);
  if (whole && whole.off < tolerance) return { circle: { c: whole.c, r: whole.r }, edges: [] };
  // Start at a corner or a change of curve, so no edge is split by where the path begins.
  const first = pieces.findIndex((_, i) => !together(pieces.at(i - 1)!, pieces[i]!, tolerance));
  const ordered = [...pieces.slice(Math.max(0, first)), ...pieces.slice(0, Math.max(0, first))];
  const groups: Piece[][] = [];
  for (const piece of ordered) {
    const group = groups.at(-1);
    if (group && fitPieces([...group, piece], tolerance)) group.push(piece);
    else groups.push([piece]);
  }
  return {
    edges: groups.map(
      (group): Traced =>
        fitPieces(group, tolerance) ?? {
          kind: "curve",
          a: start(group[0]!),
          b: end(group.at(-1)!),
          loop: { kind: "pieces", pieces: group },
        },
    ),
  };
}

const together = (a: Piece, b: Piece, tolerance: number) => fitPieces([a, b], tolerance) !== null;

function fitPieces(group: readonly Piece[], tolerance: number): Traced | null {
  const points = group.flatMap((piece, i) => (i ? pointsOf(piece).slice(1) : pointsOf(piece)));
  const a = points[0]!;
  const b = points.at(-1)!;
  const length = distance(a, b);
  if (length > 1e-9) {
    const n = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
    const off = Math.max(...points.map((p) => Math.abs((p.x - a.x) * n.x + (p.y - a.y) * n.y)));
    if (off < tolerance * 0.5) return { kind: "line", a, b, off };
  }
  const circle = fitCircle(points);
  if (!circle || circle.off > tolerance || circle.r > 20 * tracedSize) return null;
  const angles = points.map((p) => Math.atan2(p.y - circle.c.y, p.x - circle.c.x));
  let total = 0;
  for (let i = 1; i < angles.length; i += 1) {
    let step = angles[i]! - angles[i - 1]!;
    if (step > Math.PI) step -= tau;
    if (step < -Math.PI) step += tau;
    total += step;
  }
  return { kind: "arc", ...circle, from: angles[0]!, to: angles[0]! + total };
}

/** Least-squares circle, and how far the points stray from it. */
export function fitCircle(points: readonly Point[]) {
  const n = points.length;
  const mx = points.reduce((sum, p) => sum + p.x, 0) / n;
  const my = points.reduce((sum, p) => sum + p.y, 0) / n;
  let suu = 0,
    svv = 0,
    suv = 0,
    suz = 0,
    svz = 0,
    sz = 0;
  for (const p of points) {
    const u = p.x - mx;
    const v = p.y - my;
    const z = u * u + v * v;
    suu += u * u;
    svv += v * v;
    suv += u * v;
    suz += u * z;
    svz += v * z;
    sz += z;
  }
  const det = 2 * (suu * svv - suv * suv);
  if (Math.abs(det) < 1e-12 * (suu + svv) ** 2) return null;
  const u = (suz * svv - svz * suv) / det;
  const v = (svz * suu - suz * suv) / det;
  const c = { x: mx + u, y: my + v };
  const r = Math.sqrt(u * u + v * v + sz / n);
  return { c, r, off: Math.max(...points.map((p) => Math.abs(distance(p, c) - r))) };
}

const n = (value: number) => String(Math.round(value * 100) / 100 || 0);
const at = (p: Point) => `[${n(p.x)}, ${n(p.y)}]`;
const deg = (angle: number) => Math.round((angle * 180) / Math.PI);

/** The trace in words an agent can turn into a description. */
export function describeTrace(trace: Trace, limit = 90): string {
  const { box } = trace;
  const lines = [
    `Scaled so the longer side is ${tracedSize}, centred at [0, 0], y down. Size ${n(box.maxX - box.minX)} x ${n(box.maxY - box.minY)}.`,
  ];
  let count = 0;
  const radii: number[] = [];
  for (const [i, part] of trace.parts.entries()) {
    const b = part.box;
    lines.push(
      `Part ${i + 1}, fill ${part.fill}, box [${n(b.minX)}, ${n(b.minY)}] to [${n(b.maxX)}, ${n(b.maxY)}]`,
    );
    for (const loop of part.loops) {
      if (loop.circle) {
        radii.push(loop.circle.r);
        lines.push(`  circle ${at(loop.circle.c)} r ${n(loop.circle.r)}`);
        continue;
      }
      lines.push(`  loop of ${loop.edges.length}`);
      for (const edge of loop.edges) {
        count += 1;
        if (count > limit) continue;
        if (edge.kind === "line") lines.push(`    line ${at(edge.a)} to ${at(edge.b)}`);
        else if (edge.kind === "arc") {
          radii.push(edge.r);
          lines.push(
            `    arc c ${at(edge.c)} r ${n(edge.r)}, ${deg(edge.from)}° to ${deg(edge.to)}°${edge.off > 0.05 ? `, off ${n(edge.off)}` : ""}`,
          );
        } else lines.push(`    free curve ${at(edge.a)} to ${at(edge.b)}`);
      }
    }
  }
  if (count > limit) lines.push(`${count - limit} more edges not listed`);
  if (radii.length > 1) {
    const sorted = [...radii].sort((a, b) => a - b);
    const families: number[][] = [];
    for (const r of sorted) {
      const family = families.at(-1);
      if (family && r / family[0]! < 1.03) family.push(r);
      else families.push([r]);
    }
    const mean = (f: number[]) => f.reduce((s, r) => s + r, 0) / f.length;
    const base = mean(families[0]!);
    lines.push(
      `Radii: ${families.map((f) => `${n(mean(f))}${f.length > 1 ? ` (${f.length}x)` : ""} = ${n(mean(f) / base)}`).join(", ")} of the smallest`,
    );
  }
  return lines.join("\n");
}
