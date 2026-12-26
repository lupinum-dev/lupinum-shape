import {
  analyzeConstruction,
  modPi,
  tierOf,
  type ConstructionAnalysis,
  type Relation,
  type Tier,
} from "../analysis/analyzeConstruction";
import { tightShare, type EdgeSource, type MarkFrame } from "../analysis/outline";
import { applyCommands, type StepAuthor, type Step } from "../commands/applyCommands";
import type { CoreCommand } from "../commands/commandHandler";
import type { AddGeometricConstraintInput } from "../commands/handlers/addGeometricConstraintsHandler";
import type { EntityId, PointId } from "../model/ids";
import { resolveEntities } from "../model/resolveEntity";
import type { ShapeDocument } from "../model/shapeDocument";
import type { CoreTransaction } from "../schema/transaction";
import { decodeDimensionalConstraintId, decodeDimensionId } from "../schema/ids";
import { fitCurve } from "./fitCurve";
import { outlineOf, outlineShift } from "./outlineShift";

export type ProposalKind =
  | "arc"
  | "line"
  | "circle"
  | "radius"
  | "center"
  | "axis"
  | "parallel"
  | "gap"
  | "weight"
  | "mirror"
  | "rotation";

/** A rule the drawing nearly follows, and the commands that make it exact and keep it. */
export type Proposal = {
  /** Stable for the same drawing: kind and members. */
  readonly id: string;
  readonly kind: ProposalKind;
  /** What accepting it does, in words: "Make this curve an arc of r 60". */
  readonly title: string;
  readonly tier: Tier;
  /** Largest departure from the rule today, in model units (radians for angles). */
  readonly deviation: number;
  /** The geometry it touches, for highlighting. */
  readonly members: readonly EntityId[];
  readonly commands: readonly (CoreCommand | ((document: ShapeDocument) => CoreCommand | null))[];
  /** Proposals that must be applied first (a curve must become an arc before arcs share a circle). */
  readonly dependsOn: readonly string[];
};

/**
 * Everything "Make exact" can offer for a drawn or imported mark, in the order it applies:
 * curves that are arcs or lines first, then the rules the fitted drawing nearly follows. Nothing
 * here changes the document; `applyProposals` does, as one undo step.
 */
export function proposeExact(document: ShapeDocument): Proposal[] {
  // The rules are read from the drawing as it will be once its curves are arcs and lines: the
  // analysis fits them on the fly, so nothing is solved until the designer accepts.
  const analysis = analyzeConstruction(document, { fitCurves: true });
  const curves = curveProposals(document, analysis);
  const curveOf = new Map(
    curves.flatMap((proposal) => proposal.members.map((id) => [id, proposal.id])),
  );
  const needs = (entities: readonly EntityId[]) => [
    ...new Set(entities.flatMap((id) => (curveOf.has(id) ? [curveOf.get(id)!] : []))),
  ];
  const replaced = new Set(curveOf.keys());
  const kept = keptRules(document);
  return [
    ...curves,
    ...ruleProposals(document, analysis, needs, replaced).filter((proposal) => !kept(proposal)),
  ];
}

/**
 * Whether the document already keeps a proposed rule: its circles already share a centre or a
 * radius, its lines are already parallel, its mirror pairs are already symmetric. Offering it
 * again would add a rule that fights the one that is there.
 */
function keptRules(document: ShapeDocument) {
  const groups = (type: "concentric" | "equal" | "parallel") => {
    const parent = new Map<string, string>();
    const find = (id: string): string => {
      const up = parent.get(id) ?? id;
      if (up === id) return id;
      const root = find(up);
      parent.set(id, root);
      return root;
    };
    for (const constraint of document.sketch.constraints) {
      if (constraint.type !== type) continue;
      const ids = constraint.targets.flatMap((target) =>
        target.kind === "entity" ? [target.entityId] : [],
      );
      for (const id of ids.slice(1)) parent.set(find(id), find(ids[0]!));
    }
    return (ids: readonly string[]) =>
      ids.length > 1 && ids.every((id) => find(id) === find(ids[0]!));
  };
  const concentric = groups("concentric");
  const equal = groups("equal");
  const parallel = groups("parallel");
  const symmetric = new Set(
    document.sketch.constraints.flatMap((constraint) =>
      constraint.type === "symmetric" ? constraint.points : [],
    ),
  );
  const rotational = document.sketch.constraints.some(
    (constraint) => constraint.type === "rotational",
  );
  return (proposal: Proposal) => {
    if (proposal.kind === "circle" || proposal.kind === "center")
      return concentric(proposal.members);
    if (proposal.kind === "radius") return equal(proposal.members);
    if (proposal.kind === "parallel") return parallel(proposal.members);
    if (proposal.kind === "mirror") return symmetric.size > 0;
    if (proposal.kind === "rotation") return rotational;
    return false;
  };
}

