import type { CoreCommand } from "@lupinum/shape";
import {
  constraintTargets,
  type EntityId,
  type PointId,
  type ResolvedSketchEntity,
  type SketchConstraint,
} from "@lupinum/shape/model";
import { kindName, nodeRefForPoint, sharedPoints, type Scene } from "./scene";

export const relationKinds = [
  "coincident",
  "horizontal",
  "vertical",
  "parallel",
  "perpendicular",
  "equal",
  "tangent",
  "smooth",
  "concentric",
  "fix",
] as const;

export type RelationKind = (typeof relationKinds)[number];

export type Pick =
  | { readonly kind: "entity"; readonly entityId: EntityId }
  | { readonly kind: "point"; readonly pointId: PointId };

export type RelationInfo = {
  readonly label: string;
  readonly glyph: string;
  readonly hint: string;
};

export const relationInfo: Record<RelationKind, RelationInfo> = {
  coincident: { glyph: "•", hint: "Join two points into one", label: "Coincident" },
  concentric: { glyph: "◎", hint: "Share one center between circles or arcs", label: "Concentric" },
  equal: { glyph: "=", hint: "Same length, or same radius", label: "Equal" },
  fix: { glyph: "⚓", hint: "Pin a point or an edge where it is", label: "Fix" },
  horizontal: { glyph: "H", hint: "Make lines horizontal", label: "Horizontal" },
  parallel: { glyph: "∥", hint: "Keep two lines parallel", label: "Parallel" },
  perpendicular: { glyph: "⊥", hint: "Keep two lines at 90°", label: "Perpendicular" },
  smooth: { glyph: "S", hint: "Curvature-continuous join at a shared point", label: "Smooth (G2)" },
  tangent: { glyph: "T", hint: "Tangent join at a shared point", label: "Tangent" },
  vertical: { glyph: "V", hint: "Make lines vertical", label: "Vertical" },
};

/** Prompt for the next pick of a command-first relation. */
export function relationPrompt(kind: RelationKind, picks: readonly Pick[]): string {
  const n = picks.length;
  switch (kind) {
    case "horizontal":
    case "vertical":
      return "Pick a line";
    case "parallel":
    case "perpendicular":
      return n === 0 ? "Pick the first line" : "Pick the second line";
    case "equal":
      return n === 0 ? "Pick a line, circle or arc" : "Pick the one it should equal";
    case "coincident":
      return n === 0 ? "Pick the first point" : "Pick the point to join it to";
    case "tangent":
    case "smooth":
      return n === 0 ? "Pick the first curve at a shared point" : "Pick the curve it joins";
    case "concentric":
      return n === 0 ? "Pick a circle or arc" : "Pick the circle or arc to share its center";
    case "fix":
      return "Pick a point or an edge to lock";
  }
}

/** Which picks a command-first relation accepts next. */
export function relationAccepts(kind: RelationKind, scene: Scene, pick: Pick): boolean {
  if (pick.kind === "point") return kind === "coincident" || kind === "fix";
  const entity = scene.entityById.get(pick.entityId);
  if (!entity) return false;
  switch (kind) {
    case "horizontal":
    case "vertical":
    case "parallel":
    case "perpendicular":
      return entity.kind === "line";
    case "equal":
      return entity.kind === "line" || entity.kind === "circle" || entity.kind === "arc";
    case "concentric":
      return entity.kind === "circle" || entity.kind === "arc";
    case "tangent":
    case "smooth":
      return entity.kind !== "circle" && entity.kind !== "ellipse";
    case "coincident":
      return false;
    case "fix":
      return true;
  }
}

/** Number of picks after which a relation is complete. */
export function relationArity(kind: RelationKind): number {
  return kind === "horizontal" || kind === "vertical" || kind === "fix" ? 1 : 2;
}

