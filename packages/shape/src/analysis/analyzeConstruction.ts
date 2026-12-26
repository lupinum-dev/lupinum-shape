import { resolveEntities } from "../model/resolveEntity";
import type { ShapeDocument } from "../model/shapeDocument";
import {
  buildOutline,
  distance,
  distanceToEdge,
  distanceToOutline,
  insideFill,
  lerp,
  polar,
  tightShare,
  type Circle,
  type Edge,
  type EdgeSource,
  type MarkFrame,
  type Outline,
  type OutlineOptions,
  type Point,
} from "./outline";
import { goldenRatio, goldenRun } from "./ratios";

/**
 * How true a relation is.
 * - declared: the model makes it true (a constraint, a named size, a formula). A slide may name it.
 * - observed: the drawing shows it within the tolerance of its tier, but nothing keeps it true.
 *   Shown only on request, and never with a name or a formula.
 */
export type Provenance = "declared" | "observed";
export type Tier = "exact" | "tight" | "loose";

type Common = {
  readonly tier: Tier;
  /** Largest measured departure from the ideal, in model units (radians for angles). */
  readonly deviation: number;
  readonly provenance: Provenance;
  /** The share of the outline (by length) this relation explains, 0 to 1. */
  readonly support: number;
};

/** A circle the mark uses, merged across its arcs: one centre and one radius. */
export type CircleClass = {
  readonly center: Point;
  readonly radius: number;
  readonly origin: "circle" | "arc" | "corner";
  readonly construction: boolean;
  readonly sources: readonly EdgeSource[];
  /** A corner rounding's formula (`corner + gap`), when the model holds one. */
  readonly expression?: string;
};

export type GapBand = {
  /** The strip between the two edges, as a closed polygon or ring sector outline. */
  readonly a: EdgeSource;
  readonly b: EdgeSource;
  readonly kind: "straight" | "curved";
  /** Mid point of the strip, for placing a label. */
  readonly at: Point;
  /** Straight: the four corners of the strip. Curved: centre, radii and angles. */
  readonly shape:
    | { readonly kind: "straight"; readonly corners: readonly [Point, Point, Point, Point] }
    | {
        readonly kind: "curved";
        readonly center: Point;
        readonly inner: number;
        readonly outer: number;
        readonly startAngle: number;
        readonly sweep: number;
      };
};

export type Relation = Common &
  (
    | { readonly kind: "mirror"; readonly axis: { readonly point: Point; readonly angle: number } }
    | { readonly kind: "rotation"; readonly center: Point; readonly order: number }
    | {
        readonly kind: "angles";
        /** Every drawn line runs at a multiple of this step from `base` (radians). */
        readonly step: number;
        readonly base: number;
        /** The distinct directions used, in radians in [0, π). */
        readonly directions: readonly number[];
      }
    | { readonly kind: "centre"; readonly center: Point; readonly circles: readonly number[] }
    | {
        readonly kind: "radius";
        readonly radius: number;
        readonly circles: readonly number[];
        readonly name?: string;
      }
    | {
        readonly kind: "series";
        readonly ratio: number;
        readonly ratioName: "golden" | "root-two" | "double" | "whole";
        readonly radii: readonly number[];
      }
    | {
        /** gap: empty strips between filled edges; weight: filled strips (stems, bars, rings). */
        readonly kind: "gap" | "weight";
        readonly width: number;
        readonly bands: readonly GapBand[];
        readonly name?: string;
      }
    | {
        readonly kind: "tangent";
        readonly circle: number;
        readonly other:
          | { readonly kind: "line"; readonly source: EdgeSource }
          | { readonly kind: "circle"; readonly circle: number };
        readonly point: Point;
        /** The line ends where it touches: a smooth join rather than a touch along the line. */
        readonly join: boolean;
      }
    | {
        readonly kind: "align";
        /** "y": a horizontal line pieces share (baseline, cap height); "x": a vertical one. */
        readonly axis: "x" | "y";
        readonly at: number;
        readonly pieces: readonly number[];
      }
  );

export type ConstructionAnalysis = {
  readonly frame: MarkFrame;
  readonly outline: Outline;
  readonly circles: readonly CircleClass[];
  readonly relations: readonly Relation[];
};

