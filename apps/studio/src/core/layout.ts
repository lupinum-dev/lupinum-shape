import type { CoreCommand } from "@lupinum/shape";
import {
  evaluateParameterTable,
  type DimensionId,
  type EntityId,
  type PointId,
  type SketchPoint,
} from "@lupinum/shape/model";
import { cornerParameter } from "./corners";
import { loopContains, type ClosedLoop, type Scene, type SceneDimension } from "./scene";

/**
 * Layout lock and rule finding: the Inventor "auto dimension", but with the
 * designer's intent. Straight edges are tied to their neighbours as widths
 * (both sides of one shape) and gaps (facing edges of two shapes), so a later
 * change to a corner or a size cannot drift the rest of the mark.
 */

type Axis = "x" | "y";

type AxisEdge = {
  readonly entityId: EntityId;
  readonly pointId: PointId;
  readonly otherPointId: PointId;
  /** x of a vertical edge, y of a horizontal edge. */
  readonly at: number;
  readonly from: number;
  readonly to: number;
  readonly loop: ClosedLoop | undefined;
  /** +1 when the shape's material lies on the larger-coordinate side. */
  readonly material: 1 | -1 | 0;
};

export type RuleKind = "width" | "gap" | "span";

export type LayoutLink = {
  readonly axis: Axis;
  /**
   * A size between two levels, or `align`: two points that share a line (a
   * baseline) and keep sharing it.
   */
  readonly kind: RuleKind | "align";
  readonly first: PointId;
  readonly second: PointId;
  readonly value: number;
};

const tolerance = 1e-6;
function axisEdges(scene: Scene, axis: Axis): AxisEdge[] {
  const edges: AxisEdge[] = [];
  for (const entity of scene.entities) {
    if (entity.kind !== "line" || entity.construction) continue;
    const vertical = Math.abs(entity.start.x - entity.end.x) < tolerance;
    const horizontal = Math.abs(entity.start.y - entity.end.y) < tolerance;
    if ((axis === "x" && !vertical) || (axis === "y" && !horizontal)) continue;
    const at = axis === "x" ? entity.start.x : entity.start.y;
    const along = axis === "x" ? [entity.start.y, entity.end.y] : [entity.start.x, entity.end.x];
    const loop = scene.loops.find((candidate) => candidate.entityIds.includes(entity.id));
    const mid = { x: (entity.start.x + entity.end.x) / 2, y: (entity.start.y + entity.end.y) / 2 };
    const probe = (sign: number): SketchPoint =>
      axis === "x" ? { x: mid.x + sign * 0.01, y: mid.y } : { x: mid.x, y: mid.y + sign * 0.01 };
    const material: 1 | -1 | 0 = !loop
      ? 0
      : loopContains(scene, loop, probe(1))
        ? 1
        : loopContains(scene, loop, probe(-1))
          ? -1
          : 0;
    edges.push({
      at,
      entityId: entity.id,
      from: Math.min(...along),
      loop,
      material,
      otherPointId: entity.endPointId,
      pointId: entity.startPointId,
      to: Math.max(...along),
    });
  }
  return edges;
}

/**
 * Points that only slanted edges reach: a zero-length "edge" each, so the
 * layout can tie their position like any other level.
 */
function pointEdges(scene: Scene, axis: Axis, covered: ReadonlySet<PointId>): AxisEdge[] {
  const edges: AxisEdge[] = [];
  for (const [pointId, list] of scene.incidences) {
    if (covered.has(pointId)) continue;
    // Corners where a slanted straight edge arrives, and the anchors of curves:
    // no horizontal or vertical edge places them.
    const drawn = list
      .map((entry) => scene.entityById.get(entry.entityId))
      .filter((entity) => entity !== undefined && !entity.construction);
    const anchor = list.some((entry) => {
      const entity = scene.entityById.get(entry.entityId);
      if (!entity || entity.construction) return false;
      // A curve's ends and a circle's or arc's centre: placed like corners.
      return (
        ((entry.node === "start" || entry.node === "end") && entity.kind === "bezier") ||
        ((entry.node === "arcStart" || entry.node === "arcEnd") && entity.kind === "arc") ||
        (entry.node === "center" && (entity.kind === "circle" || entity.kind === "arc"))
      );
    });
    const line = drawn.find(
      (entity) =>
        entity?.kind === "line" &&
        Math.abs(entity.start.x - entity.end.x) > tolerance &&
        Math.abs(entity.start.y - entity.end.y) > tolerance,
    );
    const point = scene.points.get(pointId);
    const carrier = line ?? drawn[0];
    if (!point || !carrier) continue;
    if (!anchor && (!line || drawn.some((entity) => entity?.kind !== "line"))) continue;
    const along = axis === "x" ? point.y : point.x;
    edges.push({
      at: axis === "x" ? point.x : point.y,
      entityId: carrier.id,
      from: along,
      loop: undefined,
      material: 0,
      otherPointId: pointId,
      pointId,
      to: along,
    });
  }
  return edges;
}

