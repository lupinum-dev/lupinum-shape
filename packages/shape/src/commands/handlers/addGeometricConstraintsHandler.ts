import { applySymmetricConstraint } from "./applySymmetricConstraintHandler";
import type { SolverEditGoal } from "../../constraints/solver/numericalKernel";
import {
  constraintKey,
  rotationalConstraintsEquivalent,
} from "../../constraints/geometricConstraints";
import {
  constraintTargets,
  type ConstraintTarget,
  type SketchConstraint,
} from "../../model/constraint";
import type { ShapeDocument } from "../../model/shapeDocument";
import { getPoint } from "../../model/sketch";
import { planSolverGoals, pointTargets } from "../solverGoalPlanning";
import type { ConstraintId } from "../../model/ids";
import { validateSketchStructure } from "../../constraints/validate";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import { applyPatchSet } from "../../transactions/patchApplier";
import type { DomainPatch } from "../../transactions/domainPatch";

export type AddGeometricConstraintInput =
  CommandPayload<"addGeometricConstraints">["additions"][number];

export type AddGeometricConstraintsPayload = CommandPayload<"addGeometricConstraints">;

/**
 * Emits one structural patch per new relation. Existing ordinary duplicate
 * skipping is retained; symmetric and rotational entries reject duplicates atomically.
 *
 * This handler only validates structure. The central command boundary solves
 * the complete candidate atomically after every structural patch is present.
 */
export function applyAddGeometricConstraints(
  document: ShapeDocument,
  payload: AddGeometricConstraintsPayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  if (payload.additions.length === 0) {
    return rejectedCommandOutcome("No constraints to add");
  }

  const patches: DomainPatch[] = [];
  const addedIds: ConstraintId[] = [];
  const solverGoals = new Map<string, SolverEditGoal>();

  // Walk over a snapshot of the constraints, mutating an in-memory list so
  // duplicate-detection sees previously-emitted patches inside the same batch.
  let constraints: readonly SketchConstraint[] = document.sketch.constraints;

  for (const [index, addition] of payload.additions.entries()) {
    if (addition.type === "rotational") {
      const [first, second, center] = addition.targets;
      if (
        addition.targets.length !== 3 ||
        first?.kind !== "point" ||
        second?.kind !== "point" ||
        center?.kind !== "point"
      )
        return rejectedCommandOutcome(
          batchEntryMessage(index, addition, "rotational constraint targets are invalid"),
        );
      const constraint: SketchConstraint = {
        id: sequencer.nextConstraintId(),
        type: "rotational",
        points: [first.pointId, second.pointId],
        center: center.pointId,
        angle: addition.angle,
      };
      if (
        constraints.some(
          (existing) =>
            existing.type === "rotational" && rotationalConstraintsEquivalent(existing, constraint),
        )
      )
        return rejectedCommandOutcome(
          batchEntryMessage(index, addition, "Rotational constraint already applied"),
        );
      const diagnostics = validateSketchStructure({
        ...document.sketch,
        constraints: [...constraints, constraint],
      });
      const error = diagnostics.find((diagnostic) => diagnostic.severity === "error");
      if (error)
        return {
          ok: false,
          patches: [],
          diagnostics,
          message: batchEntryMessage(index, addition, error.message),
        };
      const source = getPoint(document.sketch, first.pointId);
      const pivot = getPoint(document.sketch, center.pointId);
      if (!source || !pivot)
        return rejectedCommandOutcome(
          batchEntryMessage(index, addition, "Rotational points must exist"),
        );
      // Reuse earlier goals so a chain rotates from its planned source and centre.
      const a = {
        x: solverGoals.get(`point:${source.id}:x`)?.target ?? source.x,
        y: solverGoals.get(`point:${source.id}:y`)?.target ?? source.y,
      };
      const c = {
        x: solverGoals.get(`point:${pivot.id}:x`)?.target ?? pivot.x,
        y: solverGoals.get(`point:${pivot.id}:y`)?.target ?? pivot.y,
      };
      const cosine = Math.cos(addition.angle);
      const sine = Math.sin(addition.angle);
      const goals = planSolverGoals(document.sketch, `rotational:${constraint.id}`, [
        ...pointTargets(source.id, a),
        ...pointTargets(pivot.id, c),
        ...pointTargets(second.pointId, {
          x: c.x + cosine * (a.x - c.x) - sine * (a.y - c.y),
          y: c.y + sine * (a.x - c.x) + cosine * (a.y - c.y),
        }),
      ]);
      if (!goals.ok)
        return {
          ok: false,
          patches: [],
          diagnostics: goals.diagnostics,
          message: batchEntryMessage(
            index,
            addition,
            goals.diagnostics[0]?.message ?? "Rotational constraint rejected",
          ),
        };
      for (const goal of goals.goals) {
        const previous = solverGoals.get(goal.parameterId);
        if (previous && previous.target !== goal.target)
          return rejectedCommandOutcome(
            batchEntryMessage(index, addition, `Conflicting targets for ${goal.parameterId}`),
          );
        solverGoals.set(goal.parameterId, goal);
      }
      patches.push({ kind: "constraintAdd", constraint });
      addedIds.push(constraint.id);
      constraints = [...constraints, constraint];
      continue;
    }
    if (addition.type === "symmetric") {
      const [first, second, axis] = addition.targets;
      if (
        addition.targets.length !== 3 ||
        first?.kind !== "point" ||
        second?.kind !== "point" ||
        axis?.kind !== "entity"
      )
        return rejectedCommandOutcome(
          batchEntryMessage(index, addition, "symmetric constraint targets are invalid"),
        );
      // Reuse single-pair validation and goal semantics, without executing a solve.
      const outcome = applySymmetricConstraint(
        { ...document, sketch: { ...document.sketch, constraints } },
        { first, second, axis },
        sequencer,
      );
      if (!outcome.ok)
        return { ...outcome, message: batchEntryMessage(index, addition, outcome.message) };
      for (const goal of outcome.solverGoals ?? []) {
        const previous = solverGoals.get(goal.parameterId);
        if (previous && previous.target !== goal.target)
          return rejectedCommandOutcome(
            batchEntryMessage(index, addition, `Conflicting targets for ${goal.parameterId}`),
          );
        solverGoals.set(goal.parameterId, goal);
      }
      patches.push(...outcome.patches);
      constraints = outcome.nextDocument.sketch.constraints;
      for (const patch of outcome.patches) {
        if (patch.kind === "constraintAdd") addedIds.push(patch.constraint.id);
      }
      continue;
    }
    const key = constraintKey(addition.type, [...addition.targets]);
    const existing = constraints.find(
      (constraint) =>
        !("value" in constraint) &&
        constraint.type === addition.type &&
        constraintKey(addition.type, constraintTargets(constraint)) === key,
    );
    if (existing) continue;

    const constraint = materializeGeometricConstraint(
      sequencer.nextConstraintId(),
      addition.type,
      addition.targets,
    );
    if (!constraint) {
      return rejectedCommandOutcome(`${addition.type} constraint targets are invalid`);
    }
    patches.push({ kind: "constraintAdd", constraint });
    addedIds.push(constraint.id);
    constraints = [...constraints, constraint];
  }

  if (patches.length === 0) {
    return rejectedCommandOutcome("Constraint already applied");
  }

  const nextSketch = applyPatchSet(document.sketch, patches);
  const diagnostics = validateSketchStructure(nextSketch);
  const firstError = diagnostics.find((diagnostic) => diagnostic.severity === "error");
  if (firstError) {
    return {
      patches: [],
      diagnostics,
      ok: false,
      message: firstError.message,
    };
  }

  return {
    patches,
    nextDocument: { ...document, sketch: nextSketch },
    diagnostics: [],
    ...(solverGoals.size > 0 ? { solverGoals: [...solverGoals.values()] } : {}),
    ok: true,
    message:
      payload.message ?? (addedIds.length === 1 ? "Constraint applied" : "Constraints applied"),
  };
}

