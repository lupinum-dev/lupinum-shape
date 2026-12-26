import type { DrivingDimensionalSketchConstraint } from "../model/constraint";
import type { DimensionId, PointId } from "../model/ids";
import type { EntityNodeRef } from "../model/selection";
import type { SketchState } from "../model/sketch";
import { getDimension, getEntity, getPoint } from "../model/sketch";
import { pointIdForEntityNode, type ResolvedLineEntity } from "../model/entity";
import { resolveEntity } from "../model/resolveEntity";
import { lineAngle, normalizeAngle, pointAtAngle } from "../geometry/transforms";
import { distance } from "../geometry/vector";
import { modelCoordinateTolerance, modelSolverGoalTolerance } from "../geometry/numericPolicy";
import { linearDimensionMode } from "../constraints/dimensions";
import type { ConstraintDiagnostic } from "../constraints/diagnostics";
import { projectedDimensionPoint } from "../constraints/constraintQueries";
import type { SolverEditGoal } from "../constraints/solver/numericalKernel";
import type { SolverParameterId } from "../constraints/solver/types";
import { isSolverParameterFixed, mapSketchSolverParameters } from "../constraints/solverMapping";

export type DimensionEditPlan =
  | {
      readonly candidate: SketchState;
      readonly diagnostics: readonly [];
      readonly goals: readonly SolverEditGoal[];
      readonly ok: true;
    }
  | {
      readonly diagnostics: readonly ConstraintDiagnostic[];
      readonly goals: readonly [];
      readonly ok: false;
    };

type DimensionTargetPlan =
  | {
      readonly diagnostics: readonly ConstraintDiagnostic[];
      readonly goals: readonly [];
      readonly ok: false;
    }
  | { readonly ok: true; readonly values: ReadonlyMap<SolverParameterId, number> };

/** Plans a driving-dimension edit without pre-solving or mutating canonical geometry. */
export function planDimensionEdit(
  state: SketchState,
  dimensionId: DimensionId,
  value: number,
  preferredNode?: EntityNodeRef,
): DimensionEditPlan {
  const dimension = getDimension(state, dimensionId);
  if (!dimension) return rejected(dimensionId, "dimension-target-missing", "Dimension not found");
  if (
    !Number.isFinite(value) ||
    value < 0 ||
    (value === 0 &&
      state.constraints.find((c) => c.id === dimension.constraintId)?.type !== "pointLineDistance")
  )
    return rejected(dimensionId, "invalid-dimension-value", "Enter a positive dimension");

  const constraintIndex = state.constraints.findIndex(
    (constraint) =>
      constraint.id === dimension.constraintId &&
      "mode" in constraint &&
      constraint.mode === "driving",
  );
  const constraint = state.constraints[constraintIndex];
  if (!constraint || !("value" in constraint) || constraint.mode !== "driving")
    return rejected(dimensionId, "edit-blocked", "Reference dimensions cannot drive geometry");
  const updatedConstraint: DrivingDimensionalSketchConstraint = { ...constraint, value };
  const candidate: SketchState = {
    ...state,
    constraints: state.constraints.map((current, index) =>
      index === constraintIndex ? updatedConstraint : current,
    ),
  };
  const targets = dimensionTargets(state, dimensionId, updatedConstraint, value, preferredNode);
  if (!targets.ok) return targets;
  const parameterById = new Map(
    mapSketchSolverParameters(state).map((parameter) => [parameter.id, parameter]),
  );
  return {
    candidate,
    diagnostics: [],
    goals: [...targets.values]
      .filter(([parameterId, target]) => {
        const parameter = parameterById.get(parameterId);
        return !parameter || !isSolverParameterFixed(parameter) || parameter.value !== target;
      })
      .sort(([first], [second]) => first.localeCompare(second))
      .map(([parameterId, target]) => dimensionGoal(state, dimensionId, parameterId, target)),
    ok: true,
  };
}

