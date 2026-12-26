import { LogoError } from "./errors";

/** Closed outlines of exact pieces. Angles are radians; y runs down, as in SVG. */
export type Point = { readonly x: number; readonly y: number };
export type Line = { readonly kind: "line"; readonly a: Point; readonly b: Point };
/** From angle `from` to angle `to`; the sign of `to - from` is the direction. */
export type Arc = {
  readonly kind: "arc";
  readonly c: Point;
  readonly r: number;
  readonly from: number;
  readonly to: number;
};
export type Cubic = {
  readonly kind: "cubic";
  readonly a: Point;
  readonly c1: Point;
  readonly c2: Point;
  readonly b: Point;
};
export type Piece = Line | Arc | Cubic;
export type Loop =
  | { readonly kind: "circle"; readonly c: Point; readonly r: number }
  | { readonly kind: "pieces"; readonly pieces: readonly Piece[] };

export const tau = 2 * Math.PI;
const tiny = 1e-7;

export const add = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
export const times = (a: Point, k: number): Point => ({ x: a.x * k, y: a.y * k });
export const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;
export const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x;
export const length = (a: Point) => Math.hypot(a.x, a.y);
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
export const unit = (a: Point): Point => times(a, 1 / (length(a) || 1));
export const onCircle = (c: Point, r: number, angle: number): Point => ({
  x: c.x + r * Math.cos(angle),
  y: c.y + r * Math.sin(angle),
});

export function start(piece: Piece): Point {
  return piece.kind === "arc" ? onCircle(piece.c, piece.r, piece.from) : piece.a;
}
export function end(piece: Piece): Point {
  return piece.kind === "arc" ? onCircle(piece.c, piece.r, piece.to) : piece.b;
}
/** Direction of travel at the start (0) or the end (1). */
export function tangent(piece: Piece, at: 0 | 1): Point {
  if (piece.kind === "line") return unit(sub(piece.b, piece.a));
  if (piece.kind === "arc") {
    const angle = at === 0 ? piece.from : piece.to;
    const way = Math.sign(piece.to - piece.from) || 1;
    return { x: -Math.sin(angle) * way, y: Math.cos(angle) * way };
  }
  const steps =
    at === 0
      ? [sub(piece.c1, piece.a), sub(piece.c2, piece.a), sub(piece.b, piece.a)]
      : [sub(piece.b, piece.c2), sub(piece.b, piece.c1), sub(piece.b, piece.a)];
  return unit(steps.find((step) => length(step) > tiny) ?? steps[2]!);
}

export function pointAt(piece: Piece, t: number): Point {
  if (piece.kind === "line") return add(piece.a, times(sub(piece.b, piece.a), t));
  if (piece.kind === "arc")
    return onCircle(piece.c, piece.r, piece.from + (piece.to - piece.from) * t);
  const s = 1 - t;
  const w = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
  return {
    x: w[0]! * piece.a.x + w[1]! * piece.c1.x + w[2]! * piece.c2.x + w[3]! * piece.b.x,
    y: w[0]! * piece.a.y + w[1]! * piece.c1.y + w[2]! * piece.c2.y + w[3]! * piece.b.y,
  };
}

export function sample(loop: Loop, steps = 24): Point[] {
  if (loop.kind === "circle")
    return Array.from({ length: 96 }, (_, i) => onCircle(loop.c, loop.r, (i / 96) * tau));
  return loop.pieces.flatMap((piece) =>
    piece.kind === "line"
      ? [piece.a]
      : Array.from({ length: steps }, (_, i) => pointAt(piece, i / steps)),
  );
}

export function signedArea(points: readonly Point[]) {
  return points.reduce((sum, p, i) => sum + cross(p, points[(i + 1) % points.length]!), 0) / 2;
}

export function contains(points: readonly Point[], p: Point) {
  let inside = false;
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
      inside = !inside;
  });
  return inside;
}

// ---- building -------------------------------------------------------------------------------

/** A closed polygon; a corner with a radius becomes an arc tangent to both sides. */
export function polygon(
  corners: readonly { readonly p: Point; readonly r?: number }[],
  where: string,
): Loop {
  return { kind: "pieces", pieces: chain(corners, true, where) };
}

