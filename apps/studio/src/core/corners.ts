import { parameterNamePattern, type EntityId, type PointId } from "@lupinum/shape/model";
import type { Scene, SceneDimension } from "./scene";

/**
 * Corner radii, grouped the way a designer thinks about them: "these eight
 * corners are 5" or "these corners follow `corner`". A corner belongs to the
 * point where two straight edges meet; a group edits as one.
 */
export type CornerGroup = {
  readonly key: string;
  readonly pointIds: readonly PointId[];
  /** Radius as asked for (the drawn one can be smaller on a short edge). */
  readonly value: number;
  /** Parameter the group follows, when its formula is just one name. */
  readonly parameter?: string;
  /** Formula shared by every corner in the group, other than a plain name. */
  readonly expression?: string;
};

/** The dimension that sets an arc's or circle's size, if any. */
export function radiusDimensionOf(scene: Scene, entityId: EntityId): SceneDimension | undefined {
  return scene.dimensions.find(
    (entry) =>
      (entry.constraint.type === "radius" || entry.constraint.type === "diameter") &&
      entry.constraint.targets[0].entityId === entityId,
  );
}

/** The dimension that sets a line's length, if any. */
export function lengthDimensionOf(scene: Scene, entityId: EntityId): SceneDimension | undefined {
  const entity = scene.entityById.get(entityId);
  if (entity?.kind !== "line") return undefined;
  return scene.dimensions.find((entry) => {
    const constraint = entry.constraint;
    if (constraint.type === "radius" || constraint.type === "diameter") return false;
    if (constraint.type === "angle") return false;
    // A width or a height is the length only of a line that runs that way.
    const across = Math.abs(entity.end.y - entity.start.y);
    const along = Math.abs(entity.end.x - entity.start.x);
    if (constraint.type === "horizontalDistance" && across > 1e-6) return false;
    if (constraint.type === "verticalDistance" && along > 1e-6) return false;
    const ids = constraint.targets.flatMap((target) =>
      target.kind === "point" ? [target.pointId] : [],
    );
    return ids.includes(entity.startPointId) && ids.includes(entity.endPointId);
  });
}

/** The name a radius follows: its own name, or a formula that is just one name. */
export function followedParameter(entry: SceneDimension): string | undefined {
  if (entry.dimension.name) return entry.dimension.name;
  const expression = entry.dimension.expression?.trim();
  return expression && parameterNamePattern.test(expression) ? expression : undefined;
}

/** Points where exactly two drawn lines meet, among these edges (or all edges). */
export function cornerPoints(scene: Scene, entityIds?: Iterable<EntityId>): PointId[] {
  const ids = entityIds ? new Set(entityIds) : null;
  const corners: PointId[] = [];
  for (const [pointId, list] of scene.incidences) {
    // Edge ends only: an arc's centre or a curve's handle on the same point is not an edge.
    const ends = list.filter(
      (entry) =>
        !scene.entityById.get(entry.entityId)?.construction &&
        ["start", "end", "arcStart", "arcEnd"].includes(entry.node),
    );
    // Where two lines or arcs end; corners on curves are not rounded yet.
    const edges = ends.filter((entry) => {
      const kind = scene.entityById.get(entry.entityId)?.kind;
      return kind === "line" || kind === "arc";
    });
    if (
      ends.length === 2 &&
      edges.length === 2 &&
      (!ids || edges.every((entry) => ids.has(entry.entityId)))
    )
      corners.push(pointId);
  }
  return corners;
}

/** The name a corner formula follows, when it is just one name. */
export function cornerParameter(expression: string | undefined): string | undefined {
  const trimmed = expression?.trim();
  return trimmed && parameterNamePattern.test(trimmed) ? trimmed : undefined;
}

/** Rounded corners grouped by radius or parameter, plus the corners still sharp. */
export function cornerGroups(
  scene: Scene,
  pointIds: Iterable<PointId>,
): { readonly groups: CornerGroup[]; readonly sharp: PointId[] } {
  const groups = new Map<
    string,
    { pointIds: PointId[]; value: number; parameter?: string; expression?: string }
  >();
  const sharp: PointId[] = [];
  for (const pointId of pointIds) {
    const spec = scene.cornerSpecs.get(pointId);
    if (!spec) {
      sharp.push(pointId);
      continue;
    }
    const parameter = cornerParameter(spec.expression);
    const expression = parameter ? undefined : spec.expression;
    const key = parameter
      ? `name:${parameter}`
      : `value:${spec.radius.toFixed(4)}|${expression ?? ""}`;
    const group = groups.get(key) ?? {
      pointIds: [],
      value: spec.radius,
      ...(parameter ? { parameter } : {}),
      ...(expression ? { expression } : {}),
    };
    group.pointIds.push(pointId);
    groups.set(key, group);
  }
  return {
    groups: [...groups.entries()]
      .map(([key, group]) => ({ ...group, key }))
      .sort((a, b) => b.pointIds.length - a.pointIds.length || b.value - a.value),
    sharp,
  };
}
