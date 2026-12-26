import { modelCoordinateTolerance } from "../../geometry/numericPolicy";
import { mirrorPoint } from "../../geometry/transforms";
import type { LineEntity, SketchEntity } from "../../model/entity";
import type { SketchConstraint } from "../../model/constraint";
import type { EntityId, PointId } from "../../model/ids";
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
import { applyPatchSet } from "../../transactions/patchApplier";
import {
  cloneEntityWithPointIds,
  clonedRegionIntents,
  selectSubgraphForClone,
} from "./selectedSubgraphClone";

export type MirrorEntitiesPayload = CommandPayload<"mirrorEntities">;

/**
 * Patch-emitting handler for `mirrorEntities`:
 *
 *   - axis must be a line; Ellipse mirroring remains unsupported until the
 *     canonical model can represent rotated ellipses
 *   - axis entity cannot also be a source
 *   - for each source, emit an `entityAdd` for the mirrored copy and a
 *     `constraintAdd` for the `mirror` constraint binding source + copy + axis
 *   - if the axis was not yet construction-marked, emit an `entityReplace`
 *     turning it into a construction line
 *   - plain copies omit mirror constraints and preserve the axis
 *   - axis endpoints and centers are shared; Bezier controls are always copied
 *
 * Emits a transaction with patches per source plus optional axis patch.
 */
export function applyMirrorEntities(
  document: ShapeDocument,
  payload: MirrorEntitiesPayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const axis = getEntity(document.sketch, payload.axisEntityId);
  if (!axis || axis.kind !== "line") {
    return rejectedCommandOutcome("Mirror: select a line as the mirror axis");
  }
  const resolvedAxis = resolveEntity(document.sketch, axis);
  if (resolvedAxis.kind !== "line") {
    return rejectedCommandOutcome("Mirror: select a line as the mirror axis");
  }

  const selection = selectSubgraphForClone(document, payload.sourceEntityIds, "Mirror");
  if (!selection.ok) return rejectedCommandOutcome(selection.message);
  const { subgraph } = selection;

  if (subgraph.sourceIds.includes(axis.id)) {
    return rejectedCommandOutcome("Select a mirror line outside the source selection");
  }
  if (subgraph.sources.some((entity) => entity.kind === "ellipse")) {
    return rejectedCommandOutcome("Ellipse mirror needs rotated-ellipse support");
  }
  const linked = payload.linked !== false;
  if (linked && !axis.construction && axis.locked === true)
    return rejectedCommandOutcome("Locked mirror axis cannot be marked as construction geometry");

  const patches: DomainPatch[] = [];
  const newEntityIds: EntityId[] = [];
  const mirroredPointIds = new Map<PointId, PointId>();

  const controlPointIds = new Set(
    subgraph.sources.flatMap((entity) =>
      entity.kind === "bezier" ? [entity.control1PointId, entity.control2PointId] : [],
    ),
  );
  const dx = resolvedAxis.end.x - resolvedAxis.start.x;
  const dy = resolvedAxis.end.y - resolvedAxis.start.y;
  const axisLength = Math.hypot(dx, dy);
  if (axisLength === 0) return rejectedCommandOutcome("Mirror axis must have a direction");
  for (const sourcePointId of subgraph.pointIds) {
    const sourcePoint = subgraph.points.get(sourcePointId);
    if (!sourcePoint) return rejectedCommandOutcome(`Mirror point ${sourcePointId} does not exist`);
    const distanceToAxis =
      Math.abs(
        dx * (sourcePoint.y - resolvedAxis.start.y) - dy * (sourcePoint.x - resolvedAxis.start.x),
      ) / axisLength;
    if (
      !controlPointIds.has(sourcePointId) &&
      distanceToAxis <=
        modelCoordinateTolerance([sourcePoint, resolvedAxis.start, resolvedAxis.end], axisLength)
    ) {
      // In linked mode, the midpoint equation keeps this shared point on the axis.
      mirroredPointIds.set(sourcePointId, sourcePointId);
      continue;
    }
    const pointId = sequencer.nextPointId();
    mirroredPointIds.set(sourcePointId, pointId);
    patches.push({
      kind: "pointAdd",
      point: { id: pointId, ...mirrorPoint(sourcePoint, resolvedAxis) },
    });
  }

  const axisWasConstruction = axis.construction;
  if (linked && !axisWasConstruction) {
    const updatedAxis = mirrorAxisAsConstruction(axis);
    patches.push({
      kind: "entityReplace",
      entityId: axis.id,
      before: axis,
      after: updatedAxis,
    });
  }

  const mirroredEntityIds = new Map<EntityId, EntityId>();
  for (const source of subgraph.sources) {
    const mirroredId = sequencer.nextEntityId();
    const mirrored = mirrorEntity(source, mirroredPointIds, mirroredId);
    if (!mirrored) return rejectedCommandOutcome(`Mirror could not remap entity ${source.id}`);
    patches.push({ kind: "entityAdd", entity: mirrored });
    newEntityIds.push(mirroredId);
    mirroredEntityIds.set(source.id, mirroredId);

    if (!linked) continue;
    const constraintId = sequencer.nextConstraintId();
    const constraint: SketchConstraint = {
      axis: { kind: "entity", entityId: axis.id },
      counterparts: [
        { kind: "entity", entityId: source.id },
        { kind: "entity", entityId: mirroredId },
      ],
      id: constraintId,
      type: "mirror",
    };
    patches.push({ kind: "constraintAdd", constraint });
  }

  const regionIntents = clonedRegionIntents(
    document.sketch,
    applyPatchSet(document.sketch, patches),
    mirroredEntityIds,
    subgraph.containedRegions,
  );
  for (const region of subgraph.containedRegions) {
    const intent = regionIntents.get(region.id);
    if (!intent) return rejectedCommandOutcome(`Mirror could not remap Region ${region.id}`);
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
    const seedEntityId = mirroredEntityIds.get(stroke.seedEntityId);
    if (!seedEntityId) return rejectedCommandOutcome("Could not remap Stroke " + stroke.id);
    patches.push({
      kind: "strokeAdd",
      stroke: { ...stroke, id: sequencer.nextStrokeId(), seedEntityId },
    });
  }
  const nextSketch = applyPatchSet(document.sketch, patches);
  const representedConstraintCount = subgraph.containedConstraints.length;
  const omittedExternalConstraintCount = subgraph.externalConstraints.length;
  const relationMessage = mirrorRelationMessage(
    representedConstraintCount,
    subgraph.containedDimensions.length,
    omittedExternalConstraintCount,
    subgraph.externalRegions.length,
    linked,
  );

  return {
    patches,
    nextDocument: { ...document, sketch: nextSketch },
    diagnostics: relationMessage
      ? [{ code: "mirror.constraint-omitted", message: relationMessage, severity: "warning" }]
      : [],
    ok: true,
    message: [
      !linked
        ? "Mirror copy created"
        : axisWasConstruction
          ? "Mirror created"
          : "Mirror created; axis marked guide",
      relationMessage,
    ]
      .filter((message) => message !== null)
      .join(". "),
    selection: newEntityIds.map((entityId) => ({ entityId, kind: "entity" })),
  };
}