/** Lines drawn in one direction, within this angle, belong to one parallel family. */
const parallelTolerance = (0.3 * Math.PI) / 180;

export type ParallelFamily = {
  /** The line whose two ends set the family's slope. */
  readonly lead: EntityId;
  /** The other lines, which keep the slope by a parallel relation. */
  readonly members: readonly EntityId[];
};

/** Slanted edges grouped by direction, like the diagonals of a hexagon. */
export function parallelFamilies(scene: Scene): ParallelFamily[] {
  const slanted = scene.entities.flatMap((entity) => {
    if (entity.kind !== "line" || entity.construction) return [];
    const dx = entity.end.x - entity.start.x;
    const dy = entity.end.y - entity.start.y;
    const length = Math.hypot(dx, dy);
    if (
      length < tolerance ||
      Math.abs(dx) < tolerance * length ||
      Math.abs(dy) < tolerance * length
    )
      return [];
    const angle = ((Math.atan2(dy, dx) % Math.PI) + Math.PI) % Math.PI;
    return [{ angle, id: entity.id }];
  });
  const families: { angle: number; ids: EntityId[] }[] = [];
  for (const line of slanted) {
    const family = families.find((candidate) => {
      const difference = Math.abs(candidate.angle - line.angle);
      return Math.min(difference, Math.PI - difference) <= parallelTolerance;
    });
    if (family) family.ids.push(line.id);
    else families.push({ angle: line.angle, ids: [line.id] });
  }
  return families.map((family) => ({ lead: family.ids[0]!, members: family.ids.slice(1) }));
}

/** Parallel relations Define layout adds, so each family keeps one slope. */
export function missingParallels(scene: Scene): [EntityId, EntityId][] {
  const pairs: [EntityId, EntityId][] = [];
  for (const family of parallelFamilies(scene))
    for (const member of family.members) {
      const held = (scene.constraintsByEntity.get(member) ?? []).some(
        (constraint) => constraint.type === "parallel",
      );
      if (!held) pairs.push([family.lead, member]);
    }
  return pairs;
}

function overlap(a: AxisEdge, b: AxisEdge) {
  return Math.min(a.to, b.to) - Math.max(a.from, b.from);
}

/** Width, gap or plain span between two parallel edges, with low first and high second. */
function classify(edges: readonly AxisEdge[], low: AxisEdge, high: AxisEdge): RuleKind {
  if (overlap(low, high) <= tolerance) return "span";
  const between = edges.some(
    (edge) =>
      edge !== low &&
      edge !== high &&
      edge.at > low.at + tolerance &&
      edge.at < high.at - tolerance &&
      Math.min(edge.to, low.to, high.to) - Math.max(edge.from, low.from, high.from) > tolerance,
  );
  if (between) return "span";
  // A bar: both sides face each other along at least a fifth of its thickness
  // (a rounded dot still counts).
  // A short stub beside a channel is not a width a designer would name.
  const bar = overlap(low, high) >= 0.2 * (high.at - low.at);
  if (bar && low.loop && low.loop === high.loop && low.material === 1 && high.material === -1)
    return "width";
  if (low.loop !== high.loop && low.material === -1 && high.material === 1) return "gap";
  return "span";
}

const rank: Record<RuleKind, number> = { gap: 1, span: 2, width: 0 };

/** The two points a linear dimension measures between. */
export function dimensionPoints(entry: SceneDimension): [PointId, PointId] | null {
  const constraint = entry.constraint;
  if (
    constraint.type !== "horizontalDistance" &&
    constraint.type !== "verticalDistance" &&
    constraint.type !== "distance"
  )
    return null;
  return [constraint.targets[0].pointId, constraint.targets[1].pointId];
}

type AxisPlan = {
  readonly axis: Axis;
  readonly edges: readonly AxisEdge[];
  readonly levels: readonly number[][];
  readonly levelOf: readonly number[];
  readonly byPoint: ReadonlyMap<PointId, number>;
  /** Edges an existing size or alignment already holds; they keep their own rule. */
  readonly held: Set<number>;
  readonly find: (level: number) => number;
  readonly union: (a: number, b: number) => boolean;
};

