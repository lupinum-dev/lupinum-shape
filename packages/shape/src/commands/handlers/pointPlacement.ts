import type { PointPlacement, SketchPointRecord } from "../../model/point";
import type { ShapeDocument } from "../../model/shapeDocument";
import { getPoint } from "../../model/sketch";
import type { DomainPatch } from "../../transactions/domainPatch";
import type { IdSequencer } from "../idSequencer";

export type ResolvedPointPlacement = {
  point: SketchPointRecord;
  patch: Extract<DomainPatch, { kind: "pointAdd" }> | null;
};

export function resolvePointPlacement(
  document: ShapeDocument,
  placement: PointPlacement,
  sequencer: IdSequencer,
): ResolvedPointPlacement | null {
  if (placement.kind === "existing") {
    const point = getPoint(document.sketch, placement.pointId);
    return point ? { point, patch: null } : null;
  }
  if (!Number.isFinite(placement.point.x) || !Number.isFinite(placement.point.y)) return null;
  const point = { id: sequencer.nextPointId(), ...placement.point };
  return { point, patch: { kind: "pointAdd", point } };
}
