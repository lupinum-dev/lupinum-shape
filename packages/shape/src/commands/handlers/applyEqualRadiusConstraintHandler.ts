import { constraintKey } from "../../constraints/geometricConstraints";
import type { ArcEntity, CircleEntity, SketchEntity } from "../../model/entity";
import type { EntityConstraintTarget, SketchConstraint } from "../../model/constraint";
import { getEntity } from "../../model/sketch";
import { resolveEntity } from "../../model/resolveEntity";
import { angleBetween, pointAtAngle } from "../../geometry/transforms";
import type { ShapeDocument } from "../../model/shapeDocument";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import {
  currentEntityTargets,
  planSolverGoals,
  pointTargets,
  type SolverParameterTarget,
} from "../solverGoalPlanning";

export type ApplyEqualRadiusConstraintPayload = CommandPayload<"applyEqualRadiusConstraint">;

/**
 * Patch-emitting handler for `applyEqualRadiusConstraint`. No local geometry mutation
 * — the second entity's radius is set equal to the first entity's radius and
 * an "equal" constraint binds the two. Both adjustments are committed in a
 * single transaction so undo restores radius + constraint atomically.
 *
 * Validates: both entities resolve, both are radius-comparable (circle or
 * arc), different geometry, no equivalent constraint already exists.
 */
export function applyEqualRadiusConstraint(
  document: ShapeDocument,
  payload: ApplyEqualRadiusConstraintPayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const first = getEntity(document.sketch, payload.firstEntityId);
  const second = getEntity(document.sketch, payload.secondEntityId);

  if (!isRadiusComparable(first) || !isRadiusComparable(second)) {
    return rejectedCommandOutcome("Radius target missing");
  }
  if (first.id === second.id) {
    return rejectedCommandOutcome("Equal radius needs different geometry");
  }

  const targets: [EntityConstraintTarget, EntityConstraintTarget] = [
    { kind: "entity", entityId: first.id },
    { kind: "entity", entityId: second.id },
  ];

  const duplicate = document.sketch.constraints.find(
    (constraint) =>
      !("value" in constraint) &&
      constraint.type === "equal" &&
      constraintKey("equal", constraint.targets) === constraintKey("equal", targets),
  );
  if (duplicate) {
    return rejectedCommandOutcome("Equal radius already applied");
  }

  const firstResolved = resolveEntity(document.sketch, first);
  const secondResolved = resolveEntity(document.sketch, second);
  if (
    (firstResolved.kind !== "circle" && firstResolved.kind !== "arc") ||
    (secondResolved.kind !== "circle" && secondResolved.kind !== "arc")
  ) {
    return rejectedCommandOutcome("Radius target missing");
  }
  const constraint: SketchConstraint = {
    id: sequencer.nextConstraintId(),
    type: "equal",
    targets,
  };
  const followerTargets: SolverParameterTarget[] = [];
  if (second.kind === "circle")
    followerTargets.push({
      parameterId: `entity:${second.id}:radius`,
      target: firstResolved.radius,
    });
  else {
    if (secondResolved.kind !== "arc") return rejectedCommandOutcome("Radius target missing");
    followerTargets.push(
      ...pointTargets(
        second.startPointId,
        pointAtAngle(
          secondResolved.center,
          firstResolved.radius,
          angleBetween(secondResolved.center, secondResolved.start),
        ),
      ),
      ...pointTargets(
        second.endPointId,
        pointAtAngle(
          secondResolved.center,
          firstResolved.radius,
          angleBetween(secondResolved.center, secondResolved.end),
        ),
      ),
    );
  }
  const goals = planSolverGoals(document.sketch, `equal-radius:${constraint.id}`, [
    ...currentEntityTargets(document.sketch, first.id),
    ...followerTargets,
  ]);
  if (!goals.ok)
    return {
      diagnostics: goals.diagnostics,
      message: goals.diagnostics[0]?.message ?? "Equal radius rejected",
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
    message: "Equal radius applied",
    solverGoals: goals.goals,
  };
}

function isRadiusComparable(entity: SketchEntity | undefined): entity is CircleEntity | ArcEntity {
  return entity?.kind === "circle" || entity?.kind === "arc";
}
