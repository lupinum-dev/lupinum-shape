import { goldenPairs, goldenRatio, manySizes, ratioTier } from "@lupinum/shape/export";
import type { Logo } from "./build";
import {
  cross,
  distance,
  end,
  pointAt,
  sample,
  signedArea,
  start,
  tangent,
  type Loop,
  type Point,
} from "./outline";

/** 360 degrees divided by the golden ratio, as seeds sit in a sunflower. */
export const goldenAngle = 360 * (2 - goldenRatio);

/** Circles of the mark that follow each other round [0, 0] by the golden angle, or none. */
export function goldenSpiral(logo: Logo): UsedCircle[] {
  const circles = usedCircles(logo).filter(({ c, r }) => Math.hypot(c.x, c.y) > 0.5 * r);
  const turns = circles.slice(1).map(({ c }, i) => {
    const before = circles[i]!.c;
    const turn = ((Math.atan2(c.y, c.x) - Math.atan2(before.y, before.x)) * 180) / Math.PI;
    return Math.abs(((((turn + 180) % 360) + 360) % 360) - 180);
  });
  return turns.length > manySizes && turns.every((turn) => Math.abs(turn - goldenAngle) < 0.3)
    ? circles
    : [];
}

/** Close enough to an ideal ratio to say so to a client. */
export const isTrue = (value: number, ideal: number) =>
  ["exact", "tight"].includes(ratioTier(value, ideal) ?? "");

export type RadiusFamily = { readonly r: number; readonly names: readonly string[] };
/** Circles of the construction by size, smallest first; radii within 0.1 % are one size. */
export function radiusFamilies(logo: Logo): RadiusFamily[] {
  const found = usedCircles(logo).map((circle) => ({ r: circle.r, name: circle.name }));
  for (const { arc } of logo.roundings) found.push({ r: arc.r, name: "corner" });
  const families: { r: number; names: string[] }[] = [];
  for (const { r, name } of found.sort((a, b) => a.r - b.r)) {
    const last = families.at(-1);
    if (last && r / last.r < 1.001) last.names.push(name);
    else families.push({ r, names: [name] });
  }
  return families;
}

export function usedLoops(logo: Logo): ReadonlySet<string> {
  return new Set(
    logo.fills.flatMap((fill) =>
      fill.area.flatMap((clause) => [...clause.inside, ...clause.outside]),
    ),
  );
}

export type UsedCircle = {
  readonly id: string;
  readonly name: string;
  /** What the description calls it for people; internal names stay out of slides. */
  readonly label: string | null;
  readonly c: Point;
  readonly r: number;
};
/** The whole circles that shape the mark: cut into a fill, or run along by an outline. */
export function usedCircles(logo: Logo): UsedCircle[] {
  const used = usedLoops(logo);
  const along = new Set<string>();
  for (const shape of logo.shapes)
    if (
      shape.along &&
      (shape.loops.some(({ id }) => used.has(id)) || copied(logo, shape.name, used))
    )
      shape.along.forEach((name) => along.add(name));
  const named = logo.shapes.flatMap((shape) =>
    shape.kind === "area" || shape.kind === "text"
      ? []
      : shape.loops.flatMap(({ id, loop }) =>
          loop.kind === "circle" && (used.has(id) || along.has(shape.name))
            ? [{ id, name: shape.name, label: shape.label ?? null, c: loop.c, r: loop.r }]
            : [],
        ),
  );
  // The offset of a circle that is there itself is a gap or a stroke, not one more circle.
  const grown = new Set(
    logo.shapes.filter((shape) => shape.kind === "grow").map((shape) => shape.name),
  );
  const own = named.filter(
    (circle) =>
      !grown.has(circle.name) ||
      !named.some(
        (other) => !grown.has(other.name) && distance(other.c, circle.c) < 1e-3 * circle.r,
      ),
  );
  const all: UsedCircle[] = [
    ...own,
    ...logo.implied.map(({ id, from, c, r }) => ({
      id,
      name: from?.name ?? id,
      label: from?.label ?? null,
      c,
      r,
    })),
  ];
  // A mirrored circle that falls on itself is one circle.
  return all
    .sort((a, b) => Number(!a.label) - Number(!b.label))
    .filter(
      (circle, i) =>
        !all
          .slice(0, i)
          .some(
            (other) =>
              distance(other.c, circle.c) < 1e-3 * circle.r &&
              Math.abs(other.r / circle.r - 1) < 1e-3,
          ),
    );
}

