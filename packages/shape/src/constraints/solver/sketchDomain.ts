import { modelGeometryDegeneracyTolerance } from "../../geometry/numericPolicy";
import { rebuildRegions } from "../../geometry/regions";
import { entityPointIds, type SketchEntity } from "../../model/entity";
import type { SketchState } from "../../model/sketch";
import { materializeSolverParameters, type SolverParameter } from "../solverMapping";
import { solverParametersInCanonicalDomain } from "./parameterDomain";
import type { SolverParameterId } from "./types";
import { distance } from "../../geometry/vector";

/**
 * Builds the document-wide candidate guard used by numerical line search.
 * Equation-local guards protect relation-specific vectors; this guard protects
 * canonical geometry even when an entity currently has no equations.
 */
export function sketchCandidateDomain(
  state: SketchState,
  parameters: readonly SolverParameter[],
): boolean {
  if (!solverParametersInCanonicalDomain(parameters)) return false;
  const materialized = materializeSolverParameters(state, parameters);
  if (!materialized.ok) return false;
  const candidate = materialized.state;
  const points = new Map(candidate.points.map((point) => [point.id, point]));
  for (const entity of candidate.entities) {
    if (entity.kind === "line") {
      const start = points.get(entity.startPointId);
      const end = points.get(entity.endPointId);
      if (!start || !end || distance(start, end) <= modelGeometryDegeneracyTolerance) {
        return false;
      }
    }
    if (entity.kind === "arc") {
      const center = points.get(entity.centerPointId);
      const start = points.get(entity.startPointId);
      const end = points.get(entity.endPointId);
      if (
        !center ||
        !start ||
        !end ||
        distance(center, start) <= modelGeometryDegeneracyTolerance ||
        distance(center, end) <= modelGeometryDegeneracyTolerance
      ) {
        return false;
      }
    }
  }
  // Parameter candidates cannot change ids, targets, topology, or constraint
  // structure. The command boundary validates those before solving and the
  // materialized result is validated again before commit; repeating full
  // document validation for every finite-difference sample is both redundant
  // and unbounded hot-path work.
  return true;
}

/**
 * Declares parameter coupling introduced by canonical inequality invariants.
 * These groups must be connected before component solving so a valid
 * coordinated Line/Arc move is not rejected as invalid intermediate geometry.
 */
export function sketchDomainParameterGroups(
  state: SketchState,
): readonly (readonly SolverParameterId[])[] {
  const entityGroups = [...state.entities]
    .sort((first, second) => first.id.localeCompare(second.id))
    .flatMap((entity): readonly (readonly SolverParameterId[])[] => {
      if (entity.kind === "line")
        return [pointParameterGroup([entity.startPointId, entity.endPointId])];
      if (entity.kind === "arc")
        return [
          pointParameterGroup([entity.centerPointId, entity.startPointId, entity.endPointId]),
        ];
      return [];
    });
  if (state.regions.length === 0) return entityGroups;

  const entityById = new Map(state.entities.map((entity) => [entity.id, entity]));
  const regionEntityIds = new Set(
    rebuildRegions(state).regions.flatMap((region) => region.entityIds),
  );
  const regionParameters = [...regionEntityIds]
    .sort((first, second) => first.localeCompare(second))
    .flatMap((entityId): readonly SolverParameterId[] => {
      const entity = entityById.get(entityId);
      return entity ? entityParameterGroup(entity) : [];
    });
  return regionParameters.length > 0 ? [...entityGroups, regionParameters] : entityGroups;
}

function pointParameterGroup(
  pointIds: readonly SketchState["points"][number]["id"][],
): readonly SolverParameterId[] {
  return pointIds.flatMap((pointId): readonly SolverParameterId[] => [
    `point:${pointId}:x`,
    `point:${pointId}:y`,
  ]);
}

function entityParameterGroup(entity: SketchEntity): readonly SolverParameterId[] {
  const pointParameters = pointParameterGroup(entityPointIds(entity));
  if (entity.kind === "circle") return [...pointParameters, `entity:${entity.id}:radius`];
  if (entity.kind === "ellipse")
    return [...pointParameters, `entity:${entity.id}:radiusX`, `entity:${entity.id}:radiusY`];
  return pointParameters;
}
