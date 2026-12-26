import type { ShapeDocument } from "../../model/shapeDocument";
import type { SketchEntity } from "../../model/entity";
import type { EntityId, PointId } from "../../model/ids";
import { getEntity, getPoint } from "../../model/sketch";
import { rejectedCommandOutcome, type CommandHandlerOutcome } from "../commandHandler";
import { applyPatchSet } from "../../transactions/patchApplier";
import type { DomainPatch } from "../../transactions/domainPatch";
import { stableStructuralEqual } from "../../transactions/stableStructuralEqual";
import { sketchChanged, unchanged } from "./outcomes";

/**
 * Generic entity-metadata mutation: looks the entity up, runs `transform` to
 * produce a new entity (or `null` to signal no-change / cannot-apply), and
 * emits an `entityReplace` patch if the result is value-different.
 *
 * Why a generic helper: every metadata command has the same shape and the
 * only thing that differs is "given the old entity, what's the new entity?".
 * Single helper keeps all metadata handlers boring and uniform.
 */
function applyEntityMetadata(
  document: ShapeDocument,
  entityId: EntityId,
  transform: (entity: SketchEntity) => SketchEntity | null,
  message: string,
): CommandHandlerOutcome {
  const before = getEntity(document.sketch, entityId);
  if (!before) {
    return rejectedCommandOutcome(`Entity ${entityId} not found`);
  }

  const after = transform(before);
  if (after === null || entitiesEqual(before, after)) {
    return unchanged(document);
  }

  const patches: DomainPatch[] = [{ kind: "entityReplace", entityId, before, after }];
  const nextSketch = applyPatchSet(document.sketch, patches);

  return {
    patches,
    nextDocument: { ...document, sketch: nextSketch },
    diagnostics: [],
    ok: true,
    message,
  };
}

// === setPointLocked =========================================================

type SetPointLockedPayload = {
  readonly pointId: PointId;
  readonly locked: boolean;
};

export function applySetPointLocked(
  document: ShapeDocument,
  payload: SetPointLockedPayload,
): CommandHandlerOutcome {
  const before = getPoint(document.sketch, payload.pointId);
  if (!before) return rejectedCommandOutcome(`Point ${payload.pointId} not found`);
  if ((before.locked === true) === payload.locked) return unchanged(document);

  const after = { ...before, ...(payload.locked ? { locked: true } : {}) };
  if (!payload.locked) delete after.locked;
  const patches: DomainPatch[] = [
    { after, before, kind: "pointReplace", pointId: payload.pointId },
  ];
  return sketchChanged(document, patches, payload.locked ? "Point locked" : "Point unlocked");
}

// === setEntityLabel =========================================================

type SetEntityLabelPayload = {
  readonly entityId: EntityId;
  readonly label: string;
};

export function applySetEntityLabel(
  document: ShapeDocument,
  payload: SetEntityLabelPayload,
): CommandHandlerOutcome {
  return applyEntityMetadata(
    document,
    payload.entityId,
    (entity) => {
      const trimmed = payload.label.trim();
      const current = entity.label ?? "";
      if (current === trimmed) return null;
      const next = { ...entity };
      if (trimmed.length === 0) delete next.label;
      else next.label = trimmed;
      return next;
    },
    "Renamed",
  );
}

// === setEntityConstruction ==================================================

type SetEntityConstructionPayload = {
  readonly entityId: EntityId;
  readonly construction: boolean;
};

export function applySetEntityConstruction(
  document: ShapeDocument,
  payload: SetEntityConstructionPayload,
): CommandHandlerOutcome {
  return applyEntityMetadata(
    document,
    payload.entityId,
    (entity) => {
      if (
        entity.construction === payload.construction &&
        (payload.construction ||
          (!entity.exportRole && !(entity.kind === "line" && entity.infinite)))
      ) {
        return null;
      }
      const next = { ...entity };
      next.construction = payload.construction;
      if (!payload.construction && next.kind === "line") delete next.infinite;
      delete next.exportRole;
      return next;
    },
    payload.construction ? "Marked construction" : "Marked solid",
  );
}

// === helpers ================================================================

function entitiesEqual(a: SketchEntity, b: SketchEntity) {
  return stableStructuralEqual(a, b);
}
