import { Schema } from "effect";
import { strokePath } from "../../geometry/strokePath";
import type { SketchStroke } from "../../model/stroke";
import { rebuildRegions } from "../../geometry/regions";
import { rebuildClosedContours } from "../../geometry/connectivity";
import { resolveEntities } from "../../model/resolveEntity";
import type { SketchState } from "../../model/sketch";
import {
  constraintTargets,
  type ConstraintTarget,
  type SketchConstraint,
} from "../../model/constraint";
import { entityPointIds, type EntityBase, type SketchEntity } from "../../model/entity";
import type { ConstraintId, EntityId, PointId } from "../../model/ids";
import type { SketchPointRecord } from "../../model/point";
import { getEntity, getPoint } from "../../model/sketch";
import type { ShapeDocument } from "../../model/shapeDocument";
import {
  mapRegionArea,
  regionAreaSeeds,
  regionSeedEntityIds,
  type LoopSeed,
  type SketchRegion,
} from "../../model/region";
import type { SketchDimensionSchema } from "../../schema/shapeDocument";
import { SketchConstraintSchema } from "../../schema/shapeDocument";
import { strictDecodeOptions } from "../../schema/decodeOptions";

export type SelectedSubgraph = {
  readonly containedConstraints: readonly SketchConstraint[];
  readonly containedDimensions: readonly SketchDimensionSchema[];
  readonly containedRegions: readonly SketchRegion[];
  readonly containedStrokes: readonly SketchStroke[];
  readonly externalConstraints: readonly SketchConstraint[];
  readonly externalRegions: readonly SketchRegion[];
  readonly pointIds: readonly PointId[];
  readonly points: ReadonlyMap<PointId, SketchPointRecord>;
  readonly sourceIds: readonly EntityId[];
  readonly sources: readonly SketchEntity[];
};

export type SelectedSubgraphResult =
  | { readonly ok: true; readonly subgraph: SelectedSubgraph }
  | { readonly message: string; readonly ok: false };

/** Rebind every named loop to its cloned contour, including directional branched seeds. */
export function clonedRegionIntents(
  before: SketchState,
  after: SketchState,
  entityCopies: ReadonlyMap<EntityId, EntityId>,
  regions: readonly SketchRegion[],
) {
  const intents = new Map<
    SketchRegion["id"],
    Pick<SketchRegion, "area" | "outerSeedEntityId" | "outerSeedDirection" | "holeSeedEntityIds">
  >();
  const originalContours = rebuildClosedContours(resolveEntities(before)).contours;
  const copiedContours = rebuildClosedContours(resolveEntities(after)).contours;
  const cloneSeed = (seed: LoopSeed): LoopSeed | undefined => {
    const entityId = entityCopies.get(seed.entityId);
    if (!entityId) return undefined;
    if (seed.direction === undefined) return { entityId };
    const original = originalContours.find((contour) =>
      contour.edges.some(
        (edge) => edge.entityId === seed.entityId && edge.direction === seed.direction,
      ),
    );
    const mappedIds = original?.entityIds.map((id) => entityCopies.get(id));
    const copied = copiedContours.find(
      (contour) =>
        mappedIds?.length === contour.entityIds.length &&
        contour.entityIds.every((id) => mappedIds.includes(id)),
    );
    const direction = copied?.edges.find((edge) => edge.entityId === entityId)?.direction;
    return direction === undefined ? undefined : { entityId, direction };
  };
  for (const region of regions) {
    if (region.area) {
      let missingSeed = false;
      const { area } = mapRegionArea(region.area, (seed) => {
        const cloned = cloneSeed(seed);
        if (!cloned) missingSeed = true;
        return cloned ?? seed;
      });
      if (missingSeed || !area) continue;
      intents.set(region.id, {
        area,
        outerSeedEntityId: area.inside[0]!.entityId,
        holeSeedEntityIds: [],
      });
    } else {
      const outer = cloneSeed({
        entityId: region.outerSeedEntityId,
        ...(region.outerSeedDirection === undefined
          ? {}
          : { direction: region.outerSeedDirection }),
      });
      const holes = region.holeSeedEntityIds.map((id) => entityCopies.get(id));
      if (!outer || holes.some((id) => id === undefined)) continue;
      intents.set(region.id, {
        outerSeedEntityId: outer.entityId,
        ...(outer.direction === undefined ? {} : { outerSeedDirection: outer.direction }),
        holeSeedEntityIds: holes.filter((id): id is EntityId => id !== undefined),
      });
    }
  }
  return intents;
}