/**
 * What a mark is built from, for any flat logo: its symmetries, angles, circles, gaps,
 * tangencies and shared lines, each with how far the drawing departs from it and whether the
 * model declares it. Reads the resolved geometry; never changes or solves the document.
 */
export function analyzeConstruction(
  document: ShapeDocument,
  options: OutlineOptions = {},
): ConstructionAnalysis {
  const outline = buildOutline(document, options);
  const { frame } = outline;
  const circles = circleClasses(outline, document, frame);
  const lengths = outline.edges.map(edgeLength);
  const perimeter = lengths.reduce((sum, length) => sum + length, 0) || 1;
  const relations: Relation[] = [
    ...declaredSymmetry(document, frame, [...mirrors(outline), ...rotations(outline, circles)]),
    ...angleFamily(outline, perimeter),
    ...sharedCentres(outline, circles, perimeter),
    ...equalRadii(outline, circles, perimeter),
    ...radiusSeries(circles, frame),
    ...strips(outline, document, perimeter, "gap"),
    ...strips(outline, document, perimeter, "weight"),
    ...tangents(outline, circles),
    ...alignments(outline),
  ];
  return { frame, outline, circles, relations };
}

// ------------------------------------------------------------------ tiers

export function tierOf(deviation: number, frame: MarkFrame, angle = false): Tier | null {
  const [exact, tight, loose] = angle
    ? [1e-6, frame.tightAngle, frame.looseAngle]
    : [frame.exact, frame.tight, frame.loose];
  if (deviation <= exact) return "exact";
  if (deviation <= tight) return "tight";
  if (deviation <= loose) return "loose";
  return null;
}

// ------------------------------------------------------------------ symmetry

/**
 * A mirror or turn the document declares (symmetric or rotational ties about that axis or
 * centre) is the designer's rule, not an observation. It counts as declared while the outline
 * holds it within the tight tolerance: halves drawn with a different number of points can be
 * tied only point by point, and leave an invisible rest.
 */
function declaredSymmetry(
  document: ShapeDocument,
  frame: MarkFrame,
  found: readonly Relation[],
): Relation[] {
  const entities = resolveEntities(document.sketch);
  const points = new Map(document.sketch.points.map((point) => [point.id, point]));
  const axes = document.sketch.constraints.flatMap((constraint) => {
    if (constraint.type !== "symmetric") return [];
    const axis = entities.find((entity) => entity.id === constraint.axis.entityId);
    return axis?.kind === "line" ? [axis] : [];
  });
  const turns = document.sketch.constraints.flatMap((constraint) => {
    if (constraint.type !== "rotational") return [];
    const center = points.get(constraint.center);
    return center ? [{ center, angle: constraint.angle }] : [];
  });
  return found.map((relation) => {
    if (relation.tier === "loose") return relation;
    if (relation.kind === "mirror") {
      const { point, angle } = relation.axis;
      const held = axes.some((line) => {
        const direction = Math.atan2(line.end.y - line.start.y, line.end.x - line.start.x);
        const turn = Math.abs(Math.sin(direction - angle));
        const offset = Math.abs(
          (point.x - line.start.x) * Math.sin(direction) -
            (point.y - line.start.y) * Math.cos(direction),
        );
        return turn <= Math.sin(frame.tightAngle) && offset <= frame.tight;
      });
      return held ? { ...relation, provenance: "declared" } : relation;
    }
    if (relation.kind === "rotation") {
      const step = (2 * Math.PI) / relation.order;
      const held = turns.some(
        ({ center, angle }) =>
          distance(center, relation.center) <= frame.tight &&
          Math.abs(Math.sin((angle / step) * Math.PI)) <= 1e-6,
      );
      return held ? { ...relation, provenance: "declared" } : relation;
    }
    return relation;
  });
}

/** The centre of the outline, weighted by length. */
function centroid(outline: Outline): Point {
  let x = 0;
  let y = 0;
  let total = 0;
  for (const edge of outline.edges) {
    const points = sampleFine(edge, outline.frame.size / 2000);
    for (let index = 1; index < points.length; index += 1) {
      const a = points[index - 1]!;
      const b = points[index]!;
      const length = distance(a, b);
      x += ((a.x + b.x) / 2) * length;
      y += ((a.y + b.y) / 2) * length;
      total += length;
    }
  }
  return total ? { x: x / total, y: y / total } : outline.frame.center;
}

