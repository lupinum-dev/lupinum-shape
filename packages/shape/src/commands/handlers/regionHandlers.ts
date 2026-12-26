import type { ShapeDocument } from "../../model/shapeDocument";
import { getEntity, getRegion } from "../../model/sketch";
import { regionSeedEntityIds } from "../../model/region";
import type { SketchRegion } from "../../model/region";
import { applyPatchSet } from "../../transactions/patchApplier";
import type { CommandHandlerOutcome, CommandPayload } from "../commandHandler";
import { rejectedCommandOutcome } from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import { rebuildRegions } from "../../geometry/regions";
import { unsafeBrandRegionId } from "../../model/ids";
import { stableStructuralEqual } from "../../transactions/stableStructuralEqual";
import { sketchChanged, unchanged } from "./outcomes";

export function applyCreateRegion(
  document: ShapeDocument,
  payload: CommandPayload<"createRegion">,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const normalized = normalizedIntent(payload);
  const error = validateIntent(document, normalized);
  if (error) return rejectedCommandOutcome(error);
  const candidate: SketchRegion = {
    ...normalized,
    fill: normalizeFill(payload.fill ?? "currentColor"),
    id: unsafeBrandRegionId("__candidate-region__"),
  };
  const semanticError = rebuildRegions({
    ...document.sketch,
    regions: [...document.sketch.regions, candidate],
  }).diagnostics[0];
  if (semanticError) return rejectedRegionOutcome(semanticError.message, candidate.id);
  const region: SketchRegion = {
    ...normalized,
    fill: normalizeFill(payload.fill ?? "currentColor"),
    id: sequencer.nextRegionId(),
  };
  const patches = [{ kind: "regionAdd" as const, region }];
  const nextSketch = applyPatchSet(document.sketch, patches);
  return {
    diagnostics: [],
    message: "Region created",
    nextDocument: { ...document, sketch: nextSketch },
    ok: true,
    patches,
  };
}

export function applySetRegionIntent(
  document: ShapeDocument,
  payload: CommandPayload<"setRegionIntent">,
): CommandHandlerOutcome {
  const before = getRegion(document.sketch, payload.regionId);
  if (!before) return rejectedCommandOutcome(`Region ${payload.regionId} not found`);
  const normalized = normalizedIntent(payload);
  const error = validateIntent(document, normalized);
  if (error) return rejectedCommandOutcome(error);
  const { area: _area, outerSeedDirection: _direction, ...previous } = before;
  const after: SketchRegion = {
    ...previous,
    ...normalized,
    ...(payload.fill === undefined ? {} : { fill: normalizeFill(payload.fill) }),
  };
  if (stableStructuralEqual(before, after)) return unchanged(document, "Region unchanged");
  const patches = [{ after, before, kind: "regionReplace" as const, regionId: before.id }];
  const nextSketch = applyPatchSet(document.sketch, patches);
  const semanticError = rebuildRegions(nextSketch).diagnostics[0];
  if (semanticError) return rejectedRegionOutcome(semanticError.message, before.id);
  return {
    diagnostics: [],
    message: "Region updated",
    nextDocument: { ...document, sketch: nextSketch },
    ok: true,
    patches,
  };
}

export function applyDeleteRegion(
  document: ShapeDocument,
  payload: CommandPayload<"deleteRegion">,
): CommandHandlerOutcome {
  const before = getRegion(document.sketch, payload.regionId);
  if (!before) return rejectedCommandOutcome(`Region ${payload.regionId} not found`);
  const patches = [{ before, kind: "regionRemove" as const, regionId: before.id }];
  return sketchChanged(document, patches, "Region deleted");
}

function normalizedIntent(
  payload: CommandPayload<"createRegion">,
): Omit<SketchRegion, "id" | "fill"> {
  if ("area" in payload)
    return {
      area: payload.area,
      fillRule: "evenodd",
      holeSeedEntityIds: [],
      outerSeedEntityId: payload.area.inside[0]!.entityId,
    };
  return {
    fillRule: payload.fillRule,
    holeSeedEntityIds: [...payload.holeSeedEntityIds].sort(),
    outerSeedEntityId: payload.outerSeedEntityId,
    ...(payload.outerSeedDirection === undefined
      ? {}
      : { outerSeedDirection: payload.outerSeedDirection }),
  };
}

export function normalizeFill(fill: SketchRegion["fill"]): SketchRegion["fill"] {
  if (typeof fill !== "string")
    return {
      ...fill,
      stops: [...fill.stops]
        .sort((first, second) => first.offset - second.offset)
        .map((stop) => ({ ...stop, color: stop.color.toLowerCase() })),
    };
  return fill === "currentColor" ? fill : fill.toLowerCase();
}

function validateIntent(document: ShapeDocument, intent: ReturnType<typeof normalizedIntent>) {
  if (new Set(intent.holeSeedEntityIds).size !== intent.holeSeedEntityIds.length)
    return "Region hole seeds must be unique";
  if (intent.holeSeedEntityIds.includes(intent.outerSeedEntityId))
    return "Region outer seed cannot also be a hole seed";
  for (const id of regionSeedEntityIds(intent)) {
    const entity = getEntity(document.sketch, id);
    if (!entity) return `Region seed ${id} not found`;
    if (entity.kind === "ellipse") return "Ellipse region seeds are unsupported";
  }
  return null;
}

function rejectedRegionOutcome(
  message: string,
  regionId: SketchRegion["id"],
): CommandHandlerOutcome {
  return {
    diagnostics: [{ code: "invalid-region", message, regionId, severity: "error" }],
    message,
    ok: false,
    patches: [],
  };
}