function originalRegionDependencies(region: SketchRegion, state: SketchState): readonly EntityId[] {
  const contours = rebuildClosedContours(resolveEntities(state)).contours;
  const seeds = region.area
    ? regionAreaSeeds(region.area)
    : regionSeedEntityIds(region).map((entityId) => ({ entityId, direction: undefined }));
  return [
    ...new Set(
      seeds.flatMap((seed) =>
        contours
          .filter((contour) =>
            contour.edges.some(
              (edge) =>
                edge.entityId === seed.entityId &&
                (seed.direction === undefined || edge.direction === seed.direction),
            ),
          )
          .flatMap((contour) => contour.entityIds),
      ),
    ),
  ];
}

/** Strictly resolves the deterministic durable subgraph selected for a clone command. */
export function selectSubgraphForClone(
  document: ShapeDocument,
  requestedIds: readonly EntityId[],
  operation: "Copy" | "Mirror",
): SelectedSubgraphResult {
  const sourceIds = [...new Set(requestedIds)].sort();
  if (sourceIds.length === 0)
    return { message: `Select geometry to ${operation.toLowerCase()}`, ok: false };

  const sources: SketchEntity[] = [];
  for (const sourceId of sourceIds) {
    const source = getEntity(document.sketch, sourceId);
    if (!source) return { message: `${operation} target ${sourceId} does not exist`, ok: false };
    sources.push(source);
  }

  const pointIds = [...new Set(sources.flatMap(entityPointIds))].sort();
  const points = new Map<PointId, SketchPointRecord>();
  for (const pointId of pointIds) {
    const point = getPoint(document.sketch, pointId);
    if (!point) return { message: `${operation} point ${pointId} does not exist`, ok: false };
    points.set(pointId, point);
  }

  const selectedEntityIds: ReadonlySet<EntityId> = new Set(sourceIds);
  const selectedPointIds: ReadonlySet<PointId> = new Set(pointIds);
  const containedConstraints: SketchConstraint[] = [];
  const externalConstraints: SketchConstraint[] = [];
  for (const constraint of [...document.sketch.constraints].sort((first, second) =>
    first.id.localeCompare(second.id),
  )) {
    const targets = constraintTargets(constraint);
    const selectedTargetCount = targets.filter((target) =>
      target.kind === "point"
        ? selectedPointIds.has(target.pointId)
        : selectedEntityIds.has(target.entityId),
    ).length;
    if (selectedTargetCount === targets.length) containedConstraints.push(constraint);
    else if (selectedTargetCount > 0) externalConstraints.push(constraint);
  }

  const fixed = [...containedConstraints, ...externalConstraints].some(
    (constraint) => constraint.type === "fixed",
  );
  if (
    fixed ||
    sources.some((entity) => entity.locked === true) ||
    [...points.values()].some((point) => point.locked === true)
  )
    return {
      message: `Locked or fixed geometry cannot be ${operation === "Copy" ? "copied" : "mirrored"}`,
      ok: false,
    };

  const derivedRegions = new Map(
    rebuildRegions(document.sketch).regions.map((region) => [region.id, region]),
  );
  const containedRegions: SketchRegion[] = [];
  const externalRegions: SketchRegion[] = [];
  for (const region of [...document.sketch.regions].sort((first, second) =>
    first.id.localeCompare(second.id),
  )) {
    const derived = derivedRegions.get(region.id);
    const regionEntityIds = region.area
      ? originalRegionDependencies(region, document.sketch)
      : (derived?.entityIds ?? regionSeedEntityIds(region));
    if (
      (derived || region.area) &&
      regionEntityIds.every((entityId) => selectedEntityIds.has(entityId))
    )
      containedRegions.push(region);
    else if (regionEntityIds.some((entityId) => selectedEntityIds.has(entityId)))
      externalRegions.push(region);
  }
  const containedConstraintIds: ReadonlySet<ConstraintId> = new Set(
    containedConstraints.map((constraint) => constraint.id),
  );
  const containedDimensions = [...document.sketch.dimensions]
    .sort((first, second) => first.id.localeCompare(second.id))
    .filter((dimension) => containedConstraintIds.has(dimension.constraintId));

  return {
    ok: true,
    subgraph: {
      containedConstraints,
      containedDimensions,
      containedRegions,
      containedStrokes: (document.sketch.strokes ?? []).filter((stroke) => {
        const path = strokePath(document.sketch, stroke).path;
        return path !== null && path.entityIds.every((id) => selectedEntityIds.has(id));
      }),
      externalConstraints,
      externalRegions,
      pointIds,
      points,
      sourceIds,
      sources,
    },
  };
}