/** What "Make all exact" applies: rules that are exact or tight. Loose ones need a look first. */
export function confidentProposals(proposals: readonly Proposal[]): string[] {
  // A rule built on a loose one (one radius for curves that are only roughly arcs) is loose too.
  const confident = new Set<string>();
  for (const proposal of proposals)
    if (proposal.tier !== "loose" && proposal.dependsOn.every((id) => confident.has(id)))
      confident.add(proposal.id);
  return [...confident];
}

export type ApplyProposalsResult =
  | {
      readonly status: "committed";
      readonly after: ShapeDocument;
      readonly step: Step;
      readonly applied: readonly string[];
      readonly skipped: readonly { readonly id: string; readonly message: string }[];
      /**
       * The most the outline changed: the larger of how far any point moved and how far an
       * applied rule's curve was from its exact shape. In model units.
       */
      readonly largestChange: number;
    }
  | {
      readonly status: "no-op";
      readonly skipped: readonly { readonly id: string; readonly message: string }[];
    };

/**
 * Applies the chosen proposals (and what they depend on) as one undo step. A rule the solver
 * refuses, because it fights one already applied, is skipped and reported; the rest still apply.
 * A rule that would move the drawing by more than 1 % of its size is skipped too: making a rule
 * exact must not visibly change the mark.
 */
export function applyProposals(
  document: ShapeDocument,
  proposals: readonly Proposal[],
  ids: readonly string[],
  author: StepAuthor = "designer",
  options: {
    /** How far the outline may move, as a share of the mark's diagonal. */
    readonly limit?: number;
    /** The drawing that moves are measured from; earlier rounds' changes count too. */
    readonly origin?: ShapeDocument;
    /** Also measure the filled outline itself, not only the points that define it. */
    readonly outline?: boolean;
  } = {},
): ApplyProposalsResult {
  const origin = options.origin ?? document;
  const originOutline = options.outline ? outlineOf(origin) : null;
  const tightAngle = (1 * Math.PI) / 180;
  const smoothBefore = new Set(
    [...joinKinks(origin)].flatMap(([pointId, kink]) => (kink <= tightAngle ? [pointId] : [])),
  );
  const byId = new Map(proposals.map((proposal) => [proposal.id, proposal]));
  const chosen = new Set<string>();
  const add = (id: string) => {
    if (chosen.has(id)) return;
    chosen.add(id);
    for (const dependency of byId.get(id)?.dependsOn ?? []) add(dependency);
  };
  for (const id of ids) add(id);
  let current = document;
  const xs = origin.sketch.points.map((point) => point.x);
  const ys = origin.sketch.points.map((point) => point.y);
  const limit =
    (options.limit ?? 1e-2) *
    (Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) || 1);
  const transactions: CoreTransaction[] = [];
  const applied: string[] = [];
  const skipped: { id: string; message: string }[] = [];
  let largestChange = 0;
  for (const proposal of proposals) {
    if (!chosen.has(proposal.id)) continue;
    if (proposal.dependsOn.some((id) => !applied.includes(id))) {
      skipped.push({ id: proposal.id, message: "A rule it builds on was not applied" });
      continue;
    }
    const result = applyCommands(current, proposal.commands, { author, commandIdPrefix: "exact" });
    if (result.status === "committed") {
      // The point that moved furthest since the start, the curve's own distance from the exact
      // shape it becomes, and how far the filled outline itself moved: the largest counts.
      const moved = Math.max(
        largestMove(origin, result.after),
        proposal.deviation,
        originOutline ? outlineShift(originOutline, outlineOf(result.after), limit) : 0,
      );
      if (moved > limit) {
        skipped.push({
          id: proposal.id,
          message: `It would move the outline by ${round(moved)}; check it on its own`,
        });
        continue;
      }
      // A curve that flowed must still flow: an arc fitted on its own can meet its neighbour
      // at a slight angle, a corner the drawing never had.
      const kinked = [...joinKinks(result.after)].some(
        ([pointId, kink]) => smoothBefore.has(pointId) && kink > tightAngle,
      );
      if (kinked) {
        skipped.push({
          id: proposal.id,
          message: "It would put a corner in a smooth curve, so the curve stays as drawn",
        });
        continue;
      }
      transactions.push(...result.step.transactions);
      largestChange = Math.max(largestChange, moved);
      current = result.after;
      applied.push(proposal.id);
    } else if (result.status === "rejected")
      skipped.push({ id: proposal.id, message: plainRefusal(result.message) });
    else applied.push(proposal.id);
  }
  if (transactions.length === 0) return { status: "no-op", skipped };
  return {
    status: "committed",
    after: current,
    step: {
      label: `Make exact: ${applied.length} ${applied.length === 1 ? "rule" : "rules"}`,
      author,
      transactions,
    },
    applied,
    skipped,
    largestChange,
  };
}

/**
 * "Make all safe rules exact": applies the confident proposals, then looks again, because a rule
 * made exact can turn the next one from tight to exact (one radius makes two centres coincide).
 * Up to four rounds, as one undo step. Studio, the agent and the benchmark all call this.
 *
 * Safe means no point of the outline ends further from the drawing than the tight tolerance
 * (0.2 % of the mark), counted from where the designer started: small moves add up, and on a
 * thin ring a few moves under 1 % each changed it visibly. Distance, not area: an invisible
 * 0.05 move on a thin ring costs 1 % of its area. A rule refused once is not tried again in
 * the same call; it stays in the list for the designer to look at.
 */
