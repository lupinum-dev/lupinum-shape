import { constraintKey } from "../../constraints/geometricConstraints";
import type { EntityConstraintTarget, SketchConstraint } from "../../model/constraint";
import type { LineEntity } from "../../model/entity";
import { getEntity } from "../../model/sketch";
import { resolveEntity } from "../../model/resolveEntity";
import type { ShapeDocument } from "../../model/shapeDocument";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import { applyPatchSet } from "../../transactions/patchApplier";
import type { DomainPatch } from "../../transactions/domainPatch";
import { planSolverGoals, pointTargets } from "../solverGoalPlanning";

export type LineAxisConstraintInput =
  CommandPayload<"applyLineAxisConstraints">["constraints"][number];

export type ApplyLineAxisConstraintsPayload = CommandPayload<"applyLineAxisConstraints">;

export type ApplyLineAxisConstraintPayload = CommandPayload<"applyLineAxisConstraint">;

/** Builds one atomic structural candidate and matching solver goals for an H/V batch. */
export function applyLineAxisConstraints(
  document: ShapeDocument,
  payload: ApplyLineAxisConstraintsPayload,
  sequencer: IdSequencer,
  message = lineAxisConstraintsMessage(payload.constraints),
): CommandHandlerOutcome {
  let workingSketch = document.sketch;
  const constraintPatches: DomainPatch[] = [];
  const requestedTargets: ReturnType<typeof pointTargets>[number][] = [];
  let validLineCount = 0;

  for (const { axis, entityId } of payload.constraints) {
    const line = getEntity(workingSketch, entityId);
    if (!line || line.kind !== "line") continue;
    const resolvedLine = resolveEntity(workingSketch, line);
    if (resolvedLine.kind !== "line") continue;
    validLineCount += 1;

    const targets: [EntityConstraintTarget] = [{ kind: "entity", entityId }];
    const key = constraintKey(axis, targets);
    const alreadyApplied = workingSketch.constraints.some(
      (constraint) =>
        !("value" in constraint) &&
        constraint.type === axis &&
        constraintKey(axis, constraint.targets) === key,
    );
    if (alreadyApplied) continue;

    const targetPoint =
      axis === "horizontal"
        ? { x: resolvedLine.end.x, y: resolvedLine.start.y }
        : { x: resolvedLine.start.x, y: resolvedLine.end.y };
    requestedTargets.push(
      ...pointTargets(line.startPointId, resolvedLine.start),
      ...pointTargets(line.endPointId, targetPoint),
    );

    const constraint = axisConstraint(sequencer.nextConstraintId(), axis, targets);
    constraintPatches.push({ kind: "constraintAdd", constraint });
    workingSketch = applyPatchSet(workingSketch, [{ kind: "constraintAdd", constraint }]);
  }

  if (constraintPatches.length === 0) {
    return rejectedCommandOutcome(
      validLineCount === 0 ? "Select a line" : "Axis constraint already applied",
    );
  }

  const goals = planSolverGoals(document.sketch, "axis", requestedTargets);
  if (!goals.ok)
    return {
      diagnostics: goals.diagnostics,
      message: goals.diagnostics[0]?.message ?? "Axis constraint rejected",
      ok: false,
      patches: [],
    };
  const patches = constraintPatches;
  const nextDocument: ShapeDocument = { ...document, sketch: workingSketch };

  return {
    patches,
    nextDocument,
    diagnostics: [],
    ok: true,
    message,
    solverGoals: goals.goals,
  };
}

function axisConstraint(
  id: SketchConstraint["id"],
  axis: "horizontal" | "vertical",
  targets: [EntityConstraintTarget],
): SketchConstraint {
  return axis === "horizontal"
    ? { id, targets, type: "horizontal" }
    : { id, targets, type: "vertical" };
}

/** Convenience wrapper for the single-axis `applyLineAxisConstraint` command. */
export function applyLineAxisConstraint(
  document: ShapeDocument,
  payload: ApplyLineAxisConstraintPayload,
  sequencer: IdSequencer,
) {
  return applyLineAxisConstraints(
    document,
    {
      constraints: payload.entityIds.map((entityId) => ({
        axis: payload.axis,
        entityId,
      })),
    },
    sequencer,
    lineAxisConstraintMessage(payload.axis, payload.entityIds.length),
  );
}

function lineAxisConstraintMessage(axis: "horizontal" | "vertical", count: number) {
  const axisLabel = axis === "horizontal" ? "Horizontal" : "Vertical";
  return count === 1 ? `${axisLabel} constraint applied` : `${axisLabel} constraints applied`;
}

function lineAxisConstraintsMessage(constraints: readonly LineAxisConstraintInput[]) {
  const axes = new Set(constraints.map((constraint) => constraint.axis));
  if (axes.size === 1) {
    const [axis] = axes;
    return axis ? lineAxisConstraintMessage(axis, constraints.length) : "Axis constraints applied";
  }
  return "H/V constraints applied";
}

/**
 * Used by `LineEntity` lookups in higher-level callers.
 */
export type { LineEntity };