/** Clones durable entity intent while deliberately leaving lock state behind. */
export function cloneEntityWithPointIds(
  entity: SketchEntity,
  pointIds: ReadonlyMap<PointId, PointId>,
  newId: EntityId,
): SketchEntity | null {
  const base: EntityBase = {
    id: newId,
    construction: entity.construction,
    ...(entity.appearance ? { appearance: { ...entity.appearance } } : {}),
    ...(entity.exportRole ? { exportRole: entity.exportRole } : {}),
    ...(entity.hidden === undefined ? {} : { hidden: entity.hidden }),
    ...(entity.label === undefined ? {} : { label: entity.label }),
  };
  if (entity.kind === "line") {
    const startPointId = pointIds.get(entity.startPointId);
    const endPointId = pointIds.get(entity.endPointId);
    return startPointId && endPointId ? { ...base, endPointId, kind: "line", startPointId } : null;
  }
  if (entity.kind === "bezier") {
    const startPointId = pointIds.get(entity.startPointId);
    const control1PointId = pointIds.get(entity.control1PointId);
    const control2PointId = pointIds.get(entity.control2PointId);
    const endPointId = pointIds.get(entity.endPointId);
    return startPointId && control1PointId && control2PointId && endPointId
      ? { ...base, control1PointId, control2PointId, endPointId, kind: "bezier", startPointId }
      : null;
  }
  if (entity.kind === "circle") {
    const centerPointId = pointIds.get(entity.centerPointId);
    return centerPointId ? { ...base, centerPointId, kind: "circle", radius: entity.radius } : null;
  }
  if (entity.kind === "ellipse") {
    const centerPointId = pointIds.get(entity.centerPointId);
    return centerPointId
      ? {
          ...base,
          centerPointId,
          kind: "ellipse",
          radiusX: entity.radiusX,
          radiusY: entity.radiusY,
        }
      : null;
  }
  const centerPointId = pointIds.get(entity.centerPointId);
  const startPointId = pointIds.get(entity.startPointId);
  const endPointId = pointIds.get(entity.endPointId);
  return centerPointId && startPointId && endPointId
    ? {
        ...base,
        centerPointId,
        endPointId,
        kind: "arc",
        startPointId,
        sweepDirection: entity.sweepDirection,
      }
    : null;
}

export function remapConstraint(
  constraint: SketchConstraint,
  id: ConstraintId,
  entityCopies: ReadonlyMap<EntityId, EntityId>,
  pointCopies: ReadonlyMap<PointId, PointId>,
): SketchConstraint | null {
  const targets = constraintTargets(constraint).map((target) =>
    remapTarget(target, entityCopies, pointCopies),
  );
  if (targets.some((target) => target === null)) return null;
  const mappedTargets = targets.filter((target): target is ConstraintTarget => target !== null);
  const candidate =
    constraint.type === "mirror"
      ? {
          axis: mappedTargets[2],
          counterparts: [mappedTargets[0], mappedTargets[1]],
          id,
          type: "mirror",
        }
      : constraint.type === "symmetric"
        ? {
            id,
            type: "symmetric",
            axis: mappedTargets[2],
            points: mappedTargets
              .slice(0, 2)
              .map((target) => (target.kind === "point" ? target.pointId : undefined)),
          }
        : constraint.type === "rotational"
          ? {
              ...constraint,
              id,
              points: mappedTargets
                .slice(0, 2)
                .map((target) => (target.kind === "point" ? target.pointId : undefined)),
              center: mappedTargets[2]?.kind === "point" ? mappedTargets[2].pointId : undefined,
            }
          : { ...constraint, id, targets: mappedTargets };
  const decoded = Schema.decodeUnknownOption(SketchConstraintSchema)(
    candidate,
    strictDecodeOptions,
  );
  return decoded._tag === "Some" ? decoded.value : null;
}

function remapTarget(
  target: ConstraintTarget,
  entityCopies: ReadonlyMap<EntityId, EntityId>,
  pointCopies: ReadonlyMap<PointId, PointId>,
): ConstraintTarget | null {
  if (target.kind === "point") {
    const pointId = pointCopies.get(target.pointId);
    return pointId ? { kind: "point", pointId } : null;
  }
  const entityId = entityCopies.get(target.entityId);
  if (!entityId) return null;
  return target.kind === "entity"
    ? { entityId, kind: "entity" }
    : { entityId, kind: "node", node: target.node };
}