/** The largest distance from the moved outline to the outline; stops early past `limit`. */
function mismatch(outline: Outline, move: (point: Point) => Point, limit: number): number {
  let worst = 0;
  // A quick pass on every eighth sample rejects most candidates cheaply.
  for (const stride of [8, 1])
    for (let index = 0; index < outline.samples.length; index += stride) {
      const deviation = distanceToOutline(move(outline.samples[index]!), outline.edges);
      if (deviation > worst) worst = deviation;
      if (worst > limit) return worst;
    }
  return worst;
}

function mirrors(outline: Outline): Relation[] {
  const { frame } = outline;
  if (outline.samples.length === 0) return [];
  const center = centroid(outline);
  const angles = distinctAngles(
    [
      0,
      Math.PI / 2,
      Math.PI / 4,
      (3 * Math.PI) / 4,
      ...lineDirections(outline).flatMap((angle) => [angle, angle + Math.PI / 2]),
    ],
    frame.tightAngle,
  );
  const found: Relation[] = [];
  for (const angle of angles) {
    const ux = Math.cos(angle);
    const uy = Math.sin(angle);
    const reflect = (point: Point): Point => {
      const dx = point.x - center.x;
      const dy = point.y - center.y;
      const along = dx * ux + dy * uy;
      return { x: center.x + 2 * along * ux - dx, y: center.y + 2 * along * uy - dy };
    };
    const deviation = mismatch(outline, reflect, frame.loose);
    const tier = tierOf(deviation, frame);
    if (tier)
      found.push({
        kind: "mirror",
        axis: { point: center, angle },
        tier,
        deviation,
        provenance: "observed",
        support: 1,
      });
  }
  return found;
}

function rotations(outline: Outline, circles: readonly CircleClass[]): Relation[] {
  const { frame } = outline;
  if (outline.samples.length === 0) return [];
  const centers = distinctPoints(
    [centroid(outline), frame.center, ...circles.map((circle) => circle.center)],
    frame.tight,
  );
  let best: Relation | null = null;
  for (const center of centers)
    for (let order = 12; order >= 2; order -= 1) {
      if (best?.kind === "rotation" && best.order >= order) break;
      const angle = (2 * Math.PI) / order;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const deviation = mismatch(
        outline,
        (point) => ({
          x: center.x + (point.x - center.x) * cos - (point.y - center.y) * sin,
          y: center.y + (point.x - center.x) * sin + (point.y - center.y) * cos,
        }),
        frame.loose,
      );
      const tier = tierOf(deviation, frame);
      if (!tier) continue;
      best = {
        kind: "rotation",
        center,
        order,
        tier,
        deviation,
        provenance: "observed",
        support: 1,
      };
      break;
    }
  return best ? [best] : [];
}

// ------------------------------------------------------------------ angles

function lineDirections(outline: Outline): number[] {
  return outline.edges.flatMap((edge) =>
    edge.kind === "line"
      ? [modPi(Math.atan2(edge.end.y - edge.start.y, edge.end.x - edge.start.x))]
      : [],
  );
}

function angleFamily(outline: Outline, perimeter: number): Relation[] {
  const { frame } = outline;
  const lines = outline.edges.flatMap((edge) => (edge.kind === "line" ? [edge] : []));
  if (lines.length < 2) return [];
  const directions = lines.map((line) =>
    modPi(Math.atan2(line.end.y - line.start.y, line.end.x - line.start.x)),
  );
  const support = lines.reduce((sum, line) => sum + edgeLength(line), 0) / perimeter;
  // A few short lines between curves do not make an angle system.
  if (support < 0.2) return [];
  // Families are measured from the mark's own axes; a family turned by an odd angle is chance.
  const base = 0;
  for (const degrees of [90, 45, 30, 15]) {
    const step = (degrees * Math.PI) / 180;
    const deviation = Math.max(
      ...directions.map((direction) => {
        const off = (((direction - base) % step) + step) % step;
        return Math.min(off, step - off);
      }),
    );
    const tier = tierOf(deviation, frame, true);
    if (!tier || tier === "loose") continue;
    return [
      {
        kind: "angles",
        step,
        base,
        directions: distinctAngles(directions, frame.tightAngle).sort((a, b) => a - b),
        tier,
        deviation,
        provenance: "observed",
        support,
      },
    ];
  }
  return [];
}