/** Levels on one axis: edges (and lone corners) that share a coordinate. */
function axisPlan(scene: Scene, axis: Axis): AxisPlan {
  const lines = axisEdges(scene, axis);
  const covered = new Set(lines.flatMap((edge) => [edge.pointId, edge.otherPointId]));
  const edges = [...lines, ...pointEdges(scene, axis, covered)];
  const levelOf = edges.map(() => -1);
  const levels: number[][] = [];
  edges.forEach((edge, index) => {
    const found = levels.findIndex((level) => Math.abs(edges[level[0]!]!.at - edge.at) < tolerance);
    if (found >= 0) {
      levels[found]!.push(index);
      levelOf[index] = found;
    } else {
      levelOf[index] = levels.length;
      levels.push([index]);
    }
  });
  // Union-find over levels: a level is tied once a chain of rules reaches it.
  const parent = levels.map((_, index) => index);
  const find = (index: number): number => {
    while (parent[index] !== index) index = parent[index] = parent[parent[index]!]!;
    return index;
  };
  const union = (a: number, b: number) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA === rootB) return false;
    parent[rootA] = rootB;
    return true;
  };
  const byPoint = new Map<PointId, number>();
  edges.forEach((edge, index) => {
    byPoint.set(edge.pointId, index);
    byPoint.set(edge.otherPointId, index);
  });
  const held = new Set<number>();
  const holdBetween = (first: PointId, second: PointId) => {
    const a = byPoint.get(first);
    const b = byPoint.get(second);
    if (a === undefined || b === undefined) return;
    held.add(a);
    held.add(b);
    union(levelOf[a]!, levelOf[b]!);
  };
  const type = axis === "x" ? "horizontalDistance" : "verticalDistance";
  for (const entry of scene.dimensions) {
    if (entry.constraint.type !== type) continue;
    const points = dimensionPoints(entry);
    if (points) holdBetween(points[0], points[1]);
  }
  const alignType = axis === "x" ? "alignVertical" : "alignHorizontal";
  for (const constraint of scene.doc.sketch.constraints)
    if (constraint.type === alignType)
      holdBetween(constraint.targets[0].pointId, constraint.targets[1].pointId);
  return { axis, byPoint, edges, find, held, levelOf, levels, union };
}

/**
 * The fewest width, gap and span dimensions that tie every straight edge to
 * the others: a spanning tree over "levels" (edges on one line) on both axes,
 * preferring widths, then gaps, then short spans. Edges and corners that share
 * a line align with it. A slanted edge that keeps its slope by a parallel
 * relation ties its two ends on one axis as soon as they are tied on the
 * other, so no size is ever added that the slopes already imply.
 */