// === helpers ================================================================

function mirrorAxisAsConstruction(axis: LineEntity): LineEntity {
  const { exportRole: _removedExportRole, ...axisWithoutExportRole } = axis;
  return { ...axisWithoutExportRole, construction: true };
}

function mirrorEntity(
  entity: SketchEntity,
  pointIds: ReadonlyMap<PointId, PointId>,
  id: EntityId,
): SketchEntity | null {
  const mirrored = cloneEntityWithPointIds(entity, pointIds, id);
  if (!mirrored || mirrored.kind !== "arc") return mirrored;
  return {
    ...mirrored,
    sweepDirection: mirrored.sweepDirection === "positive" ? "negative" : "positive",
  };
}

function mirrorRelationMessage(
  containedCount: number,
  dimensionCount: number,
  externalCount: number,
  externalRegionCount: number,
  linked: boolean,
): string | null {
  if (
    containedCount === 0 &&
    dimensionCount === 0 &&
    externalCount === 0 &&
    externalRegionCount === 0
  )
    return null;
  const parts: string[] = [];
  if (containedCount > 0)
    parts.push(
      linked
        ? `${containedCount} selected-source constraint${containedCount === 1 ? " is" : "s are"} represented by the persistent mirror relation instead of duplicated`
        : `${containedCount} source constraint${containedCount === 1 ? " was" : "s were"} not duplicated`,
    );
  if (dimensionCount > 0)
    parts.push(
      `${dimensionCount} source dimension annotation${dimensionCount === 1 ? " was" : "s were"} not duplicated`,
    );
  if (externalCount > 0)
    parts.push(
      `${externalCount} constraint${externalCount === 1 ? "" : "s"} connected to geometry outside the selection ${externalCount === 1 ? "was" : "were"} omitted`,
    );
  if (externalRegionCount > 0)
    parts.push(
      `${externalRegionCount} Region intent${externalRegionCount === 1 ? "" : "s"} crossing the selection boundary ${externalRegionCount === 1 ? "was" : "were"} omitted`,
    );
  return `${parts.join("; ")}.`;
}