// ------------------------------------------------------------------ circles

/** Arcs of one circle (same centre and radius) count as one circle. */
function circleClasses(outline: Outline, document: ShapeDocument, frame: MarkFrame): CircleClass[] {
  const classes: { value: CircleClass; members: Circle[] }[] = [];
  for (const circle of outline.circles) {
    const match = classes.find(
      ({ value }) =>
        value.origin !== "corner" &&
        circle.origin !== "corner" &&
        distance(value.center, circle.center) <= frame.tight &&
        Math.abs(value.radius - circle.radius) <= frame.tight &&
        value.construction === circle.construction,
    );
    if (match) {
      match.members.push(circle);
      match.value = { ...match.value, sources: [...match.value.sources, circle.source] };
      continue;
    }
    const expression =
      circle.source.kind === "corner"
        ? document.sketch.points.find(
            (point) => circle.source.kind === "corner" && point.id === circle.source.pointId,
          )?.corner?.expression
        : undefined;
    classes.push({
      value: {
        center: circle.center,
        radius: circle.radius,
        origin: circle.origin,
        construction: circle.construction,
        sources: [circle.source],
        ...(expression !== undefined ? { expression } : {}),
      },
      members: [circle],
    });
  }
  return classes.map(({ value }) => value);
}

/** Length of the outline drawn on these circles. */
function arcLength(outline: Outline, circles: readonly CircleClass[], indexes: readonly number[]) {
  const sources = new Set(indexes.flatMap((index) => circles[index]!.sources.map(sourceKey)));
  return outline.edges
    .filter((edge) => edge.kind === "arc" && sources.has(sourceKey(edge.source)))
    .reduce((sum, edge) => sum + edgeLength(edge), 0);
}

function sharedCentres(
  outline: Outline,
  circles: readonly CircleClass[],
  perimeter: number,
): Relation[] {
  const { frame } = outline;
  const groups: number[][] = [];
  for (const [index, circle] of circles.entries()) {
    const group = groups.find(
      (members) => distance(circles[members[0]!]!.center, circle.center) <= frame.tight,
    );
    if (group) group.push(index);
    else groups.push([index]);
  }
  return groups.flatMap((members): Relation[] => {
    if (members.length < 2) return [];
    const center = circles[members[0]!]!.center;
    const deviation = Math.max(...members.map((index) => distance(circles[index]!.center, center)));
    const tier = tierOf(deviation, frame);
    if (!tier) return [];
    return [
      {
        kind: "centre",
        center,
        circles: [...members].sort((a, b) => circles[a]!.radius - circles[b]!.radius),
        tier,
        deviation,
        provenance: "observed",
        support: arcLength(outline, circles, members) / perimeter,
      },
    ];
  });
}

function equalRadii(
  outline: Outline,
  circles: readonly CircleClass[],
  perimeter: number,
): Relation[] {
  const { frame } = outline;
  const groups: number[][] = [];
  for (const [index, circle] of circles.entries()) {
    if (circle.construction) continue;
    const group = groups.find(
      (members) => Math.abs(circles[members[0]!]!.radius - circle.radius) <= frame.tight,
    );
    if (group) group.push(index);
    else groups.push([index]);
  }
  return groups.flatMap((members): Relation[] => {
    if (members.length < 2) return [];
    const radius = circles[members[0]!]!.radius;
    const deviation = Math.max(
      ...members.map((index) => Math.abs(circles[index]!.radius - radius)),
    );
    const tier = tierOf(deviation, frame);
    if (!tier) return [];
    const expressions = new Set(members.map((index) => circles[index]!.expression));
    const [only] = expressions;
    // One formula on every member means the model keeps them equal.
    const declared = expressions.size === 1 && only !== undefined;
    return [
      {
        kind: "radius",
        radius,
        circles: members,
        tier,
        deviation,
        provenance: declared ? "declared" : "observed",
        support: arcLength(outline, circles, members) / perimeter,
        ...(declared ? { name: only } : {}),
      },
    ];
  });
}

const steps = [
  { name: "root-two", value: Math.SQRT2 },
  { name: "double", value: 2 },
] as const;

