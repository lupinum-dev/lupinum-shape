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

export type ApplyLineRelationConstraintPayload = CommandPayload<"applyLineRelationConstraint">;

/**
 * Patch-emitting handler for `applyLineRelationConstraint`. Rotates the
 * second line toward the requested relation with transient solver goals and
 * emits the durable relation in the same atomic candidate.
 */
export function applyLineRelationConstraint(
  document: ShapeDocument,
  payload: ApplyLineRelationConstraintPayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const first = getEntity(document.sketch, payload.firstLineId);
  const second = getEntity(document.sketch, payload.secondLineId);
  if (!first || !second || first.kind !== "line" || second.kind !== "line") {
    return rejectedCommandOutcome("Line target missing");
  }
  if (first.id === second.id) {
    return rejectedCommandOutcome(
      payload.relation === "parallel"
        ? "Parallel needs a different line"
        : "Perpendicular needs a different line",
    );
  }
  const resolvedFirst = resolveEntity(document.sketch, first);
  const resolvedSecond = resolveEntity(document.sketch, second);
  if (resolvedFirst.kind !== "line" || resolvedSecond.kind !== "line") {
    return rejectedCommandOutcome("Line target missing");
  }

  const targets: [EntityConstraintTarget, EntityConstraintTarget] = [
    { kind: "entity", entityId: first.id },
    { kind: "entity", entityId: second.id },
  ];
  const key = constraintKey(payload.relation, targets);
  const duplicate = document.sketch.constraints.some(
    (constraint) =>
      !("value" in constraint) &&
      constraint.type === payload.relation &&
      constraintKey(payload.relation, constraint.targets) === key,
  );
  if (duplicate) {
    return rejectedCommandOutcome(
      payload.relation === "parallel"
        ? "Parallel constraint already applied"
        : "Perpendicular constraint already applied",
    );
  }

  // Parallel and perpendicular hold either way round: turn toward the nearer
  // of the two directions, so a line drawn the other way is not swung around.
  const relationAngle =
    lineAngle(resolvedFirst) + (payload.relation === "perpendicular" ? Math.PI / 2 : 0);
  const turn = lineAngle(resolvedSecond) - relationAngle;
  const targetAngle =
    Math.cos(Math.atan2(Math.sin(turn), Math.cos(turn))) < 0
      ? relationAngle + Math.PI
      : relationAngle;
  const length = distance(resolvedSecond.start, resolvedSecond.end);
  const targetEnd = pointAtAngle(resolvedSecond.start, length, targetAngle);
  const constraint = lineRelationConstraint(
    sequencer.nextConstraintId(),
    payload.relation,
    targets,
  );
  const constraintPatch: DomainPatch = { kind: "constraintAdd", constraint };
  const goals = planSolverGoals(document.sketch, `relation:${constraint.id}`, [
    ...currentEntityTargets(document.sketch, first.id),
    ...currentPointTargets(document.sketch, second.startPointId),
    ...pointTargets(second.endPointId, targetEnd),
  ]);
  if (!goals.ok)
    return {
      diagnostics: goals.diagnostics,
      message: goals.diagnostics[0]?.message ?? "Line relation rejected",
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
    message:
      payload.relation === "parallel"
        ? "Parallel constraint applied"
        : "Perpendicular constraint applied",
    solverGoals: goals.goals,
  };
}

function lineRelationConstraint(
  id: SketchConstraint["id"],
  relation: "parallel" | "perpendicular",
  targets: [EntityConstraintTarget, EntityConstraintTarget],
): SketchConstraint {
  return relation === "parallel"
    ? { id, targets, type: "parallel" }
    : { id, targets, type: "perpendicular" };
}