export function makeExact(
  document: ShapeDocument,
  options: { readonly author?: StepAuthor; readonly ignored?: ReadonlySet<string> } = {},
): ApplyProposalsResult {
  const author = options.author ?? "designer";
  let current = document;
  const transactions: CoreTransaction[] = [];
  const applied: string[] = [];
  const skipped: { id: string; message: string }[] = [];
  let largestChange = 0;
  const refused = new Set<string>();
  for (let round = 0; round < 4; round += 1) {
    const offered = proposeExact(current).filter(
      (proposal) => !options.ignored?.has(proposal.id) && !refused.has(proposal.id),
    );
    const chosen = confidentProposals(offered);
    if (!chosen.length) break;
    const result = applyProposals(current, offered, chosen, author, {
      limit: tightShare,
      origin: document,
      outline: true,
    });
    for (const skip of result.skipped) refused.add(skip.id);
    skipped.push(...result.skipped);
    if (result.status === "no-op") break;
    transactions.push(...result.step.transactions);
    applied.push(...result.applied);
    largestChange = Math.max(largestChange, result.largestChange);
    current = result.after;
  }
  if (transactions.length === 0) return { status: "no-op", skipped };
  return {
    status: "committed",
    after: current,
    step: {
      label: `Make exact: ${applied.length} ${applied.length === 1 ? "rule" : "rules"}`,
      author,
      transactions,
    },
    applied,
    skipped,
    largestChange,
  };
}

/** One relation from the first member to each other member, applied as one batch. */
function pairsWithFirst(
  type: "equal" | "parallel",
  ids: readonly EntityId[],
): AddGeometricConstraintInput[] {
  return ids.slice(1).map((id) => ({
    type,
    targets: [
      { kind: "entity", entityId: ids[0]! },
      { kind: "entity", entityId: id },
    ],
  }));
}

/**
 * The angle at each join where exactly two drawn pieces meet, by their shared point: 0 where
 * the outline flows on, larger at a corner.
 */
function joinKinks(document: ShapeDocument) {
  const directions = new Map<string, { x: number; y: number }[]>();
  const add = (pointId: string, x: number, y: number) => {
    const length = Math.hypot(x, y);
    if (length <= 1e-12) return;
    directions.set(pointId, [...(directions.get(pointId) ?? []), { x: x / length, y: y / length }]);
  };
  for (const entity of resolveEntities(document.sketch)) {
    if (entity.construction) continue;
    if (entity.kind === "line") {
      const dx = entity.end.x - entity.start.x;
      const dy = entity.end.y - entity.start.y;
      add(entity.startPointId, dx, dy);
      add(entity.endPointId, dx, dy);
    } else if (entity.kind === "arc") {
      add(
        entity.startPointId,
        -(entity.start.y - entity.center.y),
        entity.start.x - entity.center.x,
      );
      add(entity.endPointId, -(entity.end.y - entity.center.y), entity.end.x - entity.center.x);
    } else if (entity.kind === "bezier") {
      add(
        entity.startPointId,
        entity.control1.x - entity.start.x,
        entity.control1.y - entity.start.y,
      );
      add(entity.endPointId, entity.end.x - entity.control2.x, entity.end.y - entity.control2.y);
    }
  }
  const kinks = new Map<string, number>();
  for (const [pointId, [a, b, ...rest]] of directions)
    if (a && b && rest.length === 0)
      kinks.set(pointId, Math.asin(Math.min(1, Math.abs(a.x * b.y - a.y * b.x))));
  return kinks;
}

/** Why the solver refused a rule, in the words a designer acts on. */
function plainRefusal(message: string) {
  if (/region|contour/i.test(message))
    return "It would damage a filled outline, so the original stays";
  if (/conflict|redundant|over|residual/i.test(message))
    return "It fights a rule already there, so the drawing stays as it is";
  return message;
}

// ------------------------------------------------------------------ curves