/**
 * Sizes that follow one rule: two or more that grow by the golden ratio, or three or more
 * distinct radii that all grow by one step or are whole multiples of the smallest.
 */
function radiusSeries(circles: readonly CircleClass[], frame: MarkFrame): Relation[] {
  const all = distinctValues(
    circles.filter((circle) => !circle.construction).map((circle) => circle.radius),
    frame.tight,
  );
  const series = (
    ratioName: Extract<Relation, { kind: "series" }>["ratioName"],
    ratio: number,
    radii: readonly number[],
    deviation: number,
  ): Relation => ({
    kind: "series",
    ratio,
    ratioName,
    radii,
    tier: deviation <= 1e-6 ? "exact" : "tight",
    deviation,
    provenance: "observed",
    support: 0,
  });
  const growth = (radii: readonly number[], ratio: number) =>
    Math.max(
      ...radii.slice(1).map((radius, index) => Math.abs(radius / radii[index]! / ratio - 1)),
    );
  const golden = goldenRun(all);
  if (golden.length) return [series("golden", goldenRatio, golden, growth(golden, goldenRatio))];
  if (all.length < 3) return [];
  for (const { name, value } of steps)
    if (growth(all, value) <= tightShare) return [series(name, value, all, growth(all, value))];
  const unit = all[0]!;
  const whole = Math.max(
    ...all.map((radius) => Math.abs(radius / unit - Math.round(radius / unit))),
  );
  return whole <= tightShare && all.at(-1)! / unit <= 12 ? [series("whole", unit, all, whole)] : [];
}

// ------------------------------------------------------------------ gaps

type Found = { width: number; band: GapBand; length: number; declared?: string };

/**
 * Strips of constant width between two edges: straight between parallel lines at any angle,
 * curved between concentric arcs. A gap is empty with fill on both sides; a weight is filled
 * with empty space on both sides (a stem, a bar, a ring). Widths that repeat make the rule.
 */
function strips(
  outline: Outline,
  document: ShapeDocument,
  perimeter: number,
  kind: "gap" | "weight",
): Relation[] {
  const { frame } = outline;
  if (outline.pieces.length === 0) return [];
  const found: Found[] = [];
  const maxWidth = 0.25 * frame.size;
  const lines = outline.edges.flatMap((edge) => (edge.kind === "line" ? [edge] : []));
  for (let i = 0; i < lines.length; i += 1)
    for (let j = i + 1; j < lines.length; j += 1) {
      const band = straightBand(lines[i]!, lines[j]!, outline, maxWidth, kind === "weight");
      if (band) found.push({ ...band, ...declaredGap(document, lines[i]!, lines[j]!, frame) });
    }
  const arcs = outline.edges.flatMap((edge) => (edge.kind === "arc" ? [edge] : []));
  for (let i = 0; i < arcs.length; i += 1)
    for (let j = i + 1; j < arcs.length; j += 1) {
      const band = curvedBand(arcs[i]!, arcs[j]!, outline, maxWidth, kind === "weight");
      if (band) found.push(band);
    }
  const groups: Found[][] = [];
  for (const item of found) {
    const group = groups.find((members) => Math.abs(members[0]!.width - item.width) <= frame.tight);
    if (group) group.push(item);
    else groups.push([item]);
  }
  return groups.flatMap((members): Relation[] => {
    const width = members[0]!.width;
    const deviation = Math.max(...members.map((member) => Math.abs(member.width - width)));
    const tier = tierOf(deviation, frame);
    const name = members.find((member) => member.declared)?.declared;
    // One strip is a gap only when the model names it; repeated strips make a rule by themselves.
    if (!tier || (members.length < 2 && !name)) return [];
    return [
      {
        kind,
        width,
        bands: members.map((member) => member.band),
        tier,
        deviation,
        provenance: name ? "declared" : "observed",
        support: Math.min(
          1,
          members.reduce((sum, member) => sum + 2 * member.length, 0) / perimeter,
        ),
        ...(name ? { name } : {}),
      },
    ];
  });
}

type LineEdge = Extract<Edge, { kind: "line" }>;
type ArcEdge = Extract<Edge, { kind: "arc" }>;

