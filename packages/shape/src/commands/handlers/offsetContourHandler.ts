import { planOffset } from "../../geometry/offsetPlanner";
import { getEntity } from "../../model/sketch";
import { resolveEntities } from "../../model/resolveEntity";
import type { ShapeDocument } from "../../model/shapeDocument";
import type { DomainPatch } from "../../transactions/domainPatch";
import type { CommandHandlerOutcome, CommandPayload } from "../commandHandler";
import { rejectedCommandOutcome } from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import { offsetEntities } from "./offsetEntities";
import { sketchChanged } from "./outcomes";

export type OffsetContourPayload = CommandPayload<"offsetContour">;

export function applyOffsetContour(
  document: ShapeDocument,
  payload: OffsetContourPayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const planned = planOffset({
    distance: payload.distance,
    entities: resolveEntities(document.sketch),
    seedEntityId: payload.seedEntityId,
    side: payload.side,
  });
  if (!planned.ok) return rejectedCommandOutcome(planned.message);
  const materialized = offsetEntities(planned.plan, sequencer, (sourceEntityId) => {
    const { appearance, construction, exportRole } = getEntity(document.sketch, sourceEntityId)!;
    return {
      ...(appearance ? { appearance } : {}),
      construction,
      ...(exportRole ? { exportRole } : {}),
    };
  });
  const patches: DomainPatch[] = [
    ...materialized.points.map((point) => ({ kind: "pointAdd" as const, point })),
    ...materialized.entities.map((entity) => ({ entity, kind: "entityAdd" as const })),
  ];
  return sketchChanged(document, patches, "Offset created", {
    selection: materialized.entities.map((entity) => ({ entityId: entity.id, kind: "entity" })),
  });
}
