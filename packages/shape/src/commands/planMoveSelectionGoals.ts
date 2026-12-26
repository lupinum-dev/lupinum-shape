import { modelMinimumIntentionalFeature } from "../geometry/numericPolicy";
import { getNodePoint } from "../geometry/nodes";
import { pointAtAngle } from "../geometry/transforms";
import { add, distance } from "../geometry/vector";
import { entityPointIds } from "../model/entity";
import type { PointId } from "../model/ids";
import type { SketchPoint } from "../model/point";
import type { SelectionRef } from "../model/selection";
import { getEntity, getPoint, type SketchState } from "../model/sketch";
import { resolveEntity } from "../model/resolveEntity";
import type { ConstraintDiagnostic } from "../constraints/diagnostics";
import { planSolverGoals } from "./solverGoalPlanning";
import type { SolverParameterId } from "../constraints/solver/types";

export type MoveSelectionGoalPlan =
  | {
      readonly diagnostics: readonly [];
      readonly goals: readonly import("../constraints/solver/numericalKernel").SolverEditGoal[];
      readonly ok: true;
    }
  | {
      readonly diagnostics: readonly ConstraintDiagnostic[];
      readonly goals: readonly [];
      readonly ok: false;
    };

/** Converts one move command into transient solver targets without mutating geometry. */
export function planMoveSelectionGoals(
  state: SketchState,
  selection: readonly SelectionRef[],
  delta: SketchPoint,
): MoveSelectionGoalPlan {
  const targets = new Map<SolverParameterId, number>();

  for (const selected of selection) {
    if (selected.kind === "dimension" || selected.kind === "constraint")
      return rejected("edit-blocked", "Only geometry can be moved");
    if (selected.kind === "entity") {
      const entity = getEntity(state, selected.entityId);
      if (!entity) return rejected("invalid-constraint-target", "Move target does not exist");
      for (const pointId of entityPointIds(entity)) translatePoint(state, targets, pointId, delta);
      continue;
    }
    if (selected.kind === "point") {
      if (!getPoint(state, selected.pointId))
        return rejected("invalid-constraint-target", "Move target does not exist");
      translatePoint(state, targets, selected.pointId, delta);
      continue;
    }
    if (selected.kind !== "handle") continue;
    const entity = getEntity(state, selected.entityId);
    if (!entity) return rejected("invalid-constraint-target", "Move target does not exist");
    if (
      selected.handle === "midpoint" ||
      selected.handle === "arcMid" ||
      selected.handle === "bezierMid"
    ) {
      for (const pointId of entityPointIds(entity)) translatePoint(state, targets, pointId, delta);
      continue;
    }
    const resolved = resolveEntity(state, entity);
    const handlePoint = getNodePoint(resolved, selected.handle);
    if (!handlePoint) return rejected("invalid-constraint-target", "Move handle does not exist");
    const targetPoint = add(handlePoint, delta);
    if (entity.kind === "circle" && resolved.kind === "circle" && selected.handle === "radius") {
      targets.set(
        `entity:${entity.id}:radius`,
        Math.max(modelMinimumIntentionalFeature, distance(resolved.center, targetPoint)),
      );
      continue;
    }
    if (entity.kind === "ellipse" && resolved.kind === "ellipse") {
      if (selected.handle === "radiusX")
        targets.set(
          `entity:${entity.id}:radiusX`,
          Math.max(modelMinimumIntentionalFeature, Math.abs(targetPoint.x - resolved.center.x)),
        );
      if (selected.handle === "radiusY")
        targets.set(
          `entity:${entity.id}:radiusY`,
          Math.max(modelMinimumIntentionalFeature, Math.abs(targetPoint.y - resolved.center.y)),
        );
      continue;
    }
    if (entity.kind === "arc" && resolved.kind === "arc" && selected.handle === "radius") {
      const radius = Math.max(
        modelMinimumIntentionalFeature,
        distance(resolved.center, targetPoint),
      );
      setPointTarget(
        targets,
        entity.startPointId,
        pointAtAngle(resolved.center, radius, resolved.startAngle),
      );
      setPointTarget(
        targets,
        entity.endPointId,
        pointAtAngle(resolved.center, radius, resolved.endAngle),
      );
    }
  }

  if (targets.size === 0) return rejected("edit-blocked", "Select movable geometry");
  const plan = planSolverGoals(
    state,
    "move",
    [...targets].map(([parameterId, target]) => ({ parameterId, target })),
  );
  return plan.ok
    ? { diagnostics: [], goals: plan.goals, ok: true }
    : { diagnostics: plan.diagnostics, goals: [], ok: false };
}

function translatePoint(
  state: SketchState,
  targets: Map<SolverParameterId, number>,
  pointId: PointId,
  delta: SketchPoint,
): void {
  const point = getPoint(state, pointId);
  if (!point) return;
  setPointTarget(targets, pointId, add(point, delta));
}

function setPointTarget(
  targets: Map<SolverParameterId, number>,
  pointId: PointId,
  point: SketchPoint,
): void {
  targets.set(`point:${pointId}:x`, point.x);
  targets.set(`point:${pointId}:y`, point.y);
}

function rejected(code: ConstraintDiagnostic["code"], message: string): MoveSelectionGoalPlan {
  return { diagnostics: [{ code, message, severity: "error" }], goals: [], ok: false };
}
