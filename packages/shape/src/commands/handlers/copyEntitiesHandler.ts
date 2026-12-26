import type { ConstraintId, EntityId, PointId } from "../../model/ids";
import { unsafeBrandDimensionalConstraintId } from "../../model/ids";
import type { ShapeDocument } from "../../model/shapeDocument";
import { applyPatchSet } from "../../transactions/patchApplier";
import type { DomainPatch } from "../../transactions/domainPatch";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import {
  cloneEntityWithPointIds,
  clonedRegionIntents,
  remapConstraint,
  selectSubgraphForClone,
} from "./selectedSubgraphClone";

export type CopyEntitiesPayload = CommandPayload<"copyEntities">;

/** Copies one deterministic, self-contained selected geometry subgraph. */
export function applyCopyEntities(
  document: ShapeDocument,
  payload: CopyEntitiesPayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const selection = selectSubgraphForClone(document, payload.entityIds, "Copy");
  if (!selection.ok) return rejectedCommandOutcome(selection.message);
  const { subgraph } = selection;

  const offset = {
    x: payload.targetPoint.x - payload.basePoint.x,
    y: payload.targetPoint.y - payload.basePoint.y,
  };
  const patches: DomainPatch[] = [];
  const pointCopies = new Map<PointId, PointId>();
  for (const sourcePointId of subgraph.pointIds) {
    const sourcePoint = subgraph.points.get(sourcePointId);
    if (!sourcePoint) return rejectedCommandOutcome(`Copy point ${sourcePointId} does not exist`);
    const pointId = sequencer.nextPointId();
    pointCopies.set(sourcePointId, pointId);
    patches.push({
      kind: "pointAdd",
      point: { id: pointId, x: sourcePoint.x + offset.x, y: sourcePoint.y + offset.y },
    });
  }

  const entityCopies = new Map<EntityId, EntityId>();
  const newEntityIds: EntityId[] = [];
  for (const source of subgraph.sources) {
    const entityId = sequencer.nextEntityId();
    const copy = cloneEntityWithPointIds(source, pointCopies, entityId);
    if (!copy) return rejectedCommandOutcome(`Copy could not remap entity ${source.id}`);
    entityCopies.set(source.id, entityId);
    newEntityIds.push(entityId);
    patches.push({ entity: copy, kind: "entityAdd" });
  }

  const copiedConstraintIds = new Map<ConstraintId, ConstraintId>();
  for (const constraint of subgraph.containedConstraints) {
    if (constraint.type === "fixed") continue;
    const constraintId = sequencer.nextConstraintId();
    const copy = remapConstraint(constraint, constraintId, entityCopies, pointCopies);
    if (!copy) return rejectedCommandOutcome(`Copy could not remap constraint ${constraint.id}`);
    copiedConstraintIds.set(constraint.id, constraintId);
    patches.push({ constraint: copy, kind: "constraintAdd" });
  }

  for (const dimension of subgraph.containedDimensions) {
    const constraintId = copiedConstraintIds.get(dimension.constraintId);
    if (!constraintId) continue;
    patches.push({
      dimension: {
        constraintId: unsafeBrandDimensionalConstraintId(constraintId),
        id: sequencer.nextDimensionId(),
      },
      kind: "dimensionAdd",
    });
  }

  const regionIntents = clonedRegionIntents(
    document.sketch,
    applyPatchSet(document.sketch, patches),
    entityCopies,
    subgraph.containedRegions,
  );
  for (const region of subgraph.containedRegions) {
    const intent = regionIntents.get(region.id);
    if (!intent) return rejectedCommandOutcome(`Copy could not remap Region ${region.id}`);
    patches.push({
      kind: "regionAdd",
      region: {
        ...intent,
        fill: region.fill,
        fillRule: region.fillRule,
        id: sequencer.nextRegionId(),
      },
    });
  }

  for (const stroke of subgraph.containedStrokes) {
    const seedEntityId = entityCopies.get(stroke.seedEntityId);
    if (!seedEntityId) return rejectedCommandOutcome("Could not remap Stroke " + stroke.id);
    patches.push({
      kind: "strokeAdd",
      stroke: { ...stroke, id: sequencer.nextStrokeId(), seedEntityId },
    });
  }
  const nextSketch = applyPatchSet(document.sketch, patches);
  const copiedMessage =
    newEntityIds.length === 1 ? "Copied 1 entity" : `Copied ${newEntityIds.length} entities`;
  const omittedExternalConstraintCount = subgraph.externalConstraints.length;
  const omissionMessage =
    omittedExternalConstraintCount === 0
      ? null
      : `Omitted ${omittedExternalConstraintCount} constraint${omittedExternalConstraintCount === 1 ? "" : "s"} connected to geometry outside the selection.`;
  const omittedRegionMessage =
    subgraph.externalRegions.length === 0
      ? null
      : `Omitted ${subgraph.externalRegions.length} Region intent${subgraph.externalRegions.length === 1 ? "" : "s"} crossing the selection boundary.`;
  const warnings = [omissionMessage, omittedRegionMessage].filter(
    (message): message is string => message !== null,
  );
  return {
    diagnostics: [
      ...(omissionMessage
        ? [
            {
              code: "copy.external-constraint-omitted" as const,
              message: omissionMessage,
              severity: "warning" as const,
            },
          ]
        : []),
      ...(omittedRegionMessage
        ? [
            {
              code: "copy.external-region-omitted" as const,
              message: omittedRegionMessage,
              severity: "warning" as const,
            },
          ]
        : []),
    ],
    message: warnings.length > 0 ? `${copiedMessage}. ${warnings.join(" ")}` : copiedMessage,
    nextDocument: { ...document, sketch: nextSketch },
    ok: true,
    patches,
    selection: newEntityIds.map((entityId) => ({ entityId, kind: "entity" })),
  };
}