/** The pieces of a polyline with rounded corners, open or closed. */
export function chain(
  corners: readonly { readonly p: Point; readonly r?: number }[],
  closed: boolean,
  where: string,
): Piece[] {
  const n = corners.length;
  if (n < (closed ? 3 : 2)) throw new LogoError(`${where}: needs ${closed ? 3 : 2} or more points`);
  const cuts = corners.map(({ p, r = 0 }, i) => {
    if (r <= tiny || (!closed && (i === 0 || i === n - 1))) return null;
    const before = corners[(i - 1 + n) % n]!.p;
    const after = corners[(i + 1) % n]!.p;
    const u = unit(sub(before, p));
    const v = unit(sub(after, p));
    // A point on a straight stretch is no corner. The angle itself is too coarse this close to 180°.
    if (Math.hypot(u.x + v.x, u.y + v.y) < 1e-6) return null;
    const turn = Math.acos(Math.max(-1, Math.min(1, dot(u, v))));
    const reach = r / Math.tan(turn / 2);
    const from = add(p, times(u, reach));
    const to = add(p, times(v, reach));
    const c = add(p, times(unit(add(u, v)), r / Math.sin(turn / 2)));
    return { reach, from, to, c, r };
  });
  corners.forEach(({ p }, i) => {
    if (!closed && i === n - 1) return;
    const next = (i + 1) % n;
    const room = distance(p, corners[next]!.p);
    const used = (cuts[i]?.reach ?? 0) + (cuts[next]?.reach ?? 0);
    if (used > room + 1e-6)
      throw new LogoError(
        `${where}: the rounding at corners ${i} and ${next} needs ${fixed(used)} of a side that is ${fixed(room)} long; use a smaller radius`,
      );
  });
  const pieces: Piece[] = [];
  for (let i = 0; i < n; i += 1) {
    const cut = cuts[i];
    if (cut) {
      const from = Math.atan2(cut.from.y - cut.c.y, cut.from.x - cut.c.x);
      let sweep = Math.atan2(cut.to.y - cut.c.y, cut.to.x - cut.c.x) - from;
      if (sweep > Math.PI) sweep -= tau;
      if (sweep < -Math.PI) sweep += tau;
      pieces.push({ kind: "arc", c: cut.c, r: cut.r, from, to: from + sweep });
    }
    if (!closed && i === n - 1) break;
    const a = cut?.to ?? corners[i]!.p;
    const b = cuts[(i + 1) % n]?.from ?? corners[(i + 1) % n]!.p;
    if (distance(a, b) > 1e-6) pieces.push({ kind: "line", a, b });
  }
  return pieces;
}

export type Cap = "butt" | "round" | "square";
export type Join = "miter" | "round";

/** The outline of a line drawn with a pen of this width. */
export function stroke(
  spine: readonly Piece[],
  width: number,
  cap: Cap,
  join: Join,
  where: string,
): Loop {
  const half = width / 2;
  const left = offset(spine, half, false, join, where);
  const right = offset(spine, -half, false, join, where);
  const back = [...right].reverse().map(reverse);
  const lid = (from: Point, to: Point, direction: Point): Piece[] => {
    if (cap === "butt") return [{ kind: "line", a: from, b: to }];
    if (cap === "square") {
      const a = add(from, times(direction, half));
      const b = add(to, times(direction, half));
      return [
        { kind: "line", a: from, b: a },
        { kind: "line", a, b },
        { kind: "line", a: b, b: to },
      ];
    }
    const c = times(add(from, to), 0.5);
    const angle = Math.atan2(from.y - c.y, from.x - c.x);
    const way = cross(sub(from, c), direction) > 0 ? 1 : -1;
    return [{ kind: "arc", c, r: half, from: angle, to: angle + way * Math.PI }];
  };
  const last = spine.at(-1)!;
  return {
    kind: "pieces",
    pieces: [
      ...left,
      ...lid(end(left.at(-1)!), start(back[0]!), tangent(last, 1)),
      ...back,
      ...lid(end(back.at(-1)!), start(left[0]!), times(tangent(spine[0]!, 0), -1)),
    ],
  };
}