export type Spacing = {
  readonly value: number;
  readonly gap: boolean;
  readonly names: readonly string[];
  /** Where to measure it: straight across, from edge to edge. */
  readonly a: Point;
  readonly b: Point;
};
/** Stroke widths and gaps the description sets, or that part concentric arcs, found in the outline. */
export function spacings(logo: Logo): Spacing[] {
  const { box } = logo;
  const size = Math.max(box.maxX - box.minX, box.maxY - box.minY);
  const middle = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
  const across = spans(
    logo.fills.flatMap((fill) => fill.outline),
    size,
  );
  const found: Spacing[] = [];
  const add = (value: number, label?: string) => {
    for (const gap of [false, true]) {
      const known = found.find(
        (entry) => entry.gap === gap && Math.abs(entry.value / value - 1) < 0.002,
      );
      if (known) {
        if (label && !known.names.includes(label))
          found[found.indexOf(known)] = { ...known, names: [...known.names, label] };
        continue;
      }
      // Level or upright near the middle reads best.
      const score = ({ a, b }: Span) =>
        distance({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, middle) / size +
        (Math.min(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) > 0.02 * value ? 0.25 : 0);
      const places = across.filter(
        (span) => span.ink !== gap && Math.abs(span.d / value - 1) < 0.006,
      );
      // One lucky place is no rule of the mark.
      if (places.length < 3) continue;
      const { a, b } = places.reduce((best, span) => (score(span) < score(best) ? span : best));
      // Curves are sampled as chords; a line that is all but level is meant level.
      const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const level = Math.abs(a.y - b.y) < 0.12 * value;
      const upright = Math.abs(a.x - b.x) < 0.12 * value;
      found.push({
        value,
        gap,
        names: label ? [label] : [],
        a: { x: upright ? m.x : a.x, y: level ? m.y : a.y },
        b: { x: upright ? m.x : b.x, y: level ? m.y : b.y },
      });
    }
  };
  for (const shape of logo.shapes) {
    const value = shape.kind === "grow" ? shape.by : shape.width;
    if (value && !(shape.from && shape.kind !== "grow")) add(Math.abs(value), shape.label);
  }
  const arcs = logo.fills.flatMap((fill) =>
    fill.outline.flatMap((loop) =>
      loop.kind === "circle"
        ? [{ c: loop.c, r: loop.r }]
        : loop.kind === "pieces"
          ? loop.pieces.flatMap((piece) => (piece.kind === "arc" ? [piece] : []))
          : [],
    ),
  );
  for (const arc of arcs)
    for (const other of arcs)
      if (other.r > arc.r * 1.002 && distance(other.c, arc.c) < 1e-3 * arc.r) add(other.r - arc.r);
  // Equal gaps are a rule of the mark however they were drawn: the same width in two places.
  const line = ({ a, b, d }: Span) => {
    const flip = b.x - a.x < -1e-6 * d || (Math.abs(b.x - a.x) <= 1e-6 * d && b.y < a.y) ? -1 : 1;
    const n = { x: ((b.x - a.x) / d) * flip, y: ((b.y - a.y) / d) * flip };
    return { n, at: ((a.x + b.x) / 2) * n.x + ((a.y + b.y) / 2) * n.y };
  };
  const gaps = across.filter((span) => !span.ink && span.d < 0.2 * size);
  const even: number[] = [];
  for (const span of gaps) {
    if (found.some((entry) => entry.gap && Math.abs(entry.value / span.d - 1) < 0.006)) continue;
    const own = line(span);
    const elsewhere = gaps.filter((other) => {
      if (Math.abs(other.d / span.d - 1) > 0.002) return false;
      const { n, at } = line(other);
      return Math.abs(cross(n, own.n)) > 0.1 || Math.abs(at - own.at) > span.d;
    });
    if (elsewhere.length >= 3) even.push(span.d);
  }
  // Many different widths that each come back are a pattern; naming them all explains nothing.
  const widths = even.filter((d, i) => even.findIndex((e) => Math.abs(e / d - 1) < 0.006) === i);
  if (widths.length < 3) for (const d of widths) add(d);
  return found.sort((a, b) => Number(a.gap) - Number(b.gap) || b.value - a.value);
}

/** Two sizes in a small whole ratio, best when they share a centre; for marks without a series. */
export function wholePair(logo: Logo): (Ratio & { readonly shared: boolean }) | null {
  const circles = usedCircles(logo);
  const size = Math.max(logo.box.maxX - logo.box.minX, logo.box.maxY - logo.box.minY);
  const pairs = circles.flatMap((small) =>
    circles.flatMap((large) => {
      const value = large.r / small.r;
      const whole = Math.round(value);
      const shared = distance(small.c, large.c) < 1e-3 * small.r;
      return whole > 1 && whole < (shared ? 7 : 3) && small.r > 0.05 * size && isTrue(value, whole)
        ? [
            {
              small: { r: small.r, names: [small.name] },
              large: { r: large.r, names: [large.name] },
              value: whole,
              off: 0,
              shared,
            },
          ]
        : [];
    }),
  );
  return pairs.sort((a, b) => Number(b.shared) - Number(a.shared) || a.value - b.value)[0] ?? null;
}

export type Ratio = {
  readonly small: RadiusFamily;
  readonly large: RadiusFamily;
  readonly value: number;
  readonly off: number;
};
const copied = (logo: Logo, name: string, used: ReadonlySet<string>): boolean =>
  logo.shapes.some(
    (shape) =>
      shape.from === name &&
      (shape.loops.some(({ id }) => used.has(id)) || copied(logo, shape.name, used)),
  );

const fibonacci = [1, 2, 3, 5, 8, 13, 21, 34, 55, 89];
/** The sizes as Fibonacci numbers of one unit, or null when they are not. */
export function fibonacciSizes(
  families: readonly RadiusFamily[],
): { unit: number; numbers: number[] } | null {
  if (families.length < 3) return null;
  for (const first of fibonacci.slice(0, 6)) {
    const unit = families[0]!.r / first;
    const numbers = families.map((family) => Math.round(family.r / unit));
    if (
      families.every((family, i) => numbers[i]! > 0 && isTrue(family.r / unit, numbers[i]!)) &&
      numbers.every((n) => fibonacci.includes(n))
    )
      return { unit, numbers };
  }
  return null;
}

export type Finding = { readonly text: string; readonly at?: Point };

/** Names the shapes whose edges run through a place. */
function where(logo: Logo, at: Point) {
  const near = logo.box.maxX - logo.box.minX + logo.box.maxY - logo.box.minY;
  const used = usedLoops(logo);
  const names = logo.shapes
    .filter((shape) =>
      shape.loops.some(
        ({ id, loop }) =>
          used.has(id) && sample(loop, 64).some((point) => distance(point, at) < near * 0.01),
      ),
    )
    .map((shape) => shape.name);
  return names.length ? ` (edges of ${names.slice(0, 4).join(", ")})` : "";
}

/** What a careful designer would check with a ruler. */
export function inspectLogo(logo: Logo): { lines: string[]; findings: Finding[] } {
  const { box } = logo;
  const w = box.maxX - box.minX;
  const h = box.maxY - box.minY;
  const size = Math.max(w, h);
  const lines = [
    `Mark ${show(w)} x ${show(h)}, from [${show(box.minX)}, ${show(box.minY)}] to [${show(box.maxX)}, ${show(box.maxY)}]`,
  ];
  const findings: Finding[] = [];
  const loops = logo.fills.flatMap((fill) => fill.outline);

  for (const loop of loops) {
    if (loop.kind !== "pieces") continue;
    loop.pieces.forEach((piece, i) => {
      const before = loop.pieces.at(i - 1)!;
      const a = tangent(before, 1);
      const b = tangent(piece, 0);
      const turn = Math.abs((Math.atan2(cross(a, b), a.x * b.x + a.y * b.y) * 180) / Math.PI);
      if (turn > 0.4 && turn < 9 && !(before.kind === "cubic" && piece.kind === "cubic"))
        findings.push({
          at: start(piece),
          text: `Almost smooth, ${show(turn)}° kink; make the curves tangent or the corner clear`,
        });
    });
  }

  for (const loop of loops) {
    if (loop.kind !== "pieces") continue;
    for (const piece of loop.pieces) {
      const length =
        piece.kind === "arc"
          ? piece.r * Math.abs(piece.to - piece.from)
          : distance(start(piece), end(piece));
      const rounding = logo.roundings.some(
        ({ arc }) => piece.kind === "arc" && distance(arc.c, piece.c) < 1e-6 * size,
      );
      // A small tip that joins smoothly on both sides is meant.
      const before = loop.pieces.at(loop.pieces.indexOf(piece) - 1)!;
      const after = loop.pieces[(loop.pieces.indexOf(piece) + 1) % loop.pieces.length]!;
      const smooth =
        Math.abs(cross(tangent(before, 1), tangent(piece, 0))) < 0.03 &&
        Math.abs(cross(tangent(piece, 1), tangent(after, 0))) < 0.03;
      // Below 1/2000 of the size it is rounding noise nobody sees.
      if (
        length < 0.02 * size &&
        length > 5e-4 * size &&
        !rounding &&
        !smooth &&
        piece.kind !== "cubic"
      )
        findings.push({
          at: start(piece),
          text: `Very short edge, ${show(length)} long; usually a leftover where shapes almost line up`,
        });
    }
  }

  // An offset turns round every sharp tip; seen from outside, that bites a hollow out of the
  // neighbour and can leave a stub there.
  for (const shape of logo.shapes) {
    if (
      shape.kind !== "grow" ||
      !shape.by ||
      !shape.loops.some(({ id }) => usedLoops(logo).has(id))
    )
      continue;
    const by = Math.abs(shape.by);
    for (const { loop } of shape.loops)
      for (const piece of loop.kind === "pieces" ? loop.pieces : [])
        if (
          piece.kind === "arc" &&
          Math.abs(piece.r - by) < 1e-6 * by &&
          Math.abs(piece.to - piece.from) > 2.4
        )
          findings.push({
            at: piece.c,
            text: `"${shape.name}" bends round a sharp tip of "${shape.from}" and bites a hollow into what lies beside it. For a joint give one part a round nose (circle r) and cut the other with the same circle, r + gap`,
          });
  }

  const thin = thinnest(loops, size);
  for (const [what, found] of [
    ["stroke", thin.ink],
    ["gap", thin.paper],
  ] as const) {
    if (!found) continue;
    if (found.d < size / 500) {
      findings.push({
        at: found.at,
        text:
          what === "stroke"
            ? `Paint runs out to nothing${where(logo, found.at)}: a sharp tip or a sliver; cut or round it if it must print small`
            : `Edges almost meet${where(logo, found.at)}; make them meet, or part them clearly`,
      });
      continue;
    }
    const pixels = (found.d / size) * 16;
    lines.push(
      `Thinnest ${what} ${show(found.d)} near [${show(found.at.x)}, ${show(found.at.y)}]: ${pixels.toFixed(1)} px at 16 px, 1 px at ${Math.ceil(size / found.d)} px`,
    );
    if (pixels < 0.8)
      findings.push({
        at: found.at,
        text: `The thinnest ${what}${where(logo, found.at)} is lost below ${Math.ceil(size / found.d)} px`,
      });
  }

  const middle = centroid(loops);
  const dx = (middle.x - (box.minX + w / 2)) / w;
  const dy = (middle.y - (box.minY + h / 2)) / h;
  if (Math.hypot(dx, dy) > 0.02)
    lines.push(
      `Visual weight sits ${percent(dx, "right", "left")}${percent(dy, "low", "high")}of the box centre`,
    );

  const families = radiusFamilies(logo);
  if (goldenSpiral(logo).length)
    lines.push(`Golden angle: each circle sits ${goldenAngle.toFixed(1)} degrees after the last`);
  if (families.length > manySizes) {
    const base = logo.unit ?? families[0]!.r;
    lines.push(
      `Radii: ${families.length} sizes from ${show(families[0]!.r / base)} to ${show(families.at(-1)!.r / base)}`,
    );
  } else if (families.length > 1) {
    const base = logo.unit ?? families[0]!.r;
    lines.push(
      `Radii in ${logo.unit ? `units of ${show(base)}` : "smallest radii"}: ${families.map((f) => `${show(f.r / base)} (${[...new Set(f.names)].slice(0, 4).join(", ")})`).join("; ")}`,
    );
    const nameOf = (r: number) => families.find((family) => family.r === r)!.names[0];
    const golden = goldenPairs(families.map(({ r }) => r)).map(({ small, large, off, tier }) => ({
      text: `${nameOf(large)} : ${nameOf(small)} = ${(large / small).toFixed(4)} (${(off * 100).toFixed(2)} % off)`,
      close: tier === "loose",
    }));
    for (const [close, label] of [
      [false, "Golden ratio"],
      [true, "Almost the golden ratio, so no slide claims it"],
    ] as const) {
      const found = golden.filter((pair) => pair.close === close).slice(0, 4);
      if (found.length) lines.push(`${label}: ${found.map(({ text }) => text).join("; ")}`);
    }
    const row = fibonacciSizes(families);
    if (row) lines.push(`Fibonacci sizes ${row.numbers.join(" : ")}`);
    for (let i = 1; i < families.length; i += 1) {
      const k = families[i]!.r / families[i - 1]!.r;
      if (k < 1.06)
        findings.push({
          text: `"${families[i - 1]!.names[0]}" and "${families[i]!.names[0]}" are almost the same size (${show((k - 1) * 100)} % apart); make them equal or clearly different`,
        });
    }
  }
  const solved = logo.shapes.filter((shape) => shape.kind === "tangent");
  if (solved.length)
    lines.push(
      `Solved: ${solved.map((shape) => `${shape.name} c [${show(shape.center!.x)}, ${show(shape.center!.y)}] r ${show(shape.r!)}`).join("; ")}`,
    );
  const edges = loops.reduce(
    (sum, loop) => sum + (loop.kind === "pieces" ? loop.pieces.length : 1),
    0,
  );
  lines.push(`Outline: ${loops.length} loop${loops.length === 1 ? "" : "s"}, ${edges} edges`);
  return { lines, findings };
}

export const show = (value: number) => String(Math.round(value * 100) / 100 || 0);
const percent = (share: number, more: string, less: string) =>
  Math.abs(share) < 0.01
    ? ""
    : `${Math.abs(Math.round(share * 100))} % ${share > 0 ? more : less} `;

/** Painted area of a fill, in model units squared. */
export const inkOf = (loops: readonly Loop[]) =>
  Math.abs(loops.reduce((sum, loop) => sum + signedArea(sample(loop, 16)), 0));

function centroid(loops: readonly Loop[]): Point {
  let area = 0;
  let x = 0;
  let y = 0;
  for (const loop of loops) {
    const points = sample(loop, 24);
    const own = signedArea(points);
    let cx = 0;
    let cy = 0;
    points.forEach((p, i) => {
      const q = points[(i + 1) % points.length]!;
      const k = p.x * q.y - q.x * p.y;
      cx += (p.x + q.x) * k;
      cy += (p.y + q.y) * k;
    });
    area += own;
    x += cx / 6;
    y += cy / 6;
  }
  return { x: x / area, y: y / area };
}

type Thin = { readonly d: number; readonly at: Point };
/**
 * The narrowest place of ink and of paper: from points on the outline straight across to the
 * facing edge. Edges that meet at a corner do not count, only edges that run beside each other.
 */
function thinnest(loops: readonly Loop[], size: number): { ink: Thin | null; paper: Thin | null } {
  let ink: Thin | null = null;
  let paper: Thin | null = null;
  for (const { ink: holds, d, a, b } of spans(loops, size)) {
    const found = { d, at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
    if (holds && (!ink || d < ink.d)) ink = found;
    if (!holds && (!paper || d < paper.d)) paper = found;
  }
  return { ink, paper };
}

/** Smallest size in pixels at which every stroke and gap is at least one pixel wide. */
export function clearFrom(logo: Logo): number | null {
  const { box } = logo;
  const size = Math.max(box.maxX - box.minX, box.maxY - box.minY);
  const { ink, paper } = thinnest(
    logo.fills.flatMap((fill) => fill.outline),
    size,
  );
  const least = Math.min(ink?.d ?? Infinity, paper?.d ?? Infinity);
  return least === Infinity || least < size / 500 ? null : Math.ceil(size / least);
}

type Span = { readonly ink: boolean; readonly d: number; readonly a: Point; readonly b: Point };
/** From every place on the outline straight across to the edge that faces it. */
function spans(loops: readonly Loop[], size: number): Span[] {
  const segments = loops.flatMap((loop) => {
    // Fine enough that a chord stays within a thousandth of the radius.
    const points = (
      loop.kind === "pieces"
        ? loop.pieces.flatMap((piece) => {
            const places =
              piece.kind === "line"
                ? 6
                : piece.kind === "arc"
                  ? Math.max(4, Math.ceil(Math.abs(piece.to - piece.from) * 12))
                  : 14;
            return Array.from({ length: places }, (_, i) => pointAt(piece, i / places));
          })
        : sample(loop)
    ).filter((p, i, all) => distance(p, all.at(i - 1)!) > 1e-6 * size);
    return points.map((a, i) => ({ a, b: points[(i + 1) % points.length]! }));
  });
  if (segments.length > 2600) return [];
  const inside = (p: Point) => {
    let count = false;
    for (const { a, b } of segments)
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
        count = !count;
    return count;
  };
  const found: Span[] = [];
  for (const s of segments) {
    const length = distance(s.a, s.b);
    const m = { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 };
    const n = { x: -(s.b.y - s.a.y) / length, y: (s.b.x - s.a.x) / length };
    for (const side of [1, -1]) {
      const v = { x: n.x * side, y: n.y * side };
      let best = Infinity;
      let facing = 0;
      for (const t of segments) {
        if (t === s) continue;
        const e = { x: t.b.x - t.a.x, y: t.b.y - t.a.y };
        const det = v.x * e.y - v.y * e.x;
        if (Math.abs(det) < 1e-12) continue;
        const to = { x: t.a.x - m.x, y: t.a.y - m.y };
        const d = (to.x * e.y - to.y * e.x) / det;
        const u = (to.x * v.y - to.y * v.x) / det;
        if (d > 1e-6 * size && u >= 0 && u <= 1 && d < best) {
          best = d;
          facing = Math.abs(det) / Math.hypot(e.x, e.y);
        }
      }
      if (best === Infinity || facing < 0.93) continue;
      const b = { x: m.x + v.x * best, y: m.y + v.y * best };
      found.push({ ink: inside({ x: (m.x + b.x) / 2, y: (m.y + b.y) / 2 }), d: best, a: m, b });
    }
  }
  return found;
}
