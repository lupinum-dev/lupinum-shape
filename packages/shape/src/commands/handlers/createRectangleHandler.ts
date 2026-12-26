import type { ShapeDocument } from "../../model/shapeDocument";
import type { SketchPoint } from "../../model/point";
import type { LineEntity } from "../../model/entity";
import type { ConstraintId, EntityId } from "../../model/ids";
import type { PointId } from "../../model/ids";
import type { GeometricConstraintType, SketchConstraint } from "../../model/constraint";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import type { DomainPatch } from "../../transactions/domainPatch";
import { applyPatchSet } from "../../transactions/patchApplier";
import { modelGeometryDegeneracyTolerance } from "../../geometry/numericPolicy";
import type { PointPlacement, SketchPointRecord } from "../../model/point";
import { getPoint } from "../../model/sketch";

export type CreateRectanglePayload = CommandPayload<"createRectangle">;

/**
 * Patch-emitting createRectangle handler. This is the canonical product
 * command implementation for persisted rectangle creation: builds four
 * corner-connected line segments that share four durable point records and
 * four horizontal/vertical constraints that hold them as a rectangle.
 *
 * Emits 12 patches in total: 4 pointAdd + 4 entityAdd + 4 constraintAdd.
 */
export function applyCreateRectangle(
  document: ShapeDocument,
  payload: CreateRectanglePayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const placementPoint = (placement: PointPlacement): SketchPoint | null =>
    placement.kind === "new"
      ? placement.point
      : (getPoint(document.sketch, placement.pointId) ?? null);
  const firstPoint = placementPoint(payload.first);
  const secondPoint = placementPoint(payload.second);
  if (
    !firstPoint ||
    !secondPoint ||
    !Number.isFinite(firstPoint.x) ||
    !Number.isFinite(firstPoint.y) ||
    !Number.isFinite(secondPoint.x) ||
    !Number.isFinite(secondPoint.y)
  ) {
    return rejectedCommandOutcome("Rectangle point is invalid");
  }

  if (
    Math.abs(firstPoint.x - secondPoint.x) <= modelGeometryDegeneracyTolerance ||
    Math.abs(firstPoint.y - secondPoint.y) <= modelGeometryDegeneracyTolerance
  ) {
    return rejectedCommandOutcome("Rectangle size too small");
  }

  const topLeft = {
    x: Math.min(firstPoint.x, secondPoint.x),
    y: Math.min(firstPoint.y, secondPoint.y),
  };
  const bottomRight = {
    x: Math.max(firstPoint.x, secondPoint.x),
    y: Math.max(firstPoint.y, secondPoint.y),
  };
  const topRight = { x: bottomRight.x, y: topLeft.y };
  const bottomLeft = { x: topLeft.x, y: bottomRight.y };

  const firstCorner = rectangleCornerFor(firstPoint, secondPoint);
  const secondCorner = oppositeRectangleCorner(firstCorner);
  const acquiredByCorner = new Map<RectangleCorner, PointPlacement>([
    [firstCorner, payload.first],
    [secondCorner, payload.second],
  ]);

  const pointPatches: Extract<DomainPatch, { kind: "pointAdd" }>[] = [];
  const pointForCorner = (corner: RectangleCorner, point: SketchPoint): SketchPointRecord => {
    const acquired = acquiredByCorner.get(corner);
    if (acquired?.kind === "existing") {
      const canonical = getPoint(document.sketch, acquired.pointId);
      if (canonical) return canonical;
    }
    const created = { id: sequencer.nextPointId(), ...point };
    pointPatches.push({ kind: "pointAdd", point: created });
    return created;
  };
  const topLeftPoint = pointForCorner("topLeft", topLeft);
  const topRightPoint = pointForCorner("topRight", topRight);
  const bottomRightPoint = pointForCorner("bottomRight", bottomRight);
  const bottomLeftPoint = pointForCorner("bottomLeft", bottomLeft);
  if (!topLeftPoint || !topRightPoint || !bottomRightPoint || !bottomLeftPoint) {
    return rejectedCommandOutcome("Rectangle point allocation failed");
  }

  const top = makeLine(sequencer.nextEntityId(), topLeftPoint.id, topRightPoint.id, payload);
  const right = makeLine(sequencer.nextEntityId(), topRightPoint.id, bottomRightPoint.id, payload);
  const bottom = makeLine(
    sequencer.nextEntityId(),
    bottomRightPoint.id,
    bottomLeftPoint.id,
    payload,
  );
  const left = makeLine(sequencer.nextEntityId(), bottomLeftPoint.id, topLeftPoint.id, payload);

  const axisConstraints: SketchConstraint[] = [
    makeAxisConstraint(sequencer.nextConstraintId(), "horizontal", top.id),
    makeAxisConstraint(sequencer.nextConstraintId(), "vertical", right.id),
    makeAxisConstraint(sequencer.nextConstraintId(), "horizontal", bottom.id),
    makeAxisConstraint(sequencer.nextConstraintId(), "vertical", left.id),
  ];

  const patches: DomainPatch[] = [
    ...pointPatches,
    { kind: "entityAdd", entity: top },
    { kind: "entityAdd", entity: right },
    { kind: "entityAdd", entity: bottom },
    { kind: "entityAdd", entity: left },
    ...axisConstraints.map((constraint) => ({ kind: "constraintAdd" as const, constraint })),
  ];

  const nextSketch = applyPatchSet(document.sketch, patches);

  return {
    patches,
    nextDocument: { ...document, sketch: nextSketch },
    diagnostics: [],
    ok: true,
    message: "Rectangle created",
  };
}

type RectangleCorner = "bottomLeft" | "bottomRight" | "topLeft" | "topRight";

function rectangleCornerFor(first: SketchPoint, second: SketchPoint): RectangleCorner {
  if (first.y < second.y) return first.x < second.x ? "topLeft" : "topRight";
  return first.x < second.x ? "bottomLeft" : "bottomRight";
}

function oppositeRectangleCorner(corner: RectangleCorner): RectangleCorner {
  switch (corner) {
    case "topLeft":
      return "bottomRight";
    case "topRight":
      return "bottomLeft";
    case "bottomLeft":
      return "topRight";
    case "bottomRight":
      return "topLeft";
  }
}

function makeLine(
  id: EntityId,
  startPointId: PointId,
  endPointId: PointId,
  payload: CreateRectanglePayload,
): LineEntity {
  return {
    id,
    kind: "line",
    startPointId,
    endPointId,
    construction: payload.construction,
    ...(payload.exportRole ? { exportRole: payload.exportRole } : {}),
  };
}

function makeAxisConstraint(
  id: ConstraintId,
  type: Extract<GeometricConstraintType, "horizontal" | "vertical">,
  entityId: EntityId,
): SketchConstraint {
  return {
    id,
    type,
    targets: [{ kind: "entity", entityId }],
  };
}
