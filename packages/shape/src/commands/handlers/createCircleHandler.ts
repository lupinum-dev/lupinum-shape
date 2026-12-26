import type { ShapeDocument } from "../../model/shapeDocument";
import type { CircleEntity } from "../../model/entity";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import type { DomainPatch } from "../../transactions/domainPatch";
import { applyPatchSet } from "../../transactions/patchApplier";
import { resolvePointPlacement } from "./pointPlacement";

export type CreateCirclePayload = CommandPayload<"createCircle">;

/**
 * Patch-emitting createCircle handler. This is the canonical product command
 * implementation for persisted circle creation: validates a finite center and
 * a positive finite radius, then emits the center point and entity patches.
 */
export function applyCreateCircle(
  document: ShapeDocument,
  payload: CreateCirclePayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const entityId = sequencer.nextEntityId();
  const centerPlacement = resolvePointPlacement(document, payload.center, sequencer);
  if (!centerPlacement) {
    return rejectedCommandOutcome("Circle center is invalid");
  }

  if (!Number.isFinite(payload.radius) || payload.radius <= 0) {
    return rejectedCommandOutcome("Circle radius too small");
  }

  const center = centerPlacement.point;
  const entity: CircleEntity = {
    id: entityId,
    kind: "circle",
    centerPointId: center.id,
    radius: payload.radius,
    construction: payload.construction,
    ...(payload.exportRole ? { exportRole: payload.exportRole } : {}),
  };

  const patches: DomainPatch[] = [
    ...(centerPlacement.patch ? [centerPlacement.patch] : []),
    { kind: "entityAdd", entity },
  ];
  const nextSketch = applyPatchSet(document.sketch, patches);

  return {
    patches,
    nextDocument: { ...document, sketch: nextSketch },
    diagnostics: [],
    ok: true,
    message: "Circle created",
  };
}
