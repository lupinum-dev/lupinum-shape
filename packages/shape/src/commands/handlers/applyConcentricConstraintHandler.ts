import { constraintKey } from "../../constraints/geometricConstraints";
import type { EntityConstraintTarget, SketchConstraint } from "../../model/constraint";
import type {
  ResolvedArcEntity,
  ResolvedCircleEntity,
  ResolvedEllipseEntity,
  ResolvedSketchEntity,
} from "../../model/entity";
import { getEntity } from "../../model/sketch";
import { resolveEntity } from "../../model/resolveEntity";
import type { ShapeDocument } from "../../model/shapeDocument";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import { currentPointTargets, planSolverGoals, pointTargets } from "../solverGoalPlanning";

type CenteredEntity = ResolvedCircleEntity | ResolvedEllipseEntity | ResolvedArcEntity;

export type ApplyConcentricConstraintPayload = CommandPayload<"applyConcentricConstraint">;

/**
 * Builds one concentric relation plus transient goals that retain the anchor
 * and move every follower center in the central atomic solve.
 */
export function applyConcentricConstraint(
  document: ShapeDocument,
  payload: ApplyConcentricConstraintPayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const uniqueEntityIds = [...new Set(payload.entityIds)];
  const entities = uniqueEntityIds.map((entityId) => {
    const entity = getEntity(document.sketch, entityId);
    return entity ? resolveEntity(document.sketch, entity) : undefined;
  });
  const centered = entities.filter(isCenteredEntity);

  if (centered.length !== uniqueEntityIds.length || centered.length < 2) {
    return rejectedCommandOutcome("Concentric needs two circles, ellipses, or arcs");
  }

  const [anchor, ...followers] = centered;

  const targets: EntityConstraintTarget[] = uniqueEntityIds.map((entityId) => ({
    kind: "entity",
    entityId,
  }));
  const key = constraintKey("concentric", targets);
  const duplicate = document.sketch.constraints.some(
    (constraint) =>
      !("value" in constraint) &&
      constraint.type === "concentric" &&
      constraintKey("concentric", constraint.targets) === key,
  );
  if (duplicate) return rejectedCommandOutcome("Concentric constraint already applied");

  const constraint: SketchConstraint = {
    id: sequencer.nextConstraintId(),
    type: "concentric",
    targets,
  };
  const goals = planSolverGoals(document.sketch, `concentric:${constraint.id}`, [
    ...currentPointTargets(document.sketch, anchor.centerPointId),
    ...followers.flatMap((follower) => pointTargets(follower.centerPointId, anchor.center)),
  ]);
  if (!goals.ok)
    return {
      diagnostics: goals.diagnostics,
      message: goals.diagnostics[0]?.message ?? "Concentric constraint rejected",
      ok: false,
      patches: [],
    };
  const workingSketch = {
    ...document.sketch,
    constraints: [...document.sketch.constraints, constraint],
  };

  return {
    patches: [{ kind: "constraintAdd", constraint }],
    nextDocument: { ...document, sketch: workingSketch },
    diagnostics: [],
    ok: true,
    message: "Concentric constraint applied",
    solverGoals: goals.goals,
  };
}

function isCenteredEntity(entity: ResolvedSketchEntity | undefined): entity is CenteredEntity {
  return entity?.kind === "circle" || entity?.kind === "ellipse" || entity?.kind === "arc";
}
