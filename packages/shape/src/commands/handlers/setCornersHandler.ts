import type { ShapeDocument } from "../../model/shapeDocument";
import type { SketchPointRecord } from "../../model/point";
import type { DomainPatch } from "../../transactions/domainPatch";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import { cornerFromExpression } from "../dimensionParameters";
import { sketchChanged, unchanged } from "./outcomes";

export type SetCornersPayload = CommandPayload<"setCorners">;

/**
 * Rounds corners by radius or formula, or makes them sharp again (`null`). The
 * sketch keeps its sharp corner; only the drawn and exported outline rounds.
 */
export function applySetCorners(
  document: ShapeDocument,
  payload: SetCornersPayload,
): CommandHandlerOutcome {
  const sketch = document.sketch;
  const corner =
    payload.expression === null ? null : cornerFromExpression(sketch, payload.expression);
  if (corner && !corner.ok) return rejectedCommandOutcome(corner.message);
  const wanted = new Set(payload.pointIds);
  const found = sketch.points.filter((point) => wanted.has(point.id));
  if (found.length !== wanted.size) return rejectedCommandOutcome("Corner point not found");

  const patches: DomainPatch[] = [];
  for (const point of found) {
    const { corner: previous, ...rest } = point;
    const next: SketchPointRecord = corner ? { ...rest, corner: corner.corner } : rest;
    if (
      previous?.radius === (corner ? corner.corner.radius : undefined) &&
      previous?.expression === (corner ? corner.corner.expression : undefined)
    )
      continue;
    patches.push({ after: next, before: point, kind: "pointReplace", pointId: point.id });
  }
  if (patches.length === 0) return unchanged(document);
  return sketchChanged(document, patches, corner ? "Corners rounded" : "Corners made sharp");
}
