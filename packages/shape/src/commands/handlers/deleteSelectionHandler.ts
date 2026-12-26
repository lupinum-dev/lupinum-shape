import { regionSeedEntityIds } from "../../model/region";
import type { ShapeDocument } from "../../model/shapeDocument";
import { dimensionEntityIds, targetReferencesEntity } from "../../model/sketch";
import type { ConstraintId, DimensionId, EntityId } from "../../model/ids";
import { entityPointIds } from "../../model/entity";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import { applyPatchSet } from "../../transactions/patchApplier";
import type { DomainPatch } from "../../transactions/domainPatch";
import { rebuildClosedContours } from "../../geometry/connectivity";
import { resolveEntities } from "../../model/resolveEntity";
import { constraintTargets } from "../../model/constraint";

export type DeleteSelectionPayload = CommandPayload<"deleteSelection">;

/**
 * Patch-emitting deleteSelection handler. This is the canonical product
 * command implementation for persisted deletion:
 *
 *   - entities go through `entityRemove`
 *   - constraints go through `constraintRemove`
 *   - dimensions go through `dimensionRemove`
 *   - point records are removed only when no surviving entity references them
 *   - cascading rules: deleting a dimension also removes its underlying
 *     dimensional constraint; deleting an entity removes any constraints or
 *     dimensions that reference it.
 *
 * Point and handle selections are not deletable — they are geometry controls.
 */
export function applyDeleteSelection(
  document: ShapeDocument,
  payload: DeleteSelectionPayload,
): CommandHandlerOutcome {
  const entityIds = new Set<EntityId>();
  const dimensionIds = new Set<DimensionId>();
  const constraintIds = new Set<ConstraintId>();
  let controlCount = 0;

  for (const item of payload.selection) {
    if (item.kind === "entity") entityIds.add(item.entityId);
    else if (item.kind === "dimension") dimensionIds.add(item.dimensionId);
    else if (item.kind === "constraint") constraintIds.add(item.constraintId);
    else controlCount += 1;
  }

  if (entityIds.size === 0 && dimensionIds.size === 0 && constraintIds.size === 0) {
    return rejectedCommandOutcome(
      controlCount > 0 ? "Points and handles are not deletable geometry" : "Nothing selected",
    );
  }
  const contours = rebuildClosedContours(resolveEntities(document.sketch)).contours;
  for (const region of document.sketch.regions) {
    for (const seed of regionSeedEntityIds(region)) {
      const contour = contours.find((candidate) => candidate.entityIds.includes(seed));
      const member = contour?.entityIds.find((id) => entityIds.has(id));
      if (member)
        return rejectedCommandOutcome(
          `${member} is an edge of the filled area ${region.id}; delete that area first`,
        );
    }
  }
  for (const entityId of entityIds) {
    const entity = document.sketch.entities.find((candidate) => candidate.id === entityId);
    if (!entity || entity.kind !== "line") continue;
    const mirrorAxis = document.sketch.constraints.some(
      (constraint) => constraint.type === "mirror" && constraint.axis.entityId === entityId,
    );
    const unresolvedMirror = document.sketch.constraints.find(
      (constraint) =>
        constraint.type === "mirror" &&
        constraint.axis.entityId === entityId &&
        !constraintIds.has(constraint.id),
    );
    if (unresolvedMirror)
      return rejectedCommandOutcome(
        `Mirror axis ${entityId} drives Mirror ${unresolvedMirror.id}; delete every Mirror relation first`,
      );
    if (!entity.construction && !mirrorAxis) continue;
    const dimension = document.sketch.dimensions.find(
      (candidate) =>
        dimensionEntityIds(document.sketch, candidate).includes(entityId) &&
        !dimensionIds.has(candidate.id) &&
        !constraintIds.has(candidate.constraintId),
    );
    if (dimension)
      return rejectedCommandOutcome(
        `Sketch axis ${entityId} is measured by Dimension ${dimension.id}; delete the Dimension first`,
      );
  }

  // Cascade: dimension selections drag their dimensional constraint along.
  for (const dimension of document.sketch.dimensions) {
    if (dimensionIds.has(dimension.id)) {
      constraintIds.add(dimension.constraintId);
    }
  }

  const dimensionsToRemove = document.sketch.dimensions.filter(
    (dimension) =>
      dimensionIds.has(dimension.id) ||
      constraintIds.has(dimension.constraintId) ||
      dimensionEntityIds(document.sketch, dimension).some((entityId) => entityIds.has(entityId)),
  );

  const constraintsToRemove = document.sketch.constraints.filter(
    (constraint) =>
      constraintIds.has(constraint.id) ||
      constraintTargets(constraint).some((target) =>
        [...entityIds].some((entityId) =>
          targetReferencesEntity(document.sketch, target, entityId),
        ),
      ),
  );

  const entitiesToRemove = document.sketch.entities.filter((entity) => entityIds.has(entity.id));
  const retainedPointIds = new Set(
    document.sketch.entities.filter((entity) => !entityIds.has(entity.id)).flatMap(entityPointIds),
  );
  const removedPointIds = new Set(
    entitiesToRemove.flatMap(entityPointIds).filter((pointId) => !retainedPointIds.has(pointId)),
  );
  const pointsToRemove = document.sketch.points.filter((point) => removedPointIds.has(point.id));

  const patches: DomainPatch[] = [
    ...(document.sketch.strokes ?? [])
      .filter((stroke) => entityIds.has(stroke.seedEntityId))
      .map((stroke): DomainPatch => ({
        kind: "strokeRemove",
        strokeId: stroke.id,
        before: stroke,
      })),
    // Order matters: remove dimensions first (they reference constraints),
    // then constraints, then entities. Inversion handles the reverse order
    // automatically because `invertPatchSet` walks the list in apply-order.
    ...dimensionsToRemove.map((dimension) => ({
      kind: "dimensionRemove" as const,
      dimensionId: dimension.id,
      before: dimension,
    })),
    ...constraintsToRemove.map((constraint) => ({
      kind: "constraintRemove" as const,
      constraintId: constraint.id,
      before: constraint,
    })),
    ...entitiesToRemove.map((entity) => ({
      kind: "entityRemove" as const,
      entityId: entity.id,
      before: entity,
    })),
    ...pointsToRemove.map((point) => ({
      kind: "pointRemove" as const,
      pointId: point.id,
      before: point,
    })),
  ];

  if (patches.length === 0) {
    return rejectedCommandOutcome("Selection target missing");
  }

  const nextSketch = applyPatchSet(document.sketch, patches);
  return {
    patches,
    nextDocument: { ...document, sketch: nextSketch },
    diagnostics: [],
    ok: true,
    message: "Selection deleted",
  };
}