function curveProposals(document: ShapeDocument, analysis: ConstructionAnalysis): Proposal[] {
  const { frame } = analysis;
  // Curves that are pieces of one circle (the quarters of a ring) become arcs about that circle's
  // centre, not each about its own: arcs on one centre meet tangent, arcs fitted one by one meet
  // at a slight angle where the drawing flowed.
  const shared = new Map<string, { x: number; y: number }>();
  for (const circle of analysis.circles) {
    const ids = circle.sources.flatMap((source) =>
      source.kind === "entity" ? [source.entityId] : [],
    );
    if (circle.origin !== "corner" && ids.length >= 2)
      for (const id of ids) shared.set(id, circle.center);
  }
  return resolveEntities(document.sketch).flatMap((entity): Proposal[] => {
    if (entity.kind !== "bezier" || entity.construction) return [];
    const own = fitCurve(entity);
    const common = own.kind === "arc" ? shared.get(entity.id) : undefined;
    // The arc's ends must sit one radius from its centre, so the shared centre is moved onto the
    // line of points equally far from both ends: the closest such point.
    const center = common && onBisector(common, entity.start, entity.end);
    const fit = own.kind === "arc" && center ? { ...own, center } : own;
    const tier = tierOf(fit.deviation, frame);
    if (!tier) return [];
    if (fit.kind === "line")
      return [
        {
          id: `line:${entity.id}`,
          kind: "line",
          title: "Make this curve a straight line",
          tier,
          deviation: fit.deviation,
          members: [entity.id],
          commands: [
            { type: "replaceCurve", payload: { entityId: entity.id, with: { kind: "line" } } },
          ],
          dependsOn: [],
        },
      ];
    return [
      {
        id: `arc:${entity.id}`,
        kind: "arc",
        title: `Make this curve an arc of r ${round(fit.radius)}`,
        tier,
        deviation: fit.deviation,
        members: [entity.id],
        commands: [
          {
            type: "replaceCurve",
            payload: {
              entityId: entity.id,
              with: { kind: "arc", center: fit.center, sweepDirection: fit.sweepDirection },
            },
          },
        ],
        dependsOn: [],
      },
    ];
  });
}

/** The point equally far from `a` and `b` that is nearest to `p`. */
function onBisector(
  p: { x: number; y: number },
  a: { x: number; y: number },
  b: { x: number; y: number },
) {
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (length <= 1e-12) return null;
  const u = { x: -dy / length, y: dx / length };
  const along = (p.x - mid.x) * u.x + (p.y - mid.y) * u.y;
  return { x: mid.x + along * u.x, y: mid.y + along * u.y };
}

// ------------------------------------------------------------------ rules

function ruleProposals(
  document: ShapeDocument,
  analysis: ConstructionAnalysis,
  needs: (entities: readonly EntityId[]) => string[],
  /** Curves that will become arcs or lines: their control points will be gone. */
  replaced: ReadonlySet<EntityId>,
): Proposal[] {
  const { frame, circles } = analysis;
  const proposals: Proposal[] = [];
  const entityIds = (sources: readonly EdgeSource[]) =>
    sources.flatMap((source) => (source.kind === "entity" ? [source.entityId] : []));
  // A circle class drawn as several arcs: they keep one centre and one radius.
  const representative = (index: number) => entityIds(circles[index]!.sources)[0];

  for (const circle of circles) {
    const ids = entityIds(circle.sources);
    if (circle.origin === "corner" || circle.construction || ids.length < 2) continue;
    proposals.push({
      id: `circle:${ids.join(",")}`,
      kind: "circle",
      title: `Keep ${ids.length} arcs on one circle of r ${round(circle.radius)}`,
      tier: "tight",
      deviation: 0,
      members: ids,
      // One centre is enough: arcs that share their ends and a centre share the radius too, and
      // an extra equal-radius rule would fight that.
      commands: [{ type: "applyConcentricConstraint", payload: { entityIds: ids } }],
      dependsOn: needs(ids),
    });
  }

  const relations = analysis.relations.filter((relation) => relation.provenance === "observed");
  for (const relation of relations) {
    if (relation.kind === "radius") {
      const ids = relation.circles.flatMap((index) => {
        const id = representative(index);
        return id && circles[index]!.origin !== "corner" ? [id] : [];
      });
      if (ids.length < 2) continue;
      proposals.push({
        id: `radius:${ids.join(",")}`,
        kind: "radius",
        title: `Give ${ids.length} circles one radius: r ${round(relation.radius)}`,
        tier: relation.tier,
        deviation: relation.deviation,
        members: ids,
        // One command, so the group solves once: pair by pair, a dozen circles took a minute.
        commands: [
          {
            type: "addGeometricConstraints",
            payload: { additions: pairsWithFirst("equal", ids) },
          },
        ],
        dependsOn: needs(ids),
      });
    } else if (relation.kind === "centre") {
      const ids = relation.circles.flatMap((index) => {
        const id = representative(index);
        return id && circles[index]!.origin !== "corner" ? [id] : [];
      });
      if (ids.length < 2) continue;
      proposals.push({
        id: `center:${ids.join(",")}`,
        kind: "center",
        title: `Put ${ids.length} circles on one center`,
        tier: relation.tier,
        deviation: relation.deviation,
        members: ids,
        commands: [{ type: "applyConcentricConstraint", payload: { entityIds: ids } }],
        dependsOn: needs(ids),
      });
    }
  }

  proposals.push(...lineProposals(document, frame, needs));
  proposals.push(...stripProposals(document, relations, needs));
  // Symmetry early: it is the mark's main structure, and a mirror applied after equal radii and
  // parallels fights the rest those rules leave. Upright and level lines go before it; a mirror
  // already implies some of them, and the solver refuses a rule that is implied.
  const symmetry: Proposal[] = [];
  const mirror = relations.find(
    (relation): relation is Extract<Relation, { kind: "mirror" }> => relation.kind === "mirror",
  );
  if (mirror && analysis.outline.edges.length > 4) {
    const proposal = mirrorProposal(document, mirror, frame, replaced);
    if (proposal) symmetry.push({ ...proposal, dependsOn: needs(proposal.members) });
  }
  const rotation = relations
    .filter(
      (relation): relation is Extract<Relation, { kind: "rotation" }> =>
        relation.kind === "rotation",
    )
    .sort((a, b) => b.order - a.order)[0];
  if (rotation) {
    const proposal = rotationProposal(document, rotation, frame, replaced);
    if (proposal) symmetry.push({ ...proposal, dependsOn: needs(proposal.members) });
  }
  // Gaps and stem weights go before it too: once halves are tied, a gap measure is implied and
  // a driving dimension on it is refused.
  const early = proposals.filter(
    (proposal) => proposal.kind === "axis" || proposal.kind === "gap" || proposal.kind === "weight",
  );
  return [...early, ...symmetry, ...proposals.filter((proposal) => !early.includes(proposal))];
}