/** The same loop, `by` larger on every side (smaller when negative). Gaps stay even. */
export function grow(loop: Loop, by: number, join: Join, where: string): Loop {
  if (loop.kind === "circle") {
    if (loop.r + by <= tiny) throw new LogoError(`${where}: shrinks the circle to nothing`);
    return { ...loop, r: loop.r + by };
  }
  const outward = signedArea(sample(loop)) > 0 ? -by : by;
  const grown = {
    kind: "pieces" as const,
    pieces: offset(loop.pieces, outward, true, join, where),
  };
  // Where edges are used up, the new outline runs through itself: it comes too close to the old,
  // or ends up on the wrong side of it.
  const points = grown.pieces.flatMap((piece) =>
    Array.from({ length: 24 }, (_, i) => pointAt(piece, i / 24)),
  );
  const old = sample(loop, 48);
  for (const p of points) {
    const gap = Math.min(...loop.pieces.map((piece) => toPiece(piece, p)));
    if (gap < Math.abs(by) * 0.995 - tiny || contains(old, p) !== by < 0)
      throw new LogoError(
        `${where}: near [${fixed(p.x)}, ${fixed(p.y)}] the outline runs into itself at an offset of ${fixed(Math.abs(by))}; use a smaller one, or grow the shapes on that side one by one`,
      );
  }
  return grown;
}

/** Exact distance from a point to a line or an arc. */
function toPiece(piece: Piece, p: Point): number {
  const ends = Math.min(distance(p, start(piece)), distance(p, end(piece)));
  if (piece.kind === "line") {
    const along = sub(piece.b, piece.a);
    const t =
      ((p.x - piece.a.x) * along.x + (p.y - piece.a.y) * along.y) / (length(along) ** 2 || 1);
    return t > 0 && t < 1 ? distance(p, add(piece.a, times(along, t))) : ends;
  }
  if (piece.kind === "cubic") return ends;
  const angle = near(angleOf(piece.c, p), (piece.from + piece.to) / 2);
  return Math.abs(angle - (piece.from + piece.to) / 2) <= Math.abs(piece.to - piece.from) / 2
    ? Math.abs(distance(p, piece.c) - piece.r)
    : ends;
}

function offset(
  pieces: readonly Piece[],
  by: number,
  closed: boolean,
  join: Join,
  where: string,
): Piece[] {
  const moved = pieces.map((piece): Piece => {
    if (piece.kind === "line") {
      const t = tangent(piece, 0);
      const step = { x: -t.y * by, y: t.x * by };
      return { kind: "line", a: add(piece.a, step), b: add(piece.b, step) };
    }
    if (piece.kind === "arc") {
      const r = piece.r - Math.sign(piece.to - piece.from) * by;
      if (r <= tiny)
        throw new LogoError(
          `${where}: a bend of radius ${fixed(piece.r)} is too tight for an offset of ${fixed(Math.abs(by))}`,
        );
      return { ...piece, r };
    }
    throw new LogoError(
      `${where}: ellipses and free curves cannot be offset; draw a second, larger one, or use circles, arcs and lines`,
    );
  });
  const result: Piece[] = [];
  const count = moved.length;
  const joins: (Piece | null)[] = moved.map(() => null);
  for (let i = 0; i < (closed ? count : count - 1); i += 1) {
    const j = (i + 1) % count;
    const a = moved[i]!;
    const b = moved[j]!;
    if (distance(end(a), start(b)) < 1e-6) continue;
    const corner = end(pieces[i]!);
    const [into, out] = [tangent(pieces[i]!, 1), tangent(pieces[j]!, 0)];
    // In a tip where two bows touch, the tangents only reverse; a little further back they turn.
    const turn =
      into.x * out.x + into.y * out.y < -0.99
        ? cross(sub(corner, pointAt(pieces[i]!, 0.9)), sub(pointAt(pieces[j]!, 0.1), corner))
        : cross(into, out);
    const outer = turn * by < 0;
    const meet = crossings(a, b).sort((p, q) => distance(p, corner) - distance(q, corner))[0];
    // Bows that end in a tip can run apart; only a round corner closes them evenly.
    if (outer && (join === "round" || !meet)) {
      const from = Math.atan2(end(a).y - corner.y, end(a).x - corner.x);
      let sweep = Math.atan2(start(b).y - corner.y, start(b).x - corner.x) - from;
      if (sweep > Math.PI) sweep -= tau;
      if (sweep < -Math.PI) sweep += tau;
      if (Math.abs(sweep) > 3 && sweep * turn < 0) sweep -= Math.sign(sweep) * tau;
      joins[i] = { kind: "arc", c: corner, r: Math.abs(by), from, to: from + sweep };
      continue;
    }
    if (!meet && distance(end(a), start(b)) < 0.05 * Math.abs(by)) {
      // A smooth joint, off by rounding: the bows touch without crossing.
      joins[i] = { kind: "line", a: end(a), b: start(b) };
      continue;
    }
    if (!meet)
      throw new LogoError(
        `${where}: at [${fixed(corner.x)}, ${fixed(corner.y)}] two edges no longer meet at an offset of ${fixed(Math.abs(by))}; use a smaller one`,
      );
    moved[i] = endAt(a, meet);
    moved[j] = startAt(b, meet);
  }
  moved.forEach((piece, i) => {
    // An edge that would have to run backwards is used up by the offset.
    const was = pieces[i]!;
    const gone =
      piece.kind === "line" && was.kind === "line"
        ? cross({ x: -(was.b.y - was.a.y), y: was.b.x - was.a.x }, sub(piece.b, piece.a)) > 1e-9
        : piece.kind === "arc" &&
          was.kind === "arc" &&
          (piece.to - piece.from) * (was.to - was.from) < 0;
    if (gone)
      throw new LogoError(
        `${where}: the edge at [${fixed(start(was).x)}, ${fixed(start(was).y)}] is too short for an offset of ${fixed(Math.abs(by))}; use a smaller one`,
      );
    result.push(piece);
    if (joins[i]) result.push(joins[i]!);
  });
  return result;
}

