import type { ConstraintDiagnostic } from "../constraints/diagnostics";
import type { SolverEditGoal } from "../constraints/solver/numericalKernel";
import type { SolverParameterId } from "../constraints/solver/types";
import {
  isSolverParameterFixed,
  mapSketchSolverParameters,
  type SolverParameter,
} from "../constraints/solverMapping";
import { modelCoordinateTolerance } from "../geometry/numericPolicy";
import { entityPointIds } from "../model/entity";
import type { EntityId, PointId } from "../model/ids";
import type { SketchPoint } from "../model/point";
import { getEntity, getPoint, type SketchState } from "../model/sketch";

export type SolverParameterTarget = {
  readonly parameterId: SolverParameterId;
  readonly target: number;
};

export type SolverGoalPlan =
  | {
      readonly diagnostics: readonly [];
      readonly goals: readonly SolverEditGoal[];
      readonly ok: true;
    }
  | {
      readonly diagnostics: readonly ConstraintDiagnostic[];
      readonly goals: readonly [];
      readonly ok: false;
    };

/** Compiles handler-owned target meaning into deterministic transient solver goals. */
export function planSolverGoals(
  state: SketchState,
  idPrefix: string,
  requestedTargets: readonly SolverParameterTarget[],
): SolverGoalPlan {
  const parameters = mapSketchSolverParameters(state);
  const parameterById = new Map(parameters.map((parameter) => [parameter.id, parameter]));
  const targets = new Map<SolverParameterId, number>();
  for (const requested of requestedTargets) {
    const existing = targets.get(requested.parameterId);
    if (existing !== undefined && existing !== requested.target)
      return rejected("edit-blocked", `Conflicting targets for ${requested.parameterId}`);
    targets.set(requested.parameterId, requested.target);
  }

  const goals: SolverEditGoal[] = [];
  for (const [parameterId, target] of [...targets].sort(([first], [second]) =>
    first.localeCompare(second),
  )) {
    const parameter = parameterById.get(parameterId);
    if (!parameter) return rejected("invalid-constraint-target", `Missing target ${parameterId}`);
    if (isSolverParameterFixed(parameter)) {
      if (parameter.value === target) continue;
      return fixedRejection(parameter, idPrefix);
    }
    goals.push(goal(state, idPrefix, parameter, target));
  }
  return { diagnostics: [], goals, ok: true };
}

export function currentEntityTargets(
  state: SketchState,
  entityId: EntityId,
): readonly SolverParameterTarget[] {
  const entity = getEntity(state, entityId);
  if (!entity) return [];
  const targets = entityPointIds(entity).flatMap((pointId) => currentPointTargets(state, pointId));
  if (entity.kind === "circle")
    targets.push({ parameterId: `entity:${entity.id}:radius`, target: entity.radius });
  if (entity.kind === "ellipse")
    targets.push(
      { parameterId: `entity:${entity.id}:radiusX`, target: entity.radiusX },
      { parameterId: `entity:${entity.id}:radiusY`, target: entity.radiusY },
    );
  return targets;
}

export function currentPointTargets(
  state: SketchState,
  pointId: PointId,
): readonly SolverParameterTarget[] {
  const point = getPoint(state, pointId);
  return point ? pointTargets(pointId, point) : [];
}

export function pointTargets(
  pointId: PointId,
  point: SketchPoint,
): readonly SolverParameterTarget[] {
  return [
    { parameterId: `point:${pointId}:x`, target: point.x },
    { parameterId: `point:${pointId}:y`, target: point.y },
  ];
}

function goal(
  state: SketchState,
  idPrefix: string,
  parameter: SolverParameter,
  target: number,
): SolverEditGoal {
  const featureScale = Math.max(1, Math.abs(parameter.value), Math.abs(target));
  const objectiveScale =
    target === parameter.value ? featureScale : Math.max(1, Math.abs(target - parameter.value));
  return {
    acceptanceTolerance: modelCoordinateTolerance(state.points, featureScale),
    id: `${idPrefix}:${parameter.id}`,
    objectiveScale,
    parameterId: parameter.id,
    target,
  };
}

function rejected(code: ConstraintDiagnostic["code"], message: string): SolverGoalPlan {
  return { diagnostics: [{ code, message, severity: "error" }], goals: [], ok: false };
}

function fixedRejection(parameter: SolverParameter, idPrefix: string): SolverGoalPlan {
  const owner = parameter.fixedBy[0];
  const message =
    owner?.kind === "fixedConstraint"
      ? `Fixed constraint ${owner.constraintId} prevents the requested edit`
      : idPrefix === "move" || idPrefix === "rotate" || idPrefix === "scale"
        ? "Locked geometry cannot move"
        : "Fixed geometry cannot satisfy the requested relation";
  return {
    diagnostics: [
      {
        code: "fixed-geometry",
        ...(owner?.kind === "pointLock" ? { pointId: owner.pointId } : {}),
        ...(owner?.kind === "entityLock" || owner?.kind === "fixedConstraint"
          ? { entityId: owner.entityId }
          : {}),
        ...(owner?.kind === "fixedConstraint" ? { constraintId: owner.constraintId } : {}),
        message,
        severity: "error",
      },
    ],
    goals: [],
    ok: false,
  };
}