function straightBand(
  a: LineEdge,
  b: LineEdge,
  outline: Outline,
  maxWidth: number,
  filled: boolean,
): Found | null {
  const { frame } = outline;
  const length = distance(a.start, a.end);
  const u = { x: (a.end.x - a.start.x) / length, y: (a.end.y - a.start.y) / length };
  const bx = b.end.x - b.start.x;
  const by = b.end.y - b.start.y;
  const bLength = Math.hypot(bx, by);
  if (Math.abs(u.x * by - u.y * bx) / bLength > Math.sin(frame.tightAngle)) return null;
  const normal = { x: -u.y, y: u.x };
  const offset = (point: Point) =>
    (point.x - a.start.x) * normal.x + (point.y - a.start.y) * normal.y;
  const side = (offset(b.start) + offset(b.end)) / 2;
  const width = Math.abs(side);
  if (width <= frame.tight || width > maxWidth) return null;
  const along = (point: Point) => (point.x - a.start.x) * u.x + (point.y - a.start.y) * u.y;
  const low = Math.max(0, Math.min(along(b.start), along(b.end)));
  const high = Math.min(length, Math.max(along(b.start), along(b.end)));
  if (high - low <= frame.tight) return null;
  const sign = Math.sign(side);
  const at = (t: number, depth: number): Point => ({
    x: a.start.x + u.x * t + normal.x * depth * sign,
    y: a.start.y + u.y * t + normal.y * depth * sign,
  });
  const middle = (low + high) / 2;
  const nudge = Math.min(width / 2, frame.tight);
  const center = at(middle, width / 2);
  if (
    insideFill(center, outline.pieces) !== filled ||
    insideFill(at(middle, -nudge), outline.pieces) === filled ||
    insideFill(at(middle, width + nudge), outline.pieces) === filled ||
    distanceToOutline(center, outline.edges) < width / 2 - frame.tight
  )
    return null;
  return {
    width,
    length: high - low,
    band: {
      a: a.source,
      b: b.source,
      kind: "straight",
      at: center,
      shape: {
        kind: "straight",
        corners: [at(low, 0), at(high, 0), at(high, width), at(low, width)],
      },
    },
  };
}

function curvedBand(
  a: ArcEdge,
  b: ArcEdge,
  outline: Outline,
  maxWidth: number,
  filled: boolean,
): Found | null {
  const { frame } = outline;
  if (distance(a.center, b.center) > frame.tight) return null;
  const [inner, outer] = a.radius < b.radius ? [a, b] : [b, a];
  const width = outer.radius - inner.radius;
  if (width <= frame.tight || width > maxWidth) return null;
  // The angular range both arcs cover, measured on the inner arc.
  const overlap = sweepOverlap(inner, outer);
  if (!overlap) return null;
  const middle = overlap.start + overlap.sweep / 2;
  const radius = (inner.radius + outer.radius) / 2;
  const nudge = Math.min(width / 2, frame.tight);
  const center = polar(inner.center, radius, middle);
  if (
    insideFill(center, outline.pieces) !== filled ||
    insideFill(polar(inner.center, inner.radius - nudge, middle), outline.pieces) === filled ||
    insideFill(polar(inner.center, outer.radius + nudge, middle), outline.pieces) === filled ||
    distanceToOutline(center, outline.edges) < width / 2 - frame.tight
  )
    return null;
  return {
    width,
    length: Math.abs(overlap.sweep) * radius,
    band: {
      a: inner.source,
      b: outer.source,
      kind: "curved",
      at: center,
      shape: {
        kind: "curved",
        center: inner.center,
        inner: inner.radius,
        outer: outer.radius,
        startAngle: overlap.start,
        sweep: overlap.sweep,
      },
    },
  };
}

function sweepOverlap(a: ArcEdge, b: ArcEdge): { start: number; sweep: number } | null {
  const range = (arc: ArcEdge): [number, number] =>
    arc.sweep >= 0
      ? [arc.startAngle, arc.startAngle + arc.sweep]
      : [arc.startAngle + arc.sweep, arc.startAngle];
  const [a0, a1] = range(a);
  const [b0, b1] = range(b);
  for (const shift of [-2 * Math.PI, 0, 2 * Math.PI]) {
    const start = Math.max(a0, b0 + shift);
    const end = Math.min(a1, b1 + shift);
    if (end - start > 1e-6) return { start, sweep: end - start };
  }
  return null;
}