/** Builds the canonical engine command for a relation over picks, or null if it cannot apply. */
export function relationCommand(
  kind: RelationKind,
  scene: Scene,
  picks: readonly Pick[],
): CoreCommand | null {
  const entities = picks.flatMap((pick) =>
    pick.kind === "entity" ? [scene.entityById.get(pick.entityId)].filter(isDefined) : [],
  );
  const pointIds = picks.flatMap((pick) => (pick.kind === "point" ? [pick.pointId] : []));
  const lines = entities.filter((entity) => entity.kind === "line");
  const rounds = entities.filter((entity) => entity.kind === "circle" || entity.kind === "arc");

  switch (kind) {
    case "horizontal":
    case "vertical":
      if (lines.length === 0 || lines.length !== entities.length || pointIds.length > 0)
        return null;
      return {
        payload: { axis: kind, entityIds: lines.map((line) => line.id) },
        type: "applyLineAxisConstraint",
      };
    case "parallel":
    case "perpendicular":
      if (lines.length !== 2 || entities.length !== 2) return null;
      return {
        payload: { firstLineId: lines[0]!.id, relation: kind, secondLineId: lines[1]!.id },
        type: "applyLineRelationConstraint",
      };
    case "equal":
      if (entities.length !== 2) return null;
      if (lines.length === 2)
        return {
          payload: { firstLineId: lines[0]!.id, secondLineId: lines[1]!.id },
          type: "applyEqualLineConstraint",
        };
      if (rounds.length === 2)
        return {
          payload: { firstEntityId: rounds[0]!.id, secondEntityId: rounds[1]!.id },
          type: "applyEqualRadiusConstraint",
        };
      return null;
    case "coincident":
      if (pointIds.length !== 2 || entities.length > 0) return null;
      return {
        payload: {
          first: { kind: "point", pointId: pointIds[0]! },
          second: { kind: "point", pointId: pointIds[1]! },
        },
        type: "applyCoincidentConstraint",
      };
    case "concentric":
      if (rounds.length < 2 || rounds.length !== entities.length) return null;
      return {
        payload: { entityIds: rounds.map((round) => round.id) },
        type: "applyConcentricConstraint",
      };
    case "tangent":
    case "smooth": {
      if (entities.length !== 2) return null;
      const [first, second] = entities as [ResolvedSketchEntity, ResolvedSketchEntity];
      const shared = sharedPoints(scene, first.id, second.id);
      for (const pointId of shared) {
        const firstNode = nodeRefForPoint(scene, first.id, pointId);
        const secondNode = nodeRefForPoint(scene, second.id, pointId);
        if (!firstNode || !secondNode) continue;
        if (firstNode.node === "center" || secondNode.node === "center") continue;
        return {
          payload: { continuity: kind, first: firstNode, second: secondNode },
          type: "applyContinuityConstraint",
        };
      }
      return null;
    }
    case "fix":
      if (entities.length > 0 && pointIds.length === 0)
        return {
          payload: { entityIds: entities.map((entity) => entity.id) },
          type: "applyFixedConstraint",
        };
      if (pointIds.length > 0 && entities.length === 0)
        return { payload: { locked: true, pointIds }, type: "setPointLocked" };
      return null;
  }
}

/** Short human name for an entity, e.g. "Line 4" or its label. */
export function entityName(entity: ResolvedSketchEntity | undefined, scene?: Scene): string {
  if (!entity) return "missing geometry";
  const named = scene?.names.get(entity.id);
  if (named) return named;
  if (entity.label) return entity.label;
  return kindName(entity);
}

export function constraintGlyph(constraint: SketchConstraint): string {
  switch (constraint.type) {
    case "horizontal":
    case "vertical":
    case "parallel":
    case "perpendicular":
    case "equal":
    case "tangent":
    case "smooth":
    case "concentric":
    case "coincident":
      return relationInfo[constraint.type].glyph;
    case "fixed":
      return relationInfo.fix.glyph;
    case "mirror":
      return "⇋";
    default:
      return "#";
  }
}