function endAt(piece: Piece, p: Point): Piece {
  if (piece.kind === "line") return { ...piece, b: p };
  if (piece.kind === "arc") return { ...piece, to: near(angleOf(piece.c, p), piece.to) };
  return piece;
}
function startAt(piece: Piece, p: Point): Piece {
  if (piece.kind === "line") return { ...piece, a: p };
  if (piece.kind === "arc") return { ...piece, from: near(angleOf(piece.c, p), piece.from) };
  return piece;
}
const angleOf = (c: Point, p: Point) => Math.atan2(p.y - c.y, p.x - c.x);
const near = (angle: number, wanted: number) => angle + tau * Math.round((wanted - angle) / tau);

/** Where two pieces cross when both run on: a line as an endless line, an arc as its circle. */
export function crossings(a: Piece, b: Piece): Point[] {
  if (a.kind === "cubic" || b.kind === "cubic") return [];
  if (a.kind === "line" && b.kind === "line") {
    const u = sub(a.b, a.a);
    const v = sub(b.b, b.a);
    const d = cross(u, v);
    if (Math.abs(d) < 1e-12 * length(u) * length(v)) return [];
    return [add(a.a, times(u, cross(sub(b.a, a.a), v) / d))];
  }
  if (a.kind === "arc" && b.kind === "arc") {
    const d = distance(a.c, b.c);
    if (d < tiny) return [];
    const along = (d * d + a.r * a.r - b.r * b.r) / (2 * d);
    const h2 = a.r * a.r - along * along;
    if (h2 < -1e-9 * a.r * a.r) return [];
    const u = unit(sub(b.c, a.c));
    const foot = add(a.c, times(u, along));
    const h = Math.sqrt(Math.max(0, h2));
    return [
      { x: foot.x - u.y * h, y: foot.y + u.x * h },
      { x: foot.x + u.y * h, y: foot.y - u.x * h },
    ];
  }
  const line = (a.kind === "line" ? a : b) as Line;
  const arc = (a.kind === "arc" ? a : b) as Arc;
  const u = unit(sub(line.b, line.a));
  const foot = add(line.a, times(u, dot(sub(arc.c, line.a), u)));
  const h2 = arc.r * arc.r - distance(foot, arc.c) ** 2;
  if (h2 < -1e-9 * arc.r * arc.r) return [];
  const h = Math.sqrt(Math.max(0, h2));
  return [add(foot, times(u, h)), add(foot, times(u, -h))];
}

