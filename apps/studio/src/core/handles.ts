import type { PointId, SketchPoint } from "@lupinum/shape/model";
import { degrees, dist, polar, radians, screenAngleOf } from "./geometry";
import type { Scene } from "./scene";

/** A curve handle: the point it shapes, its length, and its angle (counter-clockwise on screen). */
export type Handle = {
  readonly pointId: PointId;
  readonly anchor: SketchPoint;
  readonly length: number;
  readonly angle: number;
};

/** The handle a control point is, or null for any other point. */
export function handleOf(scene: Scene, pointId: PointId): Handle | null {
  for (const entry of scene.incidences.get(pointId) ?? []) {
    const entity = scene.entityById.get(entry.entityId);
    if (entity?.kind !== "bezier" || (entry.node !== "control1" && entry.node !== "control2"))
      continue;
    const anchor = entry.node === "control1" ? entity.start : entity.end;
    const at = entry.node === "control1" ? entity.control1 : entity.control2;
    return { anchor, angle: degrees(screenAngleOf(anchor, at)), length: dist(anchor, at), pointId };
  }
  return null;
}

/** Where a handle of this length and angle ends. */
export function handlePoint(handle: Handle, length: number, angle: number): SketchPoint {
  return polar(handle.anchor, length, -radians(angle));
}
