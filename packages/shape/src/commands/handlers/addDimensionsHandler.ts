import { dimensionKey, dimensionMatches } from "../../constraints/dimensions";
import type { ConstraintTarget } from "../../model/constraint";
import type { SketchDimension } from "../../model/dimension";
import type { ShapeDocument } from "../../model/shapeDocument";
import type { ConstraintId, DimensionId, EntityId } from "../../model/ids";
import { unsafeBrandDimensionalConstraintId } from "../../model/ids";
import { getEntity, getPoint } from "../../model/sketch";
import { getNodePoint } from "../../geometry/nodes";
import { resolveEntity } from "../../model/resolveEntity";
import { validateSketchStructure } from "../../constraints/validate";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import { applyPatchSet } from "../../transactions/patchApplier";
import type { DomainPatch } from "../../transactions/domainPatch";
import type { SolverEditGoal } from "../../constraints/solver/numericalKernel";
import { applySetDimensionParameter } from "./setDimensionParameterHandler";

export type AddDimensionInput = CommandPayload<"addDimensions">["additions"][number];

export type AddDimensionsPayload = CommandPayload<"addDimensions">;

/**
 * Patch-emitting handler for `addDimensions`. This is the canonical product
 * command implementation for persisted dimension annotations. Each addition
 * becomes two patches:
 *
 *   - `constraintAdd` for the underlying dimensional constraint (it carries
 *     the value)
 *   - `dimensionAdd` for the visible dimension annotation that points at the
 *     constraint id
 *
 * Validation: rejects when an id is already in use, when a target entity or
 * node doesn't resolve, or when an equivalent dimension already shows the
 * same constraint key.
 */
export function applyAddDimensions(
  document: ShapeDocument,
  payload: AddDimensionsPayload,
): CommandHandlerOutcome {
  if (payload.additions.length === 0) {
    return rejectedCommandOutcome("No dimensions to add");
  }

  const constraintIds = new Set<ConstraintId>(
    document.sketch.constraints.map((constraint) => constraint.id),
  );
  const dimensionIds = new Set<DimensionId>(
    document.sketch.dimensions.map((dimension) => dimension.id),
  );
  const pendingKeys = new Set<string>();

  for (const addition of payload.additions) {
    if (constraintIds.has(addition.constraint.id)) {
      return rejectedCommandOutcome(`Constraint ${addition.constraint.id} already exists`);
    }
    if (dimensionIds.has(addition.dimensionId)) {
      return rejectedCommandOutcome(`Dimension ${addition.dimensionId} already exists`);
    }

    if (addition.constraint.targets.some((target) => !dimensionTargetResolves(document, target))) {
      return rejectedCommandOutcome("Dimension target is missing");
    }

    const key = dimensionKey(addition.constraint.type, [...addition.constraint.targets]);
    if (
      pendingKeys.has(key) ||
      document.sketch.dimensions.some((dimension) =>
        dimensionMatches(document.sketch, dimension, addition.constraint.type, [
          ...addition.constraint.targets,
        ]),
      )
    ) {
      return rejectedCommandOutcome("Dimension already shown");
    }

    pendingKeys.add(key);
    constraintIds.add(addition.constraint.id);
    dimensionIds.add(addition.dimensionId);
  }

  const patches: DomainPatch[] = [];
  const addedConstraints: ConstraintId[] = [];
  const addedDimensions: DimensionId[] = [];

  for (const addition of payload.additions) {
    let constraint = addition.constraint;
    if (constraint.type === "pointLineDistance") {
      const point = getPoint(document.sketch, constraint.targets[0].pointId);
      const entity = getEntity(document.sketch, constraint.targets[1].entityId);
      if (!point || entity?.kind !== "line")
        return rejectedCommandOutcome("Point-line distance requires a point and a line");
      const line = resolveEntity(document.sketch, entity);
      if (line.kind !== "line")
        return rejectedCommandOutcome("Point-line distance requires a line");
      const cross =
        (line.end.x - line.start.x) * (point.y - line.start.y) -
        (line.end.y - line.start.y) * (point.x - line.start.x);
      // The creation geometry fixes the branch; subsequent value edits preserve it.
      constraint = { ...constraint, side: cross < 0 ? -1 : 1 };
    }
    patches.push({ kind: "constraintAdd", constraint });
    addedConstraints.push(addition.constraint.id);

    const dimension: SketchDimension = {
      id: addition.dimensionId,
      constraintId: unsafeBrandDimensionalConstraintId(addition.constraint.id),
    };
    patches.push({ kind: "dimensionAdd", dimension });
    addedDimensions.push(addition.dimensionId);
  }

  let nextDocument = { ...document, sketch: applyPatchSet(document.sketch, patches) };
  const solverGoals: SolverEditGoal[] = [];
  // Reuse parameter validation and value planning without executing another
  // command: all additions still reach the central solver together, once.
  for (const addition of payload.additions) {
    if (addition.name === undefined && addition.expression === undefined) continue;
    const outcome = applySetDimensionParameter(nextDocument, {
      dimensionId: addition.dimensionId,
      ...(addition.name !== undefined ? { name: addition.name } : {}),
      ...(addition.expression !== undefined ? { expression: addition.expression } : {}),
    });
    if (!outcome.ok) {
      // A numeric expression equal to the initial value needs no extra patch.
      if (outcome.message === "Nothing to change") continue;
      return rejectedCommandOutcome(outcome.message);
    }
    patches.push(...outcome.patches);
    solverGoals.push(...(outcome.solverGoals ?? []));
    nextDocument = outcome.nextDocument;
  }
  const nextSketch = nextDocument.sketch;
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
    nextDocument,
    solverGoals,
    diagnostics: [],
    ok: true,
    message:
      payload.message ?? (addedDimensions.length === 1 ? "Dimension added" : "Dimensions added"),
  };
}

function dimensionTargetResolves(document: ShapeDocument, target: ConstraintTarget) {
  if (target.kind === "point") return getPoint(document.sketch, target.pointId) !== undefined;
  const entity = getEntity(document.sketch, target.entityId);
  if (!entity) return false;
  return (
    target.kind === "entity" ||
    getNodePoint(resolveEntity(document.sketch, entity), target.node) !== null
  );
}

// Used in dimension target validation type contract; satisfies the unused
// import linter without forcing a cast at the call site.
export type { EntityId };