export function planLayoutLock(scene: Scene): LayoutLink[] {
  const links: LayoutLink[] = [];
  const plans = { x: axisPlan(scene, "x"), y: axisPlan(scene, "y") };
  const levelOf = (plan: AxisPlan, pointId: PointId) => {
    const edge = plan.byPoint.get(pointId);
    return edge === undefined ? undefined : plan.levelOf[edge];
  };
  const slopes = parallelFamilies(scene).flatMap((family) =>
    family.members.flatMap((entityId) => {
      const line = scene.entityById.get(entityId);
      if (line?.kind !== "line") return [];
      const ends = (plan: AxisPlan) => [
        levelOf(plan, line.startPointId),
        levelOf(plan, line.endPointId),
      ];
      const [xa, xb] = ends(plans.x);
      const [ya, yb] = ends(plans.y);
      if (xa === undefined || xb === undefined || ya === undefined || yb === undefined) return [];
      return [{ used: false, xa, xb, ya, yb }];
    }),
  );
  /** Ties what the slopes imply, until nothing changes. */
  const propagate = () => {
    for (let changed = true; changed;) {
      changed = false;
      for (const slope of slopes) {
        if (slope.used) continue;
        const x = plans.x.find(slope.xa) === plans.x.find(slope.xb);
        const y = plans.y.find(slope.ya) === plans.y.find(slope.yb);
        if (!x && !y) continue;
        slope.used = true;
        if (x && !y) changed = plans.y.union(slope.ya, slope.yb) || changed;
        if (y && !x) changed = plans.x.union(slope.xa, slope.xb) || changed;
      }
    }
  };
  propagate();

  type Candidate = { plan: AxisPlan; a: number; b: number; kind: RuleKind; distance: number };
  const candidates: Candidate[] = [];
  const betweenGaps = new Set<string>();
  for (const plan of [plans.x, plans.y]) {
    const { edges } = plan;
    const own: Candidate[] = [];
    for (let i = 0; i < edges.length; i += 1)
      for (let j = i + 1; j < edges.length; j += 1) {
        if (plan.levelOf[i] === plan.levelOf[j]) continue;
        const first = edges[i]!;
        const second = edges[j]!;
        const [low, high] = first.at < second.at ? [first, second] : [second, first];
        own.push({
          a: i,
          b: j,
          distance: Math.abs(first.at - second.at),
          kind: classify(edges, low, high),
          plan,
        });
      }
    // A piece between two gaps (the foot between the dot and the leg) takes its
    // size from those gaps; pinning its width too would squeeze its neighbours.
    const gapEdges = new Set<number>();
    for (const candidate of own)
      if (candidate.kind === "gap") {
        gapEdges.add(candidate.a);
        gapEdges.add(candidate.b);
      }
    for (const candidate of own)
      if (candidate.kind === "width" && gapEdges.has(candidate.a) && gapEdges.has(candidate.b)) {
        candidate.kind = "span";
        betweenGaps.add(`${plan.axis}${candidate.a}`);
        betweenGaps.add(`${plan.axis}${candidate.b}`);
      }
    candidates.push(...own);
  }
  // Its edges only follow their gaps; other pieces are placed from anything else first.
  const order = (candidate: Candidate) =>
    rank[candidate.kind] +
    (candidate.kind === "span" &&
    (betweenGaps.has(`${candidate.plan.axis}${candidate.a}`) ||
      betweenGaps.has(`${candidate.plan.axis}${candidate.b}`))
      ? 1
      : 0);
  candidates.sort((p, q) => order(p) - order(q) || p.distance - q.distance);

  const link = (plan: AxisPlan, a: number, b: number, kind: LayoutLink["kind"]) => {
    const first = plan.edges[a]!;
    const second = plan.edges[b]!;
    const [low, high] = first.at < second.at ? [first, second] : [second, first];
    links.push({
      axis: plan.axis,
      first: low.pointId,
      kind,
      second: high.pointId,
      value: high.at - low.at,
    });
  };
  // One edge per level carries every size of that level, so the level moves as one.
  const representatives = { x: new Map<number, number>(), y: new Map<number, number>() };
  const repOf = (plan: AxisPlan, edge: number) => {
    const map = representatives[plan.axis];
    const level = plan.levelOf[edge]!;
    if (!map.has(level)) map.set(level, edge);
    return map.get(level)!;
  };
  for (const candidate of candidates) {
    const { plan } = candidate;
    if (!plan.union(plan.levelOf[candidate.a]!, plan.levelOf[candidate.b]!)) continue;
    link(plan, repOf(plan, candidate.a), repOf(plan, candidate.b), candidate.kind);
    propagate();
  }
  // Other edges and corners on a shared line align with the one that carries it.
  for (const plan of [plans.x, plans.y])
    for (const sharing of plan.levels) {
      if (sharing.length < 2) continue;
      const rep =
        sharing.find(
          (member) => representatives[plan.axis].get(plan.levelOf[member]!) === member,
        ) ?? sharing[0]!;
      for (const member of sharing)
        if (member !== rep && !plan.held.has(member)) link(plan, member, rep, "align");
    }
  links.push(...handleLinks(scene));
  return links;
}

/** Drawn circles and arcs whose radius nothing sets yet. */
export function missingRadii(scene: Scene): EntityId[] {
  const sized = new Set(
    scene.dimensions.flatMap((entry) =>
      entry.constraint.type === "radius" || entry.constraint.type === "diameter"
        ? [entry.constraint.targets[0].entityId]
        : [],
    ),
  );
  return scene.entities.flatMap((entity) =>
    (entity.kind === "circle" || entity.kind === "arc") &&
    !entity.construction &&
    !sized.has(entity.id)
      ? [entity.id]
      : [],
  );
}

/**
 * Each curve handle keeps its reach from its anchor: an alignment when it is
 * horizontal or vertical, otherwise its horizontal and vertical extent. A
 * smoothness relation may already imply one; the engine then keeps that size
 * as a reference instead of over-constraining.
 */
