import { getEntity } from "../../model/sketch";
import type { ShapeDocument } from "../../model/shapeDocument";
import type { SketchStroke } from "../../model/stroke";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import { strokeWidthFromExpression } from "../dimensionParameters";
import { normalizeFill } from "./regionHandlers";
import { stableStructuralEqual } from "../../transactions/stableStructuralEqual";
import { sketchChanged, unchanged } from "./outcomes";

export function applyCreateStroke(
  document: ShapeDocument,
  payload: CommandPayload<"createStroke">,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const seed = getEntity(document.sketch, payload.seedEntityId);
  if (!seed) return rejectedCommandOutcome("Stroke seed " + payload.seedEntityId + " not found");
  if (seed.construction) return rejectedCommandOutcome("Stroke seed must be drawn geometry");
  const width =
    payload.expression === undefined
      ? { ok: true as const, width: payload.width }
      : strokeWidthFromExpression(document.sketch, payload.expression);
  if (!width.ok) return rejectedCommandOutcome(width.message);
  const stroke: SketchStroke = {
    id: sequencer.nextStrokeId(),
    seedEntityId: seed.id,
    width: width.width,
    ...(payload.expression === undefined ? {} : { expression: payload.expression.trim() }),
    cap: payload.cap ?? "round",
    join: payload.join ?? "round",
    paint: normalizeFill(payload.paint ?? "currentColor"),
  };
  return sketchChanged(document, [{ kind: "strokeAdd", stroke }], "Stroke created");
}

export function applySetStroke(
  document: ShapeDocument,
  payload: CommandPayload<"setStroke">,
): CommandHandlerOutcome {
  const before = document.sketch.strokes?.find((stroke) => stroke.id === payload.strokeId);
  if (!before) return rejectedCommandOutcome("Stroke " + payload.strokeId + " not found");
  const { expression: _expression, ...rest } = before;
  const expression = payload.expression === undefined ? before.expression : payload.expression;
  const width =
    expression == null
      ? { ok: true as const, width: payload.width ?? before.width }
      : strokeWidthFromExpression(document.sketch, expression);
  if (!width.ok) return rejectedCommandOutcome(width.message);
  const after: SketchStroke = {
    ...rest,
    width: width.width,
    ...(expression == null ? {} : { expression: expression.trim() }),
    cap: payload.cap ?? before.cap,
    join: payload.join ?? before.join,
    paint: payload.paint === undefined ? before.paint : normalizeFill(payload.paint),
  };
  if (stableStructuralEqual(before, after)) return unchanged(document, "Stroke unchanged");
  return sketchChanged(
    document,
    [{ kind: "strokeReplace", before, after, strokeId: before.id }],
    "Stroke updated",
  );
}

export function applyDeleteStroke(
  document: ShapeDocument,
  payload: CommandPayload<"deleteStroke">,
): CommandHandlerOutcome {
  const before = document.sketch.strokes?.find((stroke) => stroke.id === payload.strokeId);
  if (!before) return rejectedCommandOutcome("Stroke " + payload.strokeId + " not found");
  return sketchChanged(
    document,
    [{ kind: "strokeRemove", before, strokeId: before.id }],
    "Stroke deleted",
  );
}