/**
 * Turns an almost-rotational mark (a pinwheel, three blades) into an exact one: each point is
 * tied to the next one round the centre by the turn, orbit by orbit, about a construction
 * circle's centre. The circle stays as the construction the pattern turns on.
 */
function rotationProposal(
  document: ShapeDocument,
  rotation: Extract<Relation, { kind: "rotation" }>,
  frame: MarkFrame,
  replaced: ReadonlySet<EntityId>,
): Omit<Proposal, "dependsOn"> | null {
  const { center, order } = rotation;
  const angle = (2 * Math.PI) / order;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  // The rotational constraint's own convention: B = c + R(angle)·(A − c) in model coordinates.
  const turn = (p: { x: number; y: number }) => ({
    x: center.x + cos * (p.x - center.x) - sin * (p.y - center.y),
    y: center.y + sin * (p.x - center.x) + cos * (p.y - center.y),
  });
  const points = drawnPoints(document, replaced).filter(
    (point) => Math.hypot(point.x - center.x, point.y - center.y) > frame.tight,
  );
  const pairs: [PointId, PointId][] = [];
  const reached = new Set<string>();
  for (const start of points) {
    if (reached.has(start.id)) continue;
    reached.add(start.id);
    let current = start;
    // Walk one orbit: start → its turn → the next turn, never closing the loop (the last tie
    // follows from the others).
    for (let step = 1; step < order; step += 1) {
      const image = turn(current);
      const next = points
        .filter((other) => !reached.has(other.id))
        .map((other) => ({ other, distance: Math.hypot(other.x - image.x, other.y - image.y) }))
        .sort((a, b) => a.distance - b.distance)[0];
      if (!next || next.distance > frame.loose) break;
      pairs.push([current.id, next.other.id]);
      reached.add(next.other.id);
      current = next.other;
    }
  }
  if (pairs.length === 0) return null;
  const radius = Math.max(
    frame.tight,
    ...points.map((point) => Math.hypot(point.x - center.x, point.y - center.y)),
  );
  const pivot = (current: ShapeDocument) =>
    resolveEntities(current.sketch).find(
      (entity) =>
        entity.kind === "circle" &&
        entity.construction &&
        Math.hypot(entity.center.x - center.x, entity.center.y - center.y) < 1e-9 &&
        Math.abs(entity.radius - radius) < 1e-9,
    );
  return {
    id: `rotation:${order}`,
    kind: "rotation",
    title: `Make the mark turn exactly: ${order}-fold, every ${round(360 / order)}° (${pairs.length} point ties)`,
    tier: rotation.tier,
    deviation: rotation.deviation,
    members: [],
    commands: [
      {
        type: "createCircle",
        payload: { center: { kind: "new", point: center }, construction: true, radius },
      },
      (current: ShapeDocument): CoreCommand | null => {
        const circle = pivot(current);
        if (circle?.kind !== "circle") return null;
        return {
          type: "addGeometricConstraints",
          payload: {
            additions: pairs.map(([first, second]): AddGeometricConstraintInput => ({
              type: "rotational",
              targets: [
                { kind: "point", pointId: first },
                { kind: "point", pointId: second },
                { kind: "point", pointId: circle.centerPointId },
              ],
              angle,
            })),
          },
        };
      },
    ],
  };
}

/** Every point the drawn geometry uses, except the handles of curves that become arcs or lines. */
function drawnPoints(document: ShapeDocument, replaced: ReadonlySet<EntityId>) {
  const used = new Set(
    document.sketch.entities.flatMap((entity) => {
      if (entity.construction) return [];
      if (entity.kind === "line") return [entity.startPointId, entity.endPointId];
      if (entity.kind === "circle" || entity.kind === "ellipse") return [entity.centerPointId];
      if (entity.kind === "arc")
        return [entity.startPointId, entity.endPointId, entity.centerPointId];
      return replaced.has(entity.id)
        ? [entity.startPointId, entity.endPointId]
        : [entity.startPointId, entity.control1PointId, entity.control2PointId, entity.endPointId];
    }),
  );
  return document.sketch.points.filter((candidate) => used.has(candidate.id));
}

