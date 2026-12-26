import { hasConstraint } from "../../constraints/geometricConstraints";
import { modelGeometryDegeneracyTolerance } from "../../geometry/numericPolicy";
import { mirrorPoint } from "../../geometry/transforms";
import { distance } from "../../geometry/vector";
import { constraintTargets, type SketchConstraint } from "../../model/constraint";
import { getEntity, getPoint } from "../../model/sketch";
import { resolveEntity } from "../../model/resolveEntity";
import type { ShapeDocument } from "../../model/shapeDocument";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import {
  currentEntityTargets,
  currentPointTargets,
  planSolverGoals,
  pointTargets,
} from "../solverGoalPlanning";

/** Retain the first point and line frame while the central solve reflects the second. */
export function applySymmetricConstraint(
  document: ShapeDocument,
  payload: CommandPayload<"applySymmetricConstraint">,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const first = getPoint(document.sketch, payload.first.pointId);
  const second = getPoint(document.sketch, payload.second.pointId);
  if (!first || !second) return rejectedCommandOutcome("Symmetric needs two points");
  if (first.id === second.id) return rejectedCommandOutcome("Symmetric needs two distinct points");
  const axisEntity = getEntity(document.sketch, payload.axis.entityId);
  if (!axisEntity || axisEntity.kind !== "line")
    return rejectedCommandOutcome("Symmetric axis must be a line");
  const axis = resolveEntity(document.sketch, axisEntity);
  if (axis.kind !== "line" || distance(axis.start, axis.end) <= modelGeometryDegeneracyTolerance)
    return rejectedCommandOutcome("Symmetric axis must have a direction");
  const constraint: SketchConstraint = {
    id: sequencer.nextConstraintId(),
    type: "symmetric",
    points: [first.id, second.id],
    axis: payload.axis,
  };
  if (hasConstraint(document.sketch, "symmetric", constraintTargets(constraint)))
    return rejectedCommandOutcome("Symmetric constraint already applied");
  const goals = planSolverGoals(document.sketch, `symmetric:${constraint.id}`, [
    ...currentEntityTargets(document.sketch, axisEntity.id),
    ...currentPointTargets(document.sketch, first.id),
    ...pointTargets(second.id, mirrorPoint(first, axis)),
  ]);
  if (!goals.ok)
    return {
      ok: false,
      diagnostics: goals.diagnostics,
      patches: [],
      message: goals.diagnostics[0]?.message ?? "Symmetric constraint rejected",
    };
  return {
    ok: true,
    patches: [{ kind: "constraintAdd", constraint }],
    nextDocument: {
      ...document,
      sketch: { ...document.sketch, constraints: [...document.sketch.constraints, constraint] },
    },
    diagnostics: [],
    message: "Symmetric constraint applied",
    solverGoals: goals.goals,
  };
}