function handleLinks(scene: Scene): LayoutLink[] {
  const held = new Set<PointId>();
  for (const entry of scene.dimensions) {
    const points = dimensionPoints(entry);
    if (points) points.forEach((pointId) => held.add(pointId));
  }
  const links: LayoutLink[] = [];
  for (const entity of scene.entities) {
    if (entity.kind !== "bezier" || entity.construction) continue;
    for (const [anchorId, anchor, controlId, control] of [
      [entity.startPointId, entity.start, entity.control1PointId, entity.control1],
      [entity.endPointId, entity.end, entity.control2PointId, entity.control2],
    ] as const) {
      if (held.has(controlId) || Math.hypot(control.x - anchor.x, control.y - anchor.y) < tolerance)
        continue;
      for (const axis of ["x", "y"] as const) {
        const delta = control[axis] - anchor[axis];
        const [first, second] = delta >= 0 ? [anchorId, controlId] : [controlId, anchorId];
        links.push({
          axis,
          first,
          kind: Math.abs(delta) < tolerance ? "align" : "span",
          second,
          value: Math.abs(delta),
        });
      }
    }
  }
  return links;
}

export function layoutCommand(link: LayoutLink): CoreCommand {
  if (link.kind === "align")
    return {
      payload: {
        additions: [
          {
            targets: [
              { kind: "point", pointId: link.first },
              { kind: "point", pointId: link.second },
            ],
            type: link.axis === "x" ? "alignVertical" : "alignHorizontal",
          },
        ],
      },
      type: "addGeometricConstraints",
    };
  return {
    payload: {
      first: { kind: "point", pointId: link.first },
      mode: link.axis === "x" ? "horizontal" : "vertical",
      role: "reference-if-redundant",
      second: { kind: "point", pointId: link.second },
    },
    type: "addLinearDimension",
  };
}

/** What an axis dimension measures: a width, a gap, or another span. */
export function dimensionKind(scene: Scene, entry: SceneDimension): RuleKind | null {
  const axis =
    entry.constraint.type === "horizontalDistance"
      ? "x"
      : entry.constraint.type === "verticalDistance"
        ? "y"
        : null;
  const points = dimensionPoints(entry);
  if (!axis || !points) return null;
  const edges = axisEdges(scene, axis);
  const edgeOf = (pointId: PointId) =>
    edges.find((edge) => edge.pointId === pointId || edge.otherPointId === pointId);
  const a = edgeOf(points[0]);
  const b = edgeOf(points[1]);
  if (!a || !b || Math.abs(a.at - b.at) < tolerance) return null;
  const [low, high] = a.at < b.at ? [a, b] : [b, a];
  return classify(edges, low, high);
}

/** The word for what a dimension measures: Gap, Width, Height, Length, Radius, Diameter, Angle. */
export function sizeWord(scene: Scene, entry: SceneDimension): string {
  switch (entry.constraint.type) {
    case "radius":
      return "Radius";
    case "diameter":
      return "Diameter";
    case "angle":
      return "Angle";
    case "horizontalDistance":
      return dimensionKind(scene, entry) === "gap" ? "Gap" : "Width";
    case "verticalDistance":
      return dimensionKind(scene, entry) === "gap" ? "Gap" : "Height";
    default:
      return "Length";
  }
}

export type RuleSuggestion =
  | {
      readonly type: "link";
      readonly key: string;
      readonly kind: RuleKind | "corner";
      readonly value: number;
      readonly dimensionIds: readonly DimensionId[];
      /** Rounded corners in the group (corner radii live on points). */
      readonly pointIds: readonly PointId[];
      readonly name: string;
    }
  | {
      /** Corners that wrap a neighbour's corner: radius = that corner + the gap. */
      readonly type: "formula";
      readonly key: string;
      readonly value: number;
      readonly dimensionIds: readonly DimensionId[];
      readonly pointIds: readonly PointId[];
      readonly expression: string;
    };

const defaultNames: Record<RuleKind | "corner", string> = {
  corner: "corner",
  gap: "gap",
  span: "size",
  width: "module",
};

/**
 * Plain sizes that repeat: "5 gaps are 10", "8 corners are 5". Linking them
 * to one name turns a coincidence into a rule the mark keeps.
 */
export function suggestRules(scene: Scene): RuleSuggestion[] {
  return [...linkSuggestions(scene), ...channelSuggestions(scene)];
}

