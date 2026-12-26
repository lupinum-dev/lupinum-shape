import { constraintKey } from "../../constraints/geometricConstraints";
import { lineAngle, pointAtAngle } from "../../geometry/transforms";
import { distance } from "../../geometry/vector";
import type { EntityConstraintTarget, SketchConstraint } from "../../model/constraint";
import { getEntity } from "../../model/sketch";
import { resolveEntity } from "../../model/resolveEntity";
import type { ShapeDocument } from "../../model/shapeDocument";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import type { DomainPatch } from "../../transactions/domainPatch";
import {
  currentEntityTargets,
  currentPointTargets,
  planSolverGoals,
  pointTargets,
} from "../solverGoalPlanning";

export type ApplyEqualLineConstraintPayload = CommandPayload<"applyEqualLineConstraint">;

/**
 * Builds one equal-length relation plus transient goals that retain the first
 * line and place the second line through the central atomic solve.
 */
export function applyEqualLineConstraint(
  document: ShapeDocument,
  payload: ApplyEqualLineConstraintPayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const first = getEntity(document.sketch, payload.firstLineId);
  const second = getEntity(document.sketch, payload.secondLineId);
  if (!first || !second || first.kind !== "line" || second.kind !== "line") {
    return rejectedCommandOutcome("Line target missing");
  }
  if (first.id === second.id) return rejectedCommandOutcome("Equal needs a different line");
  const resolvedFirst = resolveEntity(document.sketch, first);
  const resolvedSecond = resolveEntity(document.sketch, second);
  if (resolvedFirst.kind !== "line" || resolvedSecond.kind !== "line") {
    return rejectedCommandOutcome("Line target missing");
  }

  const targets: [EntityConstraintTarget, EntityConstraintTarget] = [
    { kind: "entity", entityId: first.id },
    { kind: "entity", entityId: second.id },
  ];
  const key = constraintKey("equal", targets);
  const duplicate = document.sketch.constraints.some(
    (constraint) =>
      !("value" in constraint) &&
      constraint.type === "equal" &&
      constraintKey("equal", constraint.targets) === key,
  );
  if (duplicate) return rejectedCommandOutcome("Equal length already applied");

  const targetLength = distance(resolvedFirst.start, resolvedFirst.end);
  const angle = lineAngle(resolvedSecond);
  const targetEnd = pointAtAngle(resolvedSecond.start, targetLength, angle);
  const constraint: SketchConstraint = {
    id: sequencer.nextConstraintId(),
    type: "equal",
    targets,
  };
  const constraintPatch: DomainPatch = { kind: "constraintAdd", constraint };
  const goals = planSolverGoals(document.sketch, `equal-line:${constraint.id}`, [
    ...currentEntityTargets(document.sketch, first.id),
    ...currentPointTargets(document.sketch, second.startPointId),
    ...pointTargets(second.endPointId, targetEnd),
  ]);
  if (!goals.ok)
    return {
      diagnostics: goals.diagnostics,
      message: goals.diagnostics[0]?.message ?? "Equal length rejected",
      ok: false,
      patches: [],
    };
  const nextSketch = {
    ...document.sketch,
    constraints: [...document.sketch.constraints, constraint],
  };

  return {
    patches: [constraintPatch],
    nextDocument: { ...document, sketch: nextSketch },
    diagnostics: [],
    ok: true,
    message: "Equal length applied",
    solverGoals: goals.goals,
  };
}
