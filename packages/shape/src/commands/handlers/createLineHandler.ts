import type { ShapeDocument } from "../../model/shapeDocument";
import type { SketchPoint } from "../../model/point";
import type { LineEntity } from "../../model/entity";
import type { EntityId } from "../../model/ids";
import type { SelectionRef } from "../../model/selection";
import { getEntity } from "../../model/sketch";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import type { DomainPatch } from "../../transactions/domainPatch";
import { applyPatchSet } from "../../transactions/patchApplier";
import { modelGeometryDegeneracyTolerance } from "../../geometry/numericPolicy";
import { resolvePointPlacement } from "./pointPlacement";

export type CreateLinePayload = CommandPayload<"createLine">;

/**
 * Patch-emitting createLine handler. Pure logic — no service dependencies, no
 * mutation, no Promise — so it can be unit-tested without a runtime layer.
 *
 * This is the canonical product command implementation for persisted line
 * creation: validates finite points and non-zero length, allocates a fresh
 * entity id, and reuses durable endpoint points when the caller passes
 * `previousEntityId` or `closeToEntityId`.
 *
 * The function returns a `CommandHandlerOutcome`. Validation failures
 * (missing chain target) are returned as `ok: false` so the executor can
 * classify them as rejected. Schema-level failures (NaN coordinates, missing
 * fields) belong upstream of this function.
 */
export function applyCreateLine(
  document: ShapeDocument,
  payload: CreateLinePayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const entityId = sequencer.nextEntityId();
  const startPlacement = resolvePointPlacement(document, payload.start, sequencer);
  const endPlacement = resolvePointPlacement(document, payload.end, sequencer);
  if (!startPlacement || !endPlacement) {
    return rejectedCommandOutcome("Line point is invalid");
  }

  if (
    lengthSquared(startPlacement.point, endPlacement.point) <
    modelGeometryDegeneracyTolerance * modelGeometryDegeneracyTolerance
  ) {
    return rejectedCommandOutcome("Line length too small");
  }

  const previous = payload.previousEntityId
    ? getEntity(document.sketch, payload.previousEntityId)
    : undefined;
  const closing = payload.closeToEntityId
    ? getEntity(document.sketch, payload.closeToEntityId)
    : undefined;
  if (
    (payload.previousEntityId && previous?.kind !== "line") ||
    (payload.closeToEntityId && closing?.kind !== "line")
  ) {
    return rejectedCommandOutcome("Line chain target missing");
  }

  const previousLine = previous?.kind === "line" ? previous : undefined;
  const closingLine = closing?.kind === "line" ? closing : undefined;

  if (
    previousLine &&
    (payload.start.kind !== "existing" || payload.start.pointId !== previousLine.endPointId)
  ) {
    return rejectedCommandOutcome("Line chain start must use the previous endpoint");
  }
  if (
    closingLine &&
    (payload.end.kind !== "existing" || payload.end.pointId !== closingLine.startPointId)
  ) {
    return rejectedCommandOutcome("Line close must use the chain start point");
  }

  const canonicalStart = startPlacement.point;
  const canonicalEnd = endPlacement.point;
  const startPointId = canonicalStart.id;
  const endPointId = canonicalEnd.id;
  if (
    lengthSquared(canonicalStart, canonicalEnd) <
    modelGeometryDegeneracyTolerance * modelGeometryDegeneracyTolerance
  ) {
    return rejectedCommandOutcome("Line length too small");
  }

  const entity: LineEntity = {
    id: entityId,
    kind: "line",
    startPointId,
    endPointId,
    construction: payload.construction,
    ...(payload.construction && payload.infinite ? { infinite: true } : {}),
    ...(payload.exportRole ? { exportRole: payload.exportRole } : {}),
  };

  const patches: DomainPatch[] = [];
  if (startPlacement.patch) patches.push(startPlacement.patch);
  if (endPlacement.patch) patches.push(endPlacement.patch);
  patches.push({ kind: "entityAdd", entity });

  if (payload.inferredConstraintType) {
    patches.push({
      kind: "constraintAdd",
      constraint: {
        id: sequencer.nextConstraintId(),
        targets: [{ entityId, kind: "entity" }],
        type: payload.inferredConstraintType,
      },
    });
  }

  const nextSketch = applyPatchSet(document.sketch, patches);
  const nextDocument: ShapeDocument = { ...document, sketch: nextSketch };
  const selection = selectionForCreatedLine(payload.selectCreatedWithEntityIds, entityId);

  return {
    patches,
    nextDocument,
    diagnostics: [],
    ok: true,
    message: payload.closeToEntityId ? "Closed contour ready" : "Line created",
    ...(selection ? { selection } : {}),
  };
}

function lengthSquared(a: SketchPoint, b: SketchPoint) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

function selectionForCreatedLine(
  previousIds: readonly EntityId[] | undefined,
  createdId: EntityId,
): SelectionRef[] | null {
  if (!previousIds) return null;
  return [...previousIds, createdId].map((entityId) => ({ kind: "entity", entityId }));
}