function materializeGeometricConstraint(
  id: ConstraintId,
  type: Exclude<AddGeometricConstraintInput["type"], "symmetric" | "rotational">,
  targets: readonly ConstraintTarget[],
): SketchConstraint | null {
  const entityTargets = targets.filter((target) => target.kind === "entity");
  const pointTargets = targets.filter((target) => target.kind === "point");
  const nodeTargets = targets.filter((target) => target.kind === "node");

  if (type === "horizontal" || type === "vertical" || type === "fixed") {
    if (entityTargets.length !== 1 || targets.length !== 1) return null;
    const exactTargets = oneEntityTarget(entityTargets);
    if (!exactTargets) return null;
    if (type === "horizontal") return { id, targets: exactTargets, type };
    if (type === "vertical") return { id, targets: exactTargets, type };
    return { id, targets: exactTargets, type };
  }
  if (type === "parallel" || type === "perpendicular" || type === "equal") {
    if (entityTargets.length !== 2 || targets.length !== 2) return null;
    const exactTargets = twoEntityTargets(entityTargets);
    if (!exactTargets) return null;
    if (type === "parallel") return { id, targets: exactTargets, type };
    if (type === "perpendicular") return { id, targets: exactTargets, type };
    return { id, targets: exactTargets, type };
  }
  if (type === "coincident" || type === "alignHorizontal" || type === "alignVertical") {
    if (pointTargets.length !== 2 || targets.length !== 2) return null;
    const exactTargets = twoPointTargets(pointTargets);
    return exactTargets ? { id, targets: exactTargets, type } : null;
  }
  if (type === "concentric") {
    if (entityTargets.length < 2 || targets.length !== entityTargets.length) return null;
    return { id, targets: entityTargets, type };
  }
  if (nodeTargets.length !== 2 || targets.length !== 2) return null;
  const exactTargets = twoNodeTargets(nodeTargets);
  if (!exactTargets) return null;
  return type === "smooth"
    ? { id, targets: exactTargets, type }
    : { id, targets: exactTargets, type };
}

function oneEntityTarget(
  targets: readonly Extract<ConstraintTarget, { kind: "entity" }>[],
): [Extract<ConstraintTarget, { kind: "entity" }>] | null {
  const [first] = targets;
  return first ? [first] : null;
}

function twoEntityTargets(
  targets: readonly Extract<ConstraintTarget, { kind: "entity" }>[],
):
  | [Extract<ConstraintTarget, { kind: "entity" }>, Extract<ConstraintTarget, { kind: "entity" }>]
  | null {
  const [first, second] = targets;
  return first && second ? [first, second] : null;
}

function twoPointTargets(
  targets: readonly Extract<ConstraintTarget, { kind: "point" }>[],
):
  | [Extract<ConstraintTarget, { kind: "point" }>, Extract<ConstraintTarget, { kind: "point" }>]
  | null {
  const [first, second] = targets;
  return first && second ? [first, second] : null;
}

function twoNodeTargets(
  targets: readonly Extract<ConstraintTarget, { kind: "node" }>[],
):
  | [Extract<ConstraintTarget, { kind: "node" }>, Extract<ConstraintTarget, { kind: "node" }>]
  | null {
  const [first, second] = targets;
  return first && second ? [first, second] : null;
}

export function batchEntryMessage(
  index: number,
  addition: AddGeometricConstraintInput,
  message: string,
): string {
  return `Entry ${index} (${addition.type}, targets: ${JSON.stringify(addition.targets)}): ${message}`;
}