function dimensionTargets(
  state: SketchState,
  dimensionId: DimensionId,
  constraint: DrivingDimensionalSketchConstraint,
  value: number,
  preferredNode: EntityNodeRef | undefined,
):
  | {
      readonly diagnostics: readonly ConstraintDiagnostic[];
      readonly goals: readonly [];
      readonly ok: false;
    }
  | { readonly ok: true; readonly values: ReadonlyMap<SolverParameterId, number> } {
  if (constraint.type === "pointLineDistance") {
    const point = getPoint(state, constraint.targets[0].pointId);
    const entity = getEntity(state, constraint.targets[1].entityId);
    const line = entity?.kind === "line" ? resolveEntity(state, entity) : null;
    if (!point || line?.kind !== "line")
      return targetRejected(
        dimensionId,
        "dimension-target-missing",
        "Point-line distance needs a point and a line",
      );
    const dx = line.end.x - line.start.x;
    const dy = line.end.y - line.start.y;
    const length = Math.hypot(dx, dy);
    if (length === 0)
      return targetRejected(
        dimensionId,
        "invalid-dimension-constraint",
        "Point-line distance needs a nonzero-length line",
      );
    // A fixed measured point leaves the line free to satisfy the constraint.
    if (!pointAxesMovable(state, point.id, ["x", "y"])) return { ok: true, values: new Map() };
    const current = (dx * (point.y - line.start.y) - dy * (point.x - line.start.x)) / length;
    const delta = constraint.side * value - current;
    return {
      ok: true,
      values: pointTargets([
        [point.id, { x: point.x - (dy / length) * delta, y: point.y + (dx / length) * delta }],
      ]),
    };
  }
  if (constraint.type === "angle") return angleTargets(state, dimensionId, constraint, value);

  if (
    constraint.type === "distance" ||
    constraint.type === "horizontalDistance" ||
    constraint.type === "verticalDistance"
  ) {
    const mode = linearDimensionMode(constraint);
    if (!mode)
      return targetRejected(dimensionId, "dimension-target-missing", "Dimension target not found");
    return linearTargets(state, dimensionId, constraint, value, preferredNode, mode);
  }

  const target = constraint.targets[0];
  if (target.kind !== "entity")
    return targetRejected(dimensionId, "dimension-target-missing", "Dimension target not found");
  const entity = getEntity(state, target.entityId);
  if (!entity || (entity.kind !== "circle" && entity.kind !== "arc"))
    return targetRejected(dimensionId, "dimension-target-missing", "Dimension target not found");
  const radius = constraint.type === "diameter" ? value / 2 : value;
  if (entity.kind === "circle") {
    if (!parameterMovable(state, `entity:${entity.id}:radius`))
      return targetRejected(dimensionId, "fixed-geometry", "Fixed geometry cannot be resized");
    return {
      ok: true,
      values: new Map<SolverParameterId, number>([[`entity:${entity.id}:radius`, radius]]),
    };
  }
  const resolved = resolveEntity(state, entity);
  if (resolved.kind !== "arc")
    return targetRejected(dimensionId, "dimension-target-missing", "Dimension target not found");
  if (
    !pointAxesMovable(state, entity.startPointId, ["x", "y"]) ||
    !pointAxesMovable(state, entity.endPointId, ["x", "y"])
  )
    return targetRejected(dimensionId, "fixed-geometry", "Fixed geometry cannot be resized");
  return {
    ok: true,
    values: pointTargets([
      [entity.centerPointId, resolved.center],
      [entity.startPointId, pointAtAngle(resolved.center, radius, resolved.startAngle)],
      [entity.endPointId, pointAtAngle(resolved.center, radius, resolved.endAngle)],
    ]),
  };
}