export function reverse(piece: Piece): Piece {
  if (piece.kind === "line") return { kind: "line", a: piece.b, b: piece.a };
  if (piece.kind === "arc") return { ...piece, from: piece.to, to: piece.from };
  return { kind: "cubic", a: piece.b, c1: piece.c2, c2: piece.c1, b: piece.a };
}

// ---- moving ---------------------------------------------------------------------------------

/** Turn, scale and move without shearing, so a circle stays a circle. */
export type Motion = {
  readonly a: number;
  readonly b: number;
  readonly flip: boolean;
  readonly x: number;
  readonly y: number;
};

export const still: Motion = { a: 1, b: 0, flip: false, x: 0, y: 0 };
export const shift = (x: number, y: number): Motion => ({ ...still, x, y });
export function turnAbout(c: Point, angle: number): Motion {
  return about(c, { ...still, a: Math.cos(angle), b: Math.sin(angle) });
}
export function scaleAbout(c: Point, k: number): Motion {
  return about(c, { ...still, a: k });
}
/** Mirror across the line through `p` with this direction. */
export function mirrorAcross(p: Point, direction: number): Motion {
  return about(p, {
    a: Math.cos(2 * direction),
    b: Math.sin(2 * direction),
    flip: true,
    x: 0,
    y: 0,
  });
}
function about(c: Point, motion: Motion): Motion {
  const moved = apply(motion, c);
  return { ...motion, x: motion.x + c.x - moved.x, y: motion.y + c.y - moved.y };
}
export function apply(m: Motion, p: Point): Point {
  const y = m.flip ? -p.y : p.y;
  return { x: m.a * p.x - m.b * y + m.x, y: m.b * p.x + m.a * y + m.y };
}
/** First `inner`, then `outer`. */
export function follow(inner: Motion, outer: Motion): Motion {
  const o = apply(outer, { x: inner.x, y: inner.y });
  const inB = outer.flip ? -inner.b : inner.b;
  return {
    a: outer.a * inner.a - outer.b * inB,
    b: outer.b * inner.a + outer.a * inB,
    flip: inner.flip !== outer.flip,
    x: o.x,
    y: o.y,
  };
}

export function moveLoop(loop: Loop, m: Motion): Loop {
  const k = Math.hypot(m.a, m.b);
  if (loop.kind === "circle") return { kind: "circle", c: apply(m, loop.c), r: loop.r * k };
  return { kind: "pieces", pieces: loop.pieces.map((piece) => movePiece(piece, m, k)) };
}

function movePiece(piece: Piece, m: Motion, k: number): Piece {
  if (piece.kind === "line") return { kind: "line", a: apply(m, piece.a), b: apply(m, piece.b) };
  if (piece.kind === "cubic")
    return {
      kind: "cubic",
      a: apply(m, piece.a),
      c1: apply(m, piece.c1),
      c2: apply(m, piece.c2),
      b: apply(m, piece.b),
    };
  const turn = Math.atan2(m.b, m.a);
  const way = m.flip ? -1 : 1;
  return {
    kind: "arc",
    c: apply(m, piece.c),
    r: piece.r * k,
    from: turn + way * piece.from,
    to: turn + way * piece.to,
  };
}

/** Four cubics, within 0.03 % of the ellipse. */
export function ellipsePieces(c: Point, rx: number, ry: number): Cubic[] {
  const k = 0.5522847498;
  const at = (x: number, y: number) => ({ x: c.x + x * rx, y: c.y + y * ry });
  return [
    { kind: "cubic", a: at(1, 0), c1: at(1, k), c2: at(k, 1), b: at(0, 1) },
    { kind: "cubic", a: at(0, 1), c1: at(-k, 1), c2: at(-1, k), b: at(-1, 0) },
    { kind: "cubic", a: at(-1, 0), c1: at(-1, -k), c2: at(-k, -1), b: at(0, -1) },
    { kind: "cubic", a: at(0, -1), c1: at(k, -1), c2: at(1, -k), b: at(1, 0) },
  ];
}

export function fixed(value: number) {
  return String(Math.round(value * 1000) / 1000);
}