/** The name of a dimension that measures from one line to the other, when the model has one. */
function declaredGap(
  document: ShapeDocument,
  a: LineEdge,
  b: LineEdge,
  frame: MarkFrame,
): { declared?: string } {
  if (a.source.kind !== "entity" || b.source.kind !== "entity") return {};
  const { points, constraints, dimensions } = document.sketch;
  const onLine = (pointId: string, line: LineEdge) => {
    const point = points.find((candidate) => candidate.id === pointId);
    if (!point) return false;
    const length = distance(line.start, line.end);
    return (
      Math.abs(
        (point.x - line.start.x) * (line.end.y - line.start.y) -
          (point.y - line.start.y) * (line.end.x - line.start.x),
      ) /
        length <=
      frame.exact
    );
  };
  for (const dimension of dimensions) {
    const name = dimension.name ?? dimension.expression?.trim();
    if (!name) continue;
    const constraint = constraints.find((candidate) => candidate.id === dimension.constraintId);
    if (
      !constraint ||
      (constraint.type !== "distance" &&
        constraint.type !== "horizontalDistance" &&
        constraint.type !== "verticalDistance")
    )
      continue;
    const [first, second] = constraint.targets.map((target) => target.pointId);
    if (!((onLine(first!, a) && onLine(second!, b)) || (onLine(first!, b) && onLine(second!, a))))
      continue;
    // The dimension must measure across the strip: along its normal, not along its edges.
    const across = { x: -(a.end.y - a.start.y), y: a.end.x - a.start.x };
    const length = Math.hypot(across.x, across.y);
    const measured =
      constraint.type === "horizontalDistance"
        ? Math.abs(across.x) / length
        : constraint.type === "verticalDistance"
          ? Math.abs(across.y) / length
          : 1;
    if (measured >= Math.cos(frame.tightAngle)) return { declared: name };
  }
  return {};
}

// ------------------------------------------------------------------ tangency

function tangents(outline: Outline, circles: readonly CircleClass[]): Relation[] {
  const { frame } = outline;
  const found: Relation[] = [];
  const onCircle = (index: number, point: Point) =>
    outline.edges.some(
      (edge) =>
        edge.kind === "arc" &&
        circles[index]!.sources.some((source) => sourceKey(source) === sourceKey(edge.source)) &&
        distanceToEdge(point, edge) <= frame.tight,
    );
  const drawn = circles.flatMap((circle, index) =>
    circle.origin !== "corner" && !circle.construction ? [index] : [],
  );
  for (const index of drawn) {
    const circle = circles[index]!;
    for (const edge of outline.edges) {
      if (edge.kind !== "line") continue;
      const length = distance(edge.start, edge.end);
      const t =
        ((circle.center.x - edge.start.x) * (edge.end.x - edge.start.x) +
          (circle.center.y - edge.start.y) * (edge.end.y - edge.start.y)) /
        (length * length);
      if (t < 0 || t > 1) continue;
      const foot = lerp(edge.start, edge.end, t);
      const deviation = Math.abs(distance(foot, circle.center) - circle.radius);
      const tier = tierOf(deviation, frame);
      if (!tier || tier === "loose" || !onCircle(index, foot)) continue;
      found.push({
        kind: "tangent",
        circle: index,
        other: { kind: "line", source: edge.source },
        point: foot,
        join: Math.min(distance(foot, edge.start), distance(foot, edge.end)) <= frame.tight,
        tier,
        deviation,
        provenance: "observed",
        support: 0,
      });
    }
  }
  for (let i = 0; i < drawn.length; i += 1)
    for (let j = i + 1; j < drawn.length; j += 1) {
      const a = circles[drawn[i]!]!;
      const b = circles[drawn[j]!]!;
      const between = distance(a.center, b.center);
      if (between <= frame.tight) continue;
      for (const reach of [a.radius + b.radius, Math.abs(a.radius - b.radius)]) {
        const deviation = Math.abs(between - reach);
        const tier = tierOf(deviation, frame);
        if (!tier || tier === "loose") continue;
        // The touch point lies on the line through both centres.
        const direction = reach === a.radius + b.radius || a.radius > b.radius ? 1 : -1;
        const point = lerp(a.center, b.center, (direction * a.radius) / between);
        if (!onCircle(drawn[i]!, point) || !onCircle(drawn[j]!, point)) continue;
        found.push({
          kind: "tangent",
          circle: drawn[i]!,
          other: { kind: "circle", circle: drawn[j]! },
          point,
          join: false,
          tier,
          deviation,
          provenance: "observed",
          support: 0,
        });
      }
    }
  return found;
}

