import type { ShapeDocument } from "../../model/shapeDocument";
import type { ArcEntity, BezierEntity } from "../../model/entity";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import type { DomainPatch } from "../../transactions/domainPatch";
import { distance } from "../../geometry/vector";
import {
  modelGeometryDegeneracyTolerance,
  modelPointsCoincide,
  modelScalarsDiffer,
} from "../../geometry/numericPolicy";
import { resolvePointPlacement } from "./pointPlacement";
import { sketchChanged } from "./outcomes";

// === createArc ==============================================================

export type CreateArcPayload = CommandPayload<"createArc">;

export function applyCreateArc(
  document: ShapeDocument,
  payload: CreateArcPayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const entityId = sequencer.nextEntityId();
  const centerPlacement = resolvePointPlacement(document, payload.center, sequencer);
  const startPlacement = resolvePointPlacement(document, payload.start, sequencer);
  const endPlacement = resolvePointPlacement(document, payload.end, sequencer);
  if (!centerPlacement || !startPlacement || !endPlacement) {
    return rejectedCommandOutcome("Arc point is invalid");
  }
  if (
    startPlacement.point.id === endPlacement.point.id ||
    modelPointsCoincide(startPlacement.point, endPlacement.point)
  ) {
    return rejectedCommandOutcome("Arc endpoints must be distinct; use Circle for full circles");
  }
  const startRadius = distance(centerPlacement.point, startPlacement.point);
  const endRadius = distance(centerPlacement.point, endPlacement.point);
  if (
    startRadius <= modelGeometryDegeneracyTolerance ||
    endRadius <= modelGeometryDegeneracyTolerance
  ) {
    return rejectedCommandOutcome("Arc radius too small");
  }
  if (
    modelScalarsDiffer(startRadius, endRadius, [
      centerPlacement.point,
      startPlacement.point,
      endPlacement.point,
    ])
  ) {
    return rejectedCommandOutcome("Arc endpoints must share one radius");
  }

  const center = centerPlacement.point;
  const start = startPlacement.point;
  const end = endPlacement.point;
  const entity: ArcEntity = {
    id: entityId,
    kind: "arc",
    centerPointId: center.id,
    startPointId: start.id,
    endPointId: end.id,
    sweepDirection: payload.sweepDirection,
    construction: payload.construction,
    ...(payload.exportRole ? { exportRole: payload.exportRole } : {}),
  };

  const patches: DomainPatch[] = [
    ...(centerPlacement.patch ? [centerPlacement.patch] : []),
    ...(startPlacement.patch ? [startPlacement.patch] : []),
    ...(endPlacement.patch ? [endPlacement.patch] : []),
    { kind: "entityAdd", entity },
  ];
  return sketchChanged(document, patches, "Arc created");
}

// === createBezier ===========================================================

export type CreateBezierPayload = CommandPayload<"createBezier">;

export function applyCreateBezier(
  document: ShapeDocument,
  payload: CreateBezierPayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const entityId = sequencer.nextEntityId();
  const placements = [payload.start, payload.control1, payload.control2, payload.end].map(
    (placement) => resolvePointPlacement(document, placement, sequencer),
  );
  if (placements.some((placement) => placement === null)) {
    return rejectedCommandOutcome("Bezier point is invalid");
  }

  const points = placements.flatMap((placement) => (placement ? [placement.point] : []));
  const [start, control1, control2, end] = points;
  if (!start || !control1 || !control2 || !end) {
    return rejectedCommandOutcome("Bezier point allocation failed");
  }
  const entity: BezierEntity = {
    id: entityId,
    kind: "bezier",
    startPointId: start.id,
    control1PointId: control1.id,
    control2PointId: control2.id,
    endPointId: end.id,
    construction: payload.construction,
    ...(payload.exportRole ? { exportRole: payload.exportRole } : {}),
  };

  const patches: DomainPatch[] = [
    ...placements.flatMap((placement) => (placement?.patch ? [placement.patch] : [])),
    { kind: "entityAdd", entity },
  ];
  return sketchChanged(document, patches, "Bezier created");
}
