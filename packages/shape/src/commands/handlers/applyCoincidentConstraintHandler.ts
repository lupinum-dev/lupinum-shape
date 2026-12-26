import { constraintKey } from "../../constraints/geometricConstraints";
import type { PointConstraintTarget, SketchConstraint } from "../../model/constraint";
import { getPoint } from "../../model/sketch";
import type { ShapeDocument } from "../../model/shapeDocument";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import { currentPointTargets, planSolverGoals, pointTargets } from "../solverGoalPlanning";

export type ApplyCoincidentConstraintPayload = CommandPayload<"applyCoincidentConstraint">;

/**
 * Builds one coincidence relation plus transient goals that retain the first
 * point and place the second point through the central atomic solve.
 */
export function applyCoincidentConstraint(
  document: ShapeDocument,
  payload: ApplyCoincidentConstraintPayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  if (payload.first.pointId === payload.second.pointId) {
    return rejectedCommandOutcome("Connect needs a different node");
  }

  const firstPoint = getPoint(document.sketch, payload.first.pointId);
  const secondPoint = getPoint(document.sketch, payload.second.pointId);

  if (!firstPoint || !secondPoint) {
    return rejectedCommandOutcome("Coincident needs two nodes");
  }

  const targets: [PointConstraintTarget, PointConstraintTarget] = [
    { kind: "point", pointId: payload.first.pointId },
    { kind: "point", pointId: payload.second.pointId },
  ];
  const key = constraintKey("coincident", targets);
  const duplicate = document.sketch.constraints.some(
    (constraint) =>
      !("value" in constraint) &&
      constraint.type === "coincident" &&
      constraintKey("coincident", constraint.targets) === key,
  );
  if (duplicate) return rejectedCommandOutcome("Coincident constraint already applied");

  const constraint: SketchConstraint = {
    id: sequencer.nextConstraintId(),
    type: "coincident",
    targets,
  };
  const goals = planSolverGoals(document.sketch, `coincident:${constraint.id}`, [
    ...currentPointTargets(document.sketch, firstPoint.id),
    ...pointTargets(secondPoint.id, firstPoint),
  ]);
  if (!goals.ok)
    return {
      diagnostics: goals.diagnostics,
      message: goals.diagnostics[0]?.message ?? "Coincident constraint rejected",
      ok: false,
      patches: [],
    };
  const nextSketch = {
    ...document.sketch,
    constraints: [...document.sketch.constraints, constraint],
  };

  return {
    patches: [{ kind: "constraintAdd", constraint }],
    nextDocument: { ...document, sketch: nextSketch },
    diagnostics: [],
    ok: true,
    message: "Coincident constraint applied",
    solverGoals: goals.goals,
  };
}