/** Lines close to horizontal or vertical get that rule; slanted lines in one direction stay parallel. */
function lineProposals(
  document: ShapeDocument,
  frame: MarkFrame,
  needs: (entities: readonly EntityId[]) => string[],
): Proposal[] {
  const ruled = new Set(
    document.sketch.constraints.flatMap((constraint) =>
      constraint.type === "horizontal" || constraint.type === "vertical"
        ? constraint.targets.flatMap((target) =>
            target.kind === "entity" ? [target.entityId] : [],
          )
        : [],
    ),
  );
  const lines = resolveEntities(document.sketch).flatMap((entity) =>
    entity.kind === "line" && !entity.construction && !entity.infinite ? [entity] : [],
  );
  const axis: { entityId: EntityId; axis: "horizontal" | "vertical" }[] = [];
  let worst = 0;
  const families: { angle: number; ids: EntityId[]; deviation: number }[] = [];
  for (const line of lines) {
    const angle = modPi(Math.atan2(line.end.y - line.start.y, line.end.x - line.start.x));
    const offHorizontal = Math.min(angle, Math.PI - angle);
    const offVertical = Math.abs(angle - Math.PI / 2);
    if (Math.min(offHorizontal, offVertical) <= frame.looseAngle) {
      if (ruled.has(line.id)) continue;
      axis.push({
        entityId: line.id,
        axis: offHorizontal <= offVertical ? "horizontal" : "vertical",
      });
      worst = Math.max(worst, Math.min(offHorizontal, offVertical));
      continue;
    }
    const family = families.find((candidate) => {
      const difference = Math.abs(candidate.angle - angle);
      return Math.min(difference, Math.PI - difference) <= frame.looseAngle;
    });
    if (family) {
      const difference = Math.abs(family.angle - angle);
      family.deviation = Math.max(family.deviation, Math.min(difference, Math.PI - difference));
      family.ids.push(line.id);
    } else families.push({ angle, ids: [line.id], deviation: 0 });
  }
  const proposals: Proposal[] = [];
  if (axis.length)
    proposals.push({
      id: `axis:${axis.map((entry) => entry.entityId).join(",")}`,
      kind: "axis",
      title: `Keep ${axis.length} ${axis.length === 1 ? "line" : "lines"} horizontal or vertical`,
      tier: tierOf(worst, frame, true) ?? "loose",
      deviation: worst,
      members: axis.map((entry) => entry.entityId),
      commands: [{ type: "applyLineAxisConstraints", payload: { constraints: axis } }],
      dependsOn: needs(axis.map((entry) => entry.entityId)),
    });
  for (const family of families) {
    if (family.ids.length < 2) continue;
    proposals.push({
      id: `parallel:${family.ids.join(",")}`,
      kind: "parallel",
      title: `Keep ${family.ids.length} lines parallel at ${round((180 - (family.angle * 180) / Math.PI) % 180)}°`,
      tier: tierOf(family.deviation, frame, true) ?? "loose",
      deviation: family.deviation,
      members: family.ids,
      commands: [
        {
          type: "addGeometricConstraints",
          payload: { additions: pairsWithFirst("parallel", family.ids) },
        },
      ],
      dependsOn: needs(family.ids),
    });
  }
  return proposals;
}

/**
 * Repeated strips between horizontal or vertical lines become one named size, measured on every
 * strip: `gap` for empty strips, `stem` for filled ones.
 */
