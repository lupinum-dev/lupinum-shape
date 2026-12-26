import { getPoint } from "../../model/sketch";
import type { ShapeDocument } from "../../model/shapeDocument";
import { stableStructuralEqual } from "../../transactions/stableStructuralEqual";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import { sketchChanged, unchanged } from "./outcomes";

export function applyCreateAnnotation(
  document: ShapeDocument,
  payload: CommandPayload<"createAnnotation">,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  if (!getPoint(document.sketch, payload.target))
    return rejectedCommandOutcome("Annotation target not found");
  const annotation = { id: sequencer.nextAnnotationId(), ...payload, at: { ...payload.at } };
  return sketchChanged(document, [{ kind: "annotationAdd", annotation }], "Annotation created");
}
export function applySetAnnotation(
  document: ShapeDocument,
  payload: CommandPayload<"setAnnotation">,
): CommandHandlerOutcome {
  const before = document.sketch.annotations?.find(
    (annotation) => annotation.id === payload.annotationId,
  );
  if (!before) return rejectedCommandOutcome("Annotation not found");
  const after = {
    ...before,
    text: payload.text ?? before.text,
    at: payload.at ? { ...payload.at } : before.at,
  };
  if (stableStructuralEqual(before, after)) return unchanged(document, "Annotation unchanged");
  return sketchChanged(
    document,
    [{ kind: "annotationReplace", annotationId: before.id, before, after }],
    "Annotation updated",
  );
}
export function applyDeleteAnnotation(
  document: ShapeDocument,
  payload: CommandPayload<"deleteAnnotation">,
): CommandHandlerOutcome {
  const before = document.sketch.annotations?.find(
    (annotation) => annotation.id === payload.annotationId,
  );
  if (!before) return rejectedCommandOutcome("Annotation not found");
  return sketchChanged(
    document,
    [{ kind: "annotationRemove", annotationId: before.id, before }],
    "Annotation deleted",
  );
}
