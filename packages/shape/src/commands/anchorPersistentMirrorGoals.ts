import { modelCoordinateTolerance, modelSolverGoalTolerance } from "../geometry/numericPolicy";
import { entityPointIds } from "../model/entity";
import type { EntityId } from "../model/ids";
import { getEntity, type SketchState } from "../model/sketch";
import {
  isSolverParameterFixed,
  mapSketchSolverParameters,
  type SolverParameter,
} from "../constraints/solverMapping";
import type { SolverEditGoal } from "../constraints/solver/numericalKernel";
import type { SolverParameterId } from "../constraints/solver/types";

/**
 * Applies the unordered Mirror and point symmetry edit rule at the central
 * command/solver boundary. Edited members keep untouched parameters anchored;
 * the opposite counterpart solves. A counterpart edit anchors an untouched
 * axis, while an axis edit frees both counterparts.
 */
export function anchorPersistentMirrorGoals(
  state: SketchState,
  directGoals: readonly SolverEditGoal[],
): readonly SolverEditGoal[] {
  if (directGoals.length === 0) return directGoals;
  if (
    !state.constraints.some(
      (constraint) => constraint.type === "mirror" || constraint.type === "symmetric",
    )
  )
    return directGoals;
  const parameters = mapSketchSolverParameters(state);
  const parameterById = new Map(parameters.map((parameter) => [parameter.id, parameter]));
  const directTargets = new Set(directGoals.map((goal) => goal.parameterId));
  const anchors = new Set<SolverParameterId>();
  const parameterIdsByEntity = new Map(
    state.entities.map((entity) => [
      entity.id,
      entitySolverParameterIds(state, entity.id, parameters),
    ]),
  );
  const mirrorParticipants = new Set(
    state.constraints.flatMap((constraint) =>
      constraint.type === "mirror"
        ? [
            constraint.axis.entityId,
            constraint.counterparts[0].entityId,
            constraint.counterparts[1].entityId,
          ]
        : [],
    ),
  );
  const directlyEdited = new Set(
    [...parameterIdsByEntity].flatMap(([entityId, parameterIds]) =>
      mirrorParticipants.has(entityId) && intersects(parameterIds, directTargets) ? [entityId] : [],
    ),
  );
  for (const constraint of state.constraints) {
    if (constraint.type !== "symmetric") continue;
    const axisParameters = parameterIdsByEntity.get(constraint.axis.entityId) ?? [];
    const pointParameters = constraint.points.map((id): SolverParameterId[] => [
      `point:${id}:x`,
      `point:${id}:y`,
    ]);
    const editedPoints = pointParameters.filter((ids) => intersects(ids, directTargets));
    if (editedPoints.length === 0) continue;
    for (const ids of editedPoints) addUntargeted(anchors, directTargets, ids);
    if (!intersects(axisParameters, directTargets))
      addUntargeted(anchors, directTargets, axisParameters);
  }
  const affected = new Set(directlyEdited);
  let changed = true;
  while (changed) {
    changed = false;
    for (const constraint of state.constraints) {
      if (constraint.type !== "mirror") continue;
      const axisId = constraint.axis.entityId;
      const firstId = constraint.counterparts[0].entityId;
      const secondId = constraint.counterparts[1].entityId;
      if (affected.has(axisId)) {
        changed = addAffected(affected, firstId) || changed;
        changed = addAffected(affected, secondId) || changed;
      }
      if (affected.has(firstId)) changed = addAffected(affected, secondId) || changed;
      if (affected.has(secondId)) changed = addAffected(affected, firstId) || changed;
    }
  }

  for (const entityId of directlyEdited) {
    addUntargeted(anchors, directTargets, parameterIdsByEntity.get(entityId) ?? []);
  }
  for (const constraint of state.constraints) {
    if (constraint.type !== "mirror") continue;
    const axisId = constraint.axis.entityId;
    const counterpartAffected = constraint.counterparts.some((target) =>
      affected.has(target.entityId),
    );
    if (counterpartAffected && !affected.has(axisId))
      addUntargeted(anchors, directTargets, parameterIdsByEntity.get(axisId) ?? []);
  }

  if (anchors.size === 0) return directGoals;
  return [
    ...directGoals,
    ...[...anchors]
      .sort((first, second) => first.localeCompare(second))
      .flatMap((parameterId) => {
        const parameter = parameterById.get(parameterId);
        return parameter && !isSolverParameterFixed(parameter)
          ? [anchorGoal(state, parameter)]
          : [];
      }),
  ];
}

function entitySolverParameterIds(
  state: SketchState,
  entityId: EntityId,
  parameters: readonly SolverParameter[],
): SolverParameterId[] {
  const entity = getEntity(state, entityId);
  if (!entity) return [];
  const pointIds = new Set(
    entityPointIds(entity).flatMap((pointId) => [`point:${pointId}:x`, `point:${pointId}:y`]),
  );
  return parameters.flatMap((parameter) =>
    (parameter.kind === "pointCoordinate" && pointIds.has(parameter.id)) ||
    (parameter.kind === "entityScalar" && parameter.entityId === entity.id)
      ? [parameter.id]
      : [],
  );
}

function addAffected(affected: Set<EntityId>, entityId: EntityId): boolean {
  if (affected.has(entityId)) return false;
  affected.add(entityId);
  return true;
}

function intersects(
  parameterIds: readonly SolverParameterId[],
  directTargets: ReadonlySet<SolverParameterId>,
): boolean {
  return parameterIds.some((parameterId) => directTargets.has(parameterId));
}

function addUntargeted(
  anchors: Set<SolverParameterId>,
  directTargets: ReadonlySet<SolverParameterId>,
  parameterIds: readonly SolverParameterId[],
): void {
  for (const parameterId of parameterIds) {
    if (!directTargets.has(parameterId)) anchors.add(parameterId);
  }
}

function anchorGoal(state: SketchState, parameter: SolverParameter): SolverEditGoal {
  const featureScale = Math.max(1, Math.abs(parameter.value));
  return {
    acceptanceTolerance: Math.max(
      modelCoordinateTolerance(state.points, featureScale),
      modelSolverGoalTolerance,
    ),
    id: `mirror-anchor:${parameter.id}`,
    objectiveScale: featureScale,
    parameterId: parameter.id,
    target: parameter.value,
  };
}