function stripProposals(
  document: ShapeDocument,
  relations: readonly Relation[],
  needs: (entities: readonly EntityId[]) => string[],
): Proposal[] {
  const lines = new Map<
    EntityId,
    Extract<ReturnType<typeof resolveEntities>[number], { kind: "line" }>
  >();
  for (const entity of resolveEntities(document.sketch))
    if (entity.kind === "line") lines.set(entity.id, entity);
  const taken = new Set([
    ...(document.sketch.parameters ?? []).map((parameter) => parameter.name),
    ...document.sketch.dimensions.flatMap((dimension) => (dimension.name ? [dimension.name] : [])),
  ]);
  const proposals: Proposal[] = [];
  for (const relation of relations) {
    if ((relation.kind !== "gap" && relation.kind !== "weight") || relation.bands.length < 2)
      continue;
    // Upright and level strips are measured along the axis; a slanted one perpendicular to its
    // edge (a point-to-line distance that keeps its side), so Windows' panes and Citroën's
    // chevrons get their gap and stem too.
    type Measure =
      | {
          kind: "axis";
          from: PointId;
          to: PointId;
          axis: "horizontalDistance" | "verticalDistance";
        }
      | { kind: "slanted"; point: PointId; line: EntityId; side: 1 | -1 };
    const measures: Measure[] = [];
    const members: EntityId[] = [];
    // Two bands between the same pair of edges are one measure; a second would be redundant, and
    // so is a measure the document already has.
    const paired = new Set<string>();
    const measured = new Set(
      document.sketch.constraints.flatMap((constraint) =>
        "value" in constraint || constraint.type === "pointLineDistance"
          ? [measureKey(constraint.targets)]
          : [],
      ),
    );
    for (const band of relation.bands) {
      if (band.a.kind !== "entity" || band.b.kind !== "entity" || band.shape.kind !== "straight")
        continue;
      const a = lines.get(band.a.entityId);
      const b = lines.get(band.b.entityId);
      if (!a || !b) continue;
      const pair = [a.id, b.id].sort().join("|");
      if (paired.has(pair)) continue;
      paired.add(pair);
      const vertical = Math.abs(a.end.x - a.start.x) < Math.abs(a.end.y - a.start.y);
      const along = vertical ? Math.abs(a.end.x - a.start.x) : Math.abs(a.end.y - a.start.y);
      if (along <= 1e-9 * relation.width) {
        const key = measureKey([
          { kind: "point", pointId: a.startPointId },
          { kind: "point", pointId: b.startPointId },
        ]);
        if (measured.has(key)) continue;
        measures.push({
          kind: "axis",
          from: a.startPointId,
          to: b.startPointId,
          axis: vertical ? "horizontalDistance" : "verticalDistance",
        });
      } else {
        const dx = a.end.x - a.start.x;
        const dy = a.end.y - a.start.y;
        const cross = dx * (b.start.y - a.start.y) - dy * (b.start.x - a.start.x);
        const key = measureKey([
          { kind: "point", pointId: b.startPointId },
          { kind: "entity", entityId: a.id },
        ]);
        if (cross === 0 || measured.has(key)) continue;
        measures.push({
          kind: "slanted",
          point: b.startPointId,
          line: a.id,
          side: cross > 0 ? 1 : -1,
        });
      }
      members.push(a.id, b.id);
    }
    if (measures.length < 2) continue;
    const base = relation.kind === "gap" ? "gap" : "stem";
    let name = base;
    for (let suffix = 2; taken.has(name); suffix += 1) name = `${base}${suffix}`;
    taken.add(name);
    const value = niceValue(relation.width, relation.deviation);
    const ids = measures.map((_, index) => uniqueDimension(document, `${name}-${index + 1}`));
    proposals.push({
      id: `${relation.kind}:${members.join(",")}`,
      kind: relation.kind,
      title: `Make ${measures.length} ${relation.kind === "gap" ? "gaps" : "stems"} one size: ${name} = ${round(value)}`,
      tier: relation.tier,
      deviation: relation.deviation,
      members,
      commands: [
        { type: "setParameter", payload: { name, expression: String(value) } },
        {
          type: "addDimensions",
          payload: {
            additions: measures.map((measure, index) => ({
              dimensionId: ids[index]!.dimension,
              expression: name,
              constraint:
                measure.kind === "axis"
                  ? {
                      id: ids[index]!.constraint,
                      mode: "driving",
                      type: measure.axis,
                      targets: [
                        { kind: "point", pointId: measure.from },
                        { kind: "point", pointId: measure.to },
                      ],
                      value,
                    }
                  : {
                      id: ids[index]!.constraint,
                      mode: "driving",
                      type: "pointLineDistance",
                      targets: [
                        { kind: "point", pointId: measure.point },
                        { kind: "entity", entityId: measure.line },
                      ],
                      side: measure.side,
                      value,
                    },
            })),
          },
        },
      ],
      dependsOn: needs(members),
    });
  }
  return proposals;
}

/** One key per measured pair, whichever order its targets were written in. */
function measureKey(
  targets: readonly (
    | { readonly kind: "point"; readonly pointId: string }
    | { readonly kind: "entity"; readonly entityId: string }
    | { readonly kind: "node"; readonly entityId: string; readonly node: string }
  )[],
) {
  return targets
    .map((target) => (target.kind === "point" ? `p:${target.pointId}` : `e:${target.entityId}`))
    .sort()
    .join("|");
}