/** Rounded corners that share a center with a smaller one: they keep a channel around it. */
function wrappingCorners(scene: Scene): Map<PointId, PointId> {
  const wraps = new Map<PointId, PointId>();
  const roundings = [...scene.roundings.values()];
  for (const outer of roundings)
    for (const inner of roundings)
      if (
        inner !== outer &&
        inner.radius < outer.radius - 1e-6 &&
        Math.hypot(inner.center.x - outer.center.x, inner.center.y - outer.center.y) < 1e-4
      )
        wraps.set(outer.pointId, inner.pointId);
  return wraps;
}

/** Values a formula can read by name, from the table and named dimensions. */
function namedValues(scene: Scene): { name: string; value: number }[] {
  const table = evaluateParameterTable(scene.doc.sketch.parameters);
  return [
    ...(table.ok ? [...table.values].map(([name, value]) => ({ name, value })) : []),
    ...scene.dimensions.flatMap((entry) =>
      entry.dimension.name && entry.driving && entry.constraint.type !== "angle"
        ? [{ name: entry.dimension.name, value: entry.value }]
        : [],
    ),
  ];
}

/**
 * Concentric corners whose radii differ by a named value (the gap): the outer
 * one should follow `inner + gap`, or the channel changes width.
 */
function channelSuggestions(scene: Scene): RuleSuggestion[] {
  const named = namedValues(scene);
  if (named.length === 0) return [];
  const groups = new Map<string, { value: number; ids: PointId[]; expression: string }>();
  for (const [outerId, innerId] of wrappingCorners(scene)) {
    const outer = scene.cornerSpecs.get(outerId);
    const inner = scene.cornerSpecs.get(innerId);
    if (!outer || !inner || outer.expression !== undefined) continue;
    const difference = outer.radius - inner.radius;
    const parameter = named.find((entry) => Math.abs(entry.value - difference) < 1e-4);
    const innerName = cornerParameter(inner.expression);
    // Wait until the wrapped corner has a name, so the formula reads `corner + gap`.
    if (!parameter || !innerName || innerName === parameter.name) continue;
    const expression = `${innerName} + ${parameter.name}`;
    const group = groups.get(expression) ?? { expression, ids: [], value: outer.radius };
    group.ids.push(outerId);
    groups.set(expression, group);
  }
  return [...groups.values()].map((group) => ({
    dimensionIds: [],
    expression: group.expression,
    key: `formula:${group.expression}`,
    pointIds: group.ids,
    type: "formula" as const,
    value: group.value,
  }));
}

function linkSuggestions(scene: Scene): RuleSuggestion[] {
  const groups = new Map<
    string,
    { kind: RuleKind | "corner"; value: number; ids: DimensionId[]; points: PointId[] }
  >();
  for (const entry of scene.dimensions) {
    if (!entry.driving || entry.dimension.name || entry.dimension.expression !== undefined)
      continue;
    const kind = dimensionKind(scene, entry);
    if (!kind || kind === "span") continue;
    const key = `${kind}:${entry.value.toFixed(4)}`;
    const group = groups.get(key) ?? { ids: [], kind, points: [], value: entry.value };
    group.ids.push(entry.dimension.id);
    groups.set(key, group);
  }
  // A corner that wraps another is a formula (`corner + gap`), not its own size.
  const wrapping = wrappingCorners(scene);
  for (const [pointId, spec] of scene.cornerSpecs) {
    if (spec.expression !== undefined || wrapping.has(pointId)) continue;
    const key = `corner:${spec.radius.toFixed(4)}`;
    const group = groups.get(key) ?? { ids: [], kind: "corner", points: [], value: spec.radius };
    group.points.push(pointId);
    groups.set(key, group);
  }
  const taken = new Set(namedValues(scene).map((entry) => entry.name));
  return [...groups.entries()]
    .filter(([, group]) => group.ids.length + group.points.length >= 2)
    .sort((a, b) => b[1].ids.length + b[1].points.length - (a[1].ids.length + a[1].points.length))
    .map(([key, group]) => {
      // A second group of corners is named by its size (corner_11), which reads better than corner_2.
      let name = defaultNames[group.kind];
      if (taken.has(name) && group.kind === "corner")
        name = `corner_${String(Number(group.value.toFixed(2))).replace(".", "_")}`;
      for (let index = 2; taken.has(name); index += 1)
        name = `${defaultNames[group.kind]}_${index}`;
      taken.add(name);
      return {
        dimensionIds: group.ids,
        key,
        kind: group.kind,
        name,
        pointIds: group.points,
        type: "link" as const,
        value: group.value,
      };
    });
}