function linearTargets(
  state: SketchState,
  dimensionId: DimensionId,
  constraint: Extract<
    DrivingDimensionalSketchConstraint,
    { readonly type: "distance" | "horizontalDistance" | "verticalDistance" }
  >,
  value: number,
  preferredNode: EntityNodeRef | undefined,
  mode: "aligned" | "horizontal" | "vertical",
): DimensionTargetPlan {
  const [firstTarget, secondTarget] = constraint.targets;
  const first = getPoint(state, firstTarget.pointId);
  const second = getPoint(state, secondTarget.pointId);
  if (!first || !second)
    return targetRejected(dimensionId, "dimension-target-missing", "Dimension target not found");
  const preferredPointId = preferredNode
    ? (() => {
        const entity = getEntity(state, preferredNode.entityId);
        return entity ? pointIdForEntityNode(entity, preferredNode.node) : null;
      })()
    : null;
  if (
    preferredNode &&
    preferredPointId !== firstTarget.pointId &&
    preferredPointId !== secondTarget.pointId
  )
    return targetRejected(
      dimensionId,
      "invalid-dimension-constraint",
      "Preferred dimension node is not a measured endpoint",
    );
  const axes: readonly ("x" | "y")[] =
    mode === "horizontal" ? ["x"] : mode === "vertical" ? ["y"] : ["x", "y"];
  let moveFirst = preferredPointId === secondTarget.pointId;
  const requestedMovingId = moveFirst ? firstTarget.pointId : secondTarget.pointId;
  const alternativeMovingId = moveFirst ? secondTarget.pointId : firstTarget.pointId;
  if (!pointAxesMovable(state, requestedMovingId, axes)) {
    if (preferredNode)
      return targetRejected(dimensionId, "fixed-geometry", "Fixed geometry cannot be resized");
    if (!pointAxesMovable(state, alternativeMovingId, axes))
      return targetRejected(dimensionId, "fixed-geometry", "Fixed geometry cannot be resized");
    moveFirst = !moveFirst;
  }
  const anchor = moveFirst ? second : first;
  const moving = moveFirst ? first : second;
  const movingPointId = moveFirst ? firstTarget.pointId : secondTarget.pointId;
  const projected = projectedDimensionPoint(anchor, moving, value, mode);
  return {
    ok: true,
    values: new Map([
      ...coordinateTargets(moveFirst ? secondTarget.pointId : firstTarget.pointId, anchor, axes),
      ...coordinateTargets(movingPointId, projected, axes),
    ]),
  };
}

function angleTargets(
  state: SketchState,
  dimensionId: DimensionId,
  constraint: Extract<DrivingDimensionalSketchConstraint, { readonly type: "angle" }>,
  value: number,
): DimensionTargetPlan {
  const [firstTarget, secondTarget] = constraint.targets;
  const first = getEntity(state, firstTarget.entityId);
  const second = getEntity(state, secondTarget.entityId);
  if (!first || !second || first.kind !== "line" || second.kind !== "line")
    return targetRejected(dimensionId, "dimension-target-missing", "Angle dimension needs lines");
  const resolvedFirst = resolveEntity(state, first);
  const resolvedSecond = resolveEntity(state, second);
  if (resolvedFirst.kind !== "line" || resolvedSecond.kind !== "line")
    return targetRejected(dimensionId, "dimension-target-missing", "Angle dimension needs lines");
  const currentSigned = normalizeAngle(lineAngle(resolvedSecond) - lineAngle(resolvedFirst));
  const sign = currentSigned < 0 ? -1 : 1;
  let movingEntity = second;
  let movingLine = resolvedSecond;
  let referenceLine = resolvedFirst;
  let targetAngle = lineAngle(resolvedFirst) + value * sign;
  let anchor = lineRotationAnchor(referenceLine, movingLine);
  let movingPointId = anchor.node === "start" ? movingEntity.endPointId : movingEntity.startPointId;
  if (!pointAxesMovable(state, movingPointId, ["x", "y"])) {
    movingEntity = first;
    movingLine = resolvedFirst;
    referenceLine = resolvedSecond;
    targetAngle = lineAngle(resolvedSecond) - value * sign;
    anchor = lineRotationAnchor(referenceLine, movingLine);
    movingPointId = anchor.node === "start" ? movingEntity.endPointId : movingEntity.startPointId;
    if (!pointAxesMovable(state, movingPointId, ["x", "y"]))
      return targetRejected(dimensionId, "fixed-geometry", "Fixed geometry cannot be resized");
  }
  const length = distance(movingLine.start, movingLine.end);
  const next =
    anchor.node === "start"
      ? pointAtAngle(anchor.point, length, targetAngle)
      : pointAtAngle(anchor.point, length, targetAngle + Math.PI);
  const movingAnchorPointId =
    anchor.node === "start" ? movingEntity.startPointId : movingEntity.endPointId;
  return {
    ok: true,
    values: pointTargets([
      [referenceLine.startPointId, referenceLine.start],
      [referenceLine.endPointId, referenceLine.end],
      [movingAnchorPointId, anchor.point],
      [movingPointId, next],
    ]),
  };
}