/** Pairs every point with its mirror image across the axis, with a construction line as the axis. */
function mirrorProposal(
  document: ShapeDocument,
  mirror: Extract<Relation, { kind: "mirror" }>,
  frame: MarkFrame,
  replaced: ReadonlySet<EntityId>,
): Omit<Proposal, "dependsOn"> | null {
  const { point, angle } = mirror.axis;
  const u = { x: Math.cos(angle), y: Math.sin(angle) };
  const reflect = (p: { x: number; y: number }) => {
    const dx = p.x - point.x;
    const dy = p.y - point.y;
    const along = dx * u.x + dy * u.y;
    return { x: point.x + 2 * along * u.x - dx, y: point.y + 2 * along * u.y - dy };
  };
  const points = drawnPoints(document, replaced);
  const pairs: [PointId, PointId][] = [];
  const paired = new Set<string>();
  // Points on the axis (the notch of an M, the tip of a heart) are their own mirror image: they
  // must sit exactly on it, or the halves stay unequal by their offset.
  const onAxis: PointId[] = [];
  for (const candidate of points) {
    if (paired.has(candidate.id)) continue;
    const image = reflect(candidate);
    const offAxis = Math.hypot(image.x - candidate.x, image.y - candidate.y);
    if (offAxis <= frame.tight) {
      onAxis.push(candidate.id);
      continue;
    }
    const partner = points
      .filter((other) => other.id !== candidate.id && !paired.has(other.id))
      .map((other) => ({ other, distance: Math.hypot(other.x - image.x, other.y - image.y) }))
      .sort((a, b) => a.distance - b.distance)[0];
    if (!partner || partner.distance > frame.loose) continue;
    pairs.push([candidate.id, partner.other.id]);
    paired.add(candidate.id);
    paired.add(partner.other.id);
  }
  if (pairs.length === 0) return null;
  const reach = frame.size / 2 + frame.size * 0.1;
  const start = { x: point.x - u.x * reach, y: point.y - u.y * reach };
  const end = { x: point.x + u.x * reach, y: point.y + u.y * reach };
  const axisLine = (current: ShapeDocument) =>
    resolveEntities(current.sketch).find(
      (entity) =>
        entity.kind === "line" &&
        entity.construction &&
        Math.hypot(entity.start.x - start.x, entity.start.y - start.y) < 1e-9 &&
        Math.hypot(entity.end.x - end.x, entity.end.y - end.y) < 1e-9,
    )?.id;
  const degrees = round((180 - (angle * 180) / Math.PI) % 180);
  return {
    id: `mirror:${round(degrees)}`,
    kind: "mirror",
    title: `Make the mark mirror symmetric about ${degrees === 90 ? "the vertical axis" : degrees === 0 ? "the horizontal axis" : `a ${degrees}° axis`} (${pairs.length} point pairs)`,
    tier: mirror.tier,
    deviation: mirror.deviation,
    members: [],
    commands: [
      {
        type: "createLine",
        payload: {
          construction: true,
          start: { kind: "new", point: start },
          end: { kind: "new", point: end },
        },
      },
      // Every pair in one command: one solve, not one per pair.
      (current: ShapeDocument): CoreCommand | null => {
        const axisId = axisLine(current);
        if (!axisId) return null;
        const axisStart = current.sketch.entities.find(
          (entity) => entity.id === axisId && entity.kind === "line",
        );
        // An upright or level axis holds its points with an alignment; other angles have no
        // point-on-line rule yet, so their on-axis points stay as drawn.
        const align =
          axisStart?.kind === "line" && Math.abs(u.x) < 1e-9
            ? "alignVertical"
            : axisStart?.kind === "line" && Math.abs(u.y) < 1e-9
              ? "alignHorizontal"
              : null;
        return {
          type: "addGeometricConstraints",
          payload: {
            additions: [
              ...pairs.map(([first, second]): AddGeometricConstraintInput => ({
                type: "symmetric",
                targets: [
                  { kind: "point", pointId: first },
                  { kind: "point", pointId: second },
                  { kind: "entity", entityId: axisId },
                ],
              })),
              ...(align && axisStart?.kind === "line"
                ? onAxis.map((pointId): AddGeometricConstraintInput => ({
                    type: align,
                    targets: [
                      { kind: "point", pointId },
                      { kind: "point", pointId: axisStart.startPointId },
                    ],
                  }))
                : []),
            ],
          },
        };
      },
    ],
  };
}

// ------------------------------------------------------------------ helpers

/** The furthest any point that exists before and after moved. */
function largestMove(before: ShapeDocument, after: ShapeDocument) {
  const old = new Map(before.sketch.points.map((point) => [point.id, point]));
  let largest = 0;
  for (const point of after.sketch.points) {
    const previous = old.get(point.id);
    if (previous)
      largest = Math.max(largest, Math.hypot(point.x - previous.x, point.y - previous.y));
  }
  return largest;
}

/** The roundest value within the measured spread: 10 rather than 9.98 when the strips allow it. */
function niceValue(value: number, spread: number) {
  for (const step of [10, 5, 1, 0.5, 0.1, 0.01]) {
    const candidate = Math.round(value / step) * step;
    if (Math.abs(candidate - value) <= Math.max(spread, 1e-9)) return Number(candidate.toFixed(6));
  }
  return Number(value.toFixed(6));
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}

/** Dimension and constraint ids not yet used in the document. */
function uniqueDimension(document: ShapeDocument, base: string) {
  const dimensions = new Set(document.sketch.dimensions.map((dimension) => String(dimension.id)));
  const constraints = new Set(
    document.sketch.constraints.map((constraint) => String(constraint.id)),
  );
  let id = base;
  for (let suffix = 2; dimensions.has(id) || constraints.has(`${id}-rule`); suffix += 1)
    id = `${base}-${suffix}`;
  return {
    dimension: decodeDimensionId(id),
    constraint: decodeDimensionalConstraintId(`${id}-rule`),
  };
}