// ------------------------------------------------------------------ shared lines

/** Lines that two or more separate pieces start or stop on: a baseline, a cap height. */
function alignments(outline: Outline): Relation[] {
  const { frame } = outline;
  if (outline.pieces.length < 2) return [];
  const found: Relation[] = [];
  const axes: ("x" | "y")[] = ["x", "y"];
  for (const axis of axes) {
    const ends = outline.pieces.flatMap((piece, index) =>
      axis === "y"
        ? [
            { at: piece.extent.minY, index },
            { at: piece.extent.maxY, index },
          ]
        : [
            { at: piece.extent.minX, index },
            { at: piece.extent.maxX, index },
          ],
    );
    const groups: { at: number; index: number }[][] = [];
    for (const end of ends.sort((a, b) => a.at - b.at)) {
      const group = groups.at(-1);
      if (group && Math.abs(end.at - group[0]!.at) <= frame.tight) group.push(end);
      else groups.push([end]);
    }
    for (const group of groups) {
      const pieces = [...new Set(group.map((end) => end.index))];
      // Two pieces of many sharing an edge is often chance (or symmetry); three make a line.
      if (pieces.length < 3 && pieces.length < outline.pieces.length) continue;
      const at = group.reduce((sum, end) => sum + end.at, 0) / group.length;
      const deviation = Math.max(...group.map((end) => Math.abs(end.at - at)));
      const tier = tierOf(deviation, frame);
      if (!tier) continue;
      found.push({
        kind: "align",
        axis,
        at,
        pieces,
        tier,
        deviation,
        provenance: "observed",
        support: pieces.length / outline.pieces.length,
      });
    }
  }
  return found;
}

// ------------------------------------------------------------------ helpers

export function sourceKey(source: EdgeSource): string {
  return source.kind === "entity" ? `e:${source.entityId}` : `c:${source.pointId}`;
}

/** Length of an outline edge; a free curve by its fine polyline. */
export function edgeLength(edge: Edge): number {
  if (edge.kind === "line") return distance(edge.start, edge.end);
  if (edge.kind === "arc") return Math.abs(edge.sweep) * edge.radius;
  let total = 0;
  for (let index = 1; index < edge.points.length; index += 1)
    total += distance(edge.points[index - 1]!, edge.points[index]!);
  return total;
}

function sampleFine(edge: Edge, step: number): Point[] {
  if (edge.kind === "line") {
    const count = Math.max(1, Math.ceil(distance(edge.start, edge.end) / step));
    return Array.from({ length: count + 1 }, (_, index) =>
      lerp(edge.start, edge.end, index / count),
    );
  }
  if (edge.kind === "arc") {
    const count = Math.max(2, Math.ceil((Math.abs(edge.sweep) * edge.radius) / step));
    return Array.from({ length: count + 1 }, (_, index) =>
      polar(edge.center, edge.radius, edge.startAngle + (edge.sweep * index) / count),
    );
  }
  return [...edge.points];
}

export function modPi(angle: number) {
  const value = angle % Math.PI;
  return value < 0 ? value + Math.PI : value;
}

function distinctAngles(angles: readonly number[], tolerance: number): number[] {
  const result: number[] = [];
  for (const angle of angles.map(modPi)) {
    if (
      !result.some((existing) => {
        const difference = Math.abs(existing - angle);
        return Math.min(difference, Math.PI - difference) <= tolerance;
      })
    )
      result.push(angle);
  }
  return result;
}

function distinctPoints(points: readonly Point[], tolerance: number): Point[] {
  const result: Point[] = [];
  for (const point of points)
    if (!result.some((existing) => distance(existing, point) <= tolerance)) result.push(point);
  return result;
}

function distinctValues(values: readonly number[], tolerance: number): number[] {
  const result: number[] = [];
  for (const value of [...values].sort((a, b) => a - b))
    if (!result.length || value - result.at(-1)! > tolerance) result.push(value);
  return result;
}