function lineRotationAnchor(
  first: ResolvedLineEntity,
  second: ResolvedLineEntity,
): { readonly node: "end" | "start"; readonly point: { readonly x: number; readonly y: number } } {
  const tolerance = modelCoordinateTolerance([first.start, first.end, second.start, second.end]);
  const candidates: Array<{
    readonly first: { readonly x: number; readonly y: number };
    readonly node: "end" | "start";
    readonly point: { readonly x: number; readonly y: number };
  }> = [
    { first: first.start, node: "start", point: second.start },
    { first: first.end, node: "start", point: second.start },
    { first: first.start, node: "end", point: second.end },
    { first: first.end, node: "end", point: second.end },
  ];
  return (
    candidates.find((candidate) => distance(candidate.first, candidate.point) <= tolerance) ?? {
      node: "start",
      point: second.start,
    }
  );
}

function pointTargets(
  targets: readonly [PointId, { readonly x: number; readonly y: number }][],
): ReadonlyMap<SolverParameterId, number> {
  const values = new Map<SolverParameterId, number>();
  for (const [pointId, point] of targets) {
    values.set(`point:${pointId}:x`, point.x);
    values.set(`point:${pointId}:y`, point.y);
  }
  return values;
}

function coordinateTargets(
  pointId: PointId,
  point: { readonly x: number; readonly y: number },
  axes: readonly ("x" | "y")[],
): ReadonlyMap<SolverParameterId, number> {
  const values = new Map<SolverParameterId, number>();
  for (const axis of axes) values.set(`point:${pointId}:${axis}`, point[axis]);
  return values;
}

function pointAxesMovable(
  state: SketchState,
  pointId: PointId,
  axes: readonly ("x" | "y")[],
): boolean {
  return axes.every((axis) => parameterMovable(state, `point:${pointId}:${axis}`));
}

function parameterMovable(state: SketchState, parameterId: SolverParameterId): boolean {
  const parameter = mapSketchSolverParameters(state).find(
    (candidate) => candidate.id === parameterId,
  );
  return parameter !== undefined && !isSolverParameterFixed(parameter);
}

function dimensionGoal(
  state: SketchState,
  dimensionId: DimensionId,
  parameterId: SolverParameterId,
  target: number,
): SolverEditGoal {
  const objectiveScale = Math.max(1, Math.abs(target));
  return {
    acceptanceTolerance: Math.max(
      modelCoordinateTolerance(state.points, objectiveScale),
      modelSolverGoalTolerance,
    ),
    id: `dimension:${dimensionId}:${parameterId}`,
    objectiveScale,
    parameterId,
    target,
  };
}

function rejected(
  dimensionId: DimensionId,
  code: ConstraintDiagnostic["code"],
  message: string,
): DimensionEditPlan {
  return {
    diagnostics: [{ code, dimensionId, message, severity: "error" }],
    goals: [],
    ok: false,
  };
}

function targetRejected(
  dimensionId: DimensionId,
  code: ConstraintDiagnostic["code"],
  message: string,
): DimensionTargetPlan {
  return {
    diagnostics: [{ code, dimensionId, message, severity: "error" }],
    goals: [],
    ok: false,
  };
}