export function constraintLabel(constraint: SketchConstraint): string {
  switch (constraint.type) {
    case "fixed":
      return "Fixed";
    case "mirror":
      return "Mirror";
    case "horizontal":
    case "vertical":
    case "parallel":
    case "perpendicular":
    case "equal":
    case "tangent":
    case "smooth":
    case "concentric":
    case "coincident":
      return relationInfo[constraint.type].label;
    default:
      return "Dimension";
  }
}

/** A readable sentence for a relation, seen from one entity: "Parallel to Line 3". */
export function describeConstraint(
  scene: Scene,
  constraint: SketchConstraint,
  from?: EntityId,
): string {
  const others = constraintTargets(constraint)
    .flatMap((target) => (target.kind === "point" ? [] : [target.entityId]))
    .filter((id) => id !== from);
  const names = [...new Set(others)].map((id) => entityName(scene.entityById.get(id), scene));
  const label = constraintLabel(constraint);
  if (constraint.type === "coincident") return "Joined point";
  if (constraint.type === "mirror") return `Mirror of ${names.join(", ")}`;
  if (names.length === 0) return label;
  const joiner =
    constraint.type === "parallel" ||
    constraint.type === "perpendicular" ||
    constraint.type === "tangent"
      ? " to "
      : constraint.type === "equal"
        ? " to "
        : " with ";
  return `${label}${joiner}${names.join(", ")}`;
}

function isDefined<T>(value: T | undefined): value is T {
  return value !== undefined;
}

type Step = (scene: Scene) => CoreCommand | null;

/** The single path edge that ends at this point, when the point is an open end. */
/** Ends of drawn edges that no other edge continues: where an outline is open. */
export function openEnds(scene: Scene): PointId[] {
  return [...scene.incidences].flatMap(([pointId, list]) => {
    const ends = list.filter((entry) => {
      const entity = scene.entityById.get(entry.entityId);
      return (
        (entry.node === "start" || entry.node === "end") &&
        !entity?.construction &&
        (entity?.kind === "line" || entity?.kind === "arc" || entity?.kind === "bezier")
      );
    });
    return ends.length === 1 ? [pointId] : [];
  });
}

function openEnd(scene: Scene, pointId: PointId) {
  const ends = (scene.incidences.get(pointId) ?? []).filter((entry) => {
    const entity = scene.entityById.get(entry.entityId);
    return entity?.kind === "line" || entity?.kind === "arc" || entity?.kind === "bezier";
  });
  return ends.length === 1 ? ends[0] : undefined;
}

/**
 * Joining two open ends merges them into one point, so the outline is really
 * closed: Fill finds it and its corner can be rounded. A coincident relation
 * alone would only hold two points on top of each other.
 */
export function joinSteps(scene: Scene, first: PointId, second: PointId): Step[] | null {
  const a = openEnd(scene, first);
  const b = openEnd(scene, second);
  const target = scene.points.get(first);
  const base = scene.points.get(second);
  if (!a || !b || !target || !base || a.entityId === b.entityId) return null;
  return [
    () =>
      base.x === target.x && base.y === target.y
        ? null
        : {
            payload: {
              basePoint: base,
              selection: [{ kind: "point", pointId: second }],
              targetPoint: target,
            },
            type: "moveSelection",
          },
    (next) => {
      const firstNode = nodeRefForPoint(next, a.entityId, first);
      const secondNode = nodeRefForPoint(next, b.entityId, second);
      return firstNode && secondNode
        ? { payload: { first: firstNode, second: secondNode }, type: "joinEndpoints" }
        : null;
    },
  ];
}

/** Another open end lying exactly on this one: two ends that look joined but are not. */
export function overlappingOpenEnd(scene: Scene, pointId: PointId): PointId | null {
  const at = scene.points.get(pointId);
  if (!at || !openEnd(scene, pointId)) return null;
  for (const [otherId, other] of scene.points)
    if (
      otherId !== pointId &&
      Math.abs(other.x - at.x) < 1e-9 &&
      Math.abs(other.y - at.y) < 1e-9 &&
      openEnd(scene, otherId)
    )
      return otherId;
  return null;
}
