import { includedLineAngle } from "../../geometry/transforms";
import { distance } from "../../geometry/vector";
import { resolveEntity } from "../../model/resolveEntity";
import type {
  DimensionalSketchConstraint,
  EntityConstraintTarget,
  LinearDimensionMode,
  PointConstraintTarget,
  RadialDimensionMode,
} from "../../model/constraint";
import type { SketchPoint } from "../../model/point";
import type { ArcEntity, CircleEntity, SketchEntity } from "../../model/entity";
import type { PointSelectionRef } from "../../model/selection";
import type { ShapeDocument } from "../../model/shapeDocument";
import { getEntity, getPoint } from "../../model/sketch";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import { applyAddDimensions } from "./addDimensionsHandler";

type RoundEntity = CircleEntity | ArcEntity;

// === addLinearDimension =====================================================

export type AddLinearDimensionPayload = CommandPayload<"addLinearDimension">;

export function applyAddLinearDimension(
  document: ShapeDocument,
  payload: AddLinearDimensionPayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  if (refKey(payload.first) === refKey(payload.second)) {
    return rejectedCommandOutcome("Dimension needs two different points");
  }

  const firstPoint = pointForRef(document, payload.first);
  const secondPoint = pointForRef(document, payload.second);
  if (!firstPoint || !secondPoint) {
    return rejectedCommandOutcome("Dimension target is missing");
  }

  const targets: [PointConstraintTarget, PointConstraintTarget] = [
    { kind: "point", pointId: payload.first.pointId },
    { kind: "point", pointId: payload.second.pointId },
  ];

  const constraint = linearDimensionConstraint(
    sequencer.nextConstraintId(),
    payload.mode,
    targets,
    linearDimensionValue(firstPoint, secondPoint, payload.mode),
    payload.role,
  );

  return applyAddDimensions(document, {
    additions: [{ constraint, dimensionId: sequencer.nextDimensionId() }],
  });
}

// === addAngleDimension ======================================================

export type AddAngleDimensionPayload = CommandPayload<"addAngleDimension">;

export function applyAddAngleDimension(
  document: ShapeDocument,
  payload: AddAngleDimensionPayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const first = getEntity(document.sketch, payload.firstLineId);
  const second = getEntity(document.sketch, payload.secondLineId);

  if (!first || !second || first.kind !== "line" || second.kind !== "line") {
    return rejectedCommandOutcome("Angle dimension needs two lines");
  }
  const firstLine = resolveEntity(document.sketch, first);
  const secondLine = resolveEntity(document.sketch, second);
  if (firstLine.kind !== "line" || secondLine.kind !== "line") {
    return rejectedCommandOutcome("Angle dimension needs two lines");
  }

  const targets: [EntityConstraintTarget, EntityConstraintTarget] = [
    { kind: "entity", entityId: first.id },
    { kind: "entity", entityId: second.id },
  ];
  const value = includedLineAngle(firstLine, secondLine);
  const constraint: DimensionalSketchConstraint =
    payload.role === "reference"
      ? { id: sequencer.nextConstraintId(), mode: "reference", targets, type: "angle" }
      : { id: sequencer.nextConstraintId(), mode: "driving", targets, type: "angle", value };

  return applyAddDimensions(document, {
    additions: [{ constraint, dimensionId: sequencer.nextDimensionId() }],
    message: "Angle dimension added",
  });
}

// === addLineDimensions ======================================================

export type AddLineDimensionsPayload = CommandPayload<"addLineDimensions">;

/**
 * Batch-add linear dimensions to entire lines. For each `{ lineId, mode }`
 * pair, builds a dimensional constraint between the line's `start` and `end`
 * nodes with the initial value measured from current geometry. Skips ids that
 * don't resolve to a line.
 *
 * This command handler owns the persisted line-dimension batch behavior.
 */
export function applyAddLineDimensions(
  document: ShapeDocument,
  payload: AddLineDimensionsPayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const additions: ReadonlyArray<{
    constraint: DimensionalSketchConstraint;
    dimensionId: ReturnType<IdSequencer["nextDimensionId"]>;
  }> = payload.dimensions.flatMap(({ lineId, mode }) => {
    const entity = getEntity(document.sketch, lineId);
    if (!entity || entity.kind !== "line") return [];
    const resolved = resolveEntity(document.sketch, entity);
    if (resolved.kind !== "line") return [];

    const constraint = linearDimensionConstraint(
      sequencer.nextConstraintId(),
      mode,
      [
        { kind: "point", pointId: entity.startPointId },
        { kind: "point", pointId: entity.endPointId },
      ],
      linearDimensionValue(resolved.start, resolved.end, mode),
      payload.role,
    );
    return [{ constraint, dimensionId: sequencer.nextDimensionId() }];
  });

  if (additions.length === 0) {
    return rejectedCommandOutcome("Select a line");
  }

  return applyAddDimensions(document, {
    additions,
    ...(payload.message !== undefined ? { message: payload.message } : {}),
  });
}

// === addRadialDimension =====================================================

export type AddRadialDimensionPayload = CommandPayload<"addRadialDimension">;

export function applyAddRadialDimension(
  document: ShapeDocument,
  payload: AddRadialDimensionPayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const entity = getEntity(document.sketch, payload.entityId);
  if (!entity) {
    return rejectedCommandOutcome("Dimension target is missing");
  }
  if (!isRoundEntity(entity)) {
    return rejectedCommandOutcome("Radius dimensions support Circle and Arc geometry");
  }

  const constraint = radialDimensionConstraint(document, entity, sequencer, payload.role);

  return applyAddDimensions(document, {
    additions: [{ constraint, dimensionId: sequencer.nextDimensionId() }],
  });
}

// === helpers ================================================================

function refKey(ref: PointSelectionRef) {
  return ref.pointId;
}

function pointForRef(document: ShapeDocument, ref: PointSelectionRef) {
  return getPoint(document.sketch, ref.pointId) ?? null;
}

function linearDimensionValue(first: SketchPoint, second: SketchPoint, mode: LinearDimensionMode) {
  if (mode === "horizontal") return Math.abs(second.x - first.x);
  if (mode === "vertical") return Math.abs(second.y - first.y);
  return distance(first, second);
}

function linearDimensionConstraint(
  id: DimensionalSketchConstraint["id"],
  mode: LinearDimensionMode,
  targets: [PointConstraintTarget, PointConstraintTarget],
  value: number,
  role: "driving" | "reference" | "reference-if-redundant",
): DimensionalSketchConstraint {
  const type =
    mode === "aligned"
      ? "distance"
      : mode === "horizontal"
        ? "horizontalDistance"
        : "verticalDistance";
  if (role === "reference") return { id, mode: "reference", targets, type };
  if (mode === "aligned") {
    return { id, mode: "driving", targets, type: "distance", value };
  }
  if (mode === "horizontal") {
    return { id, mode: "driving", targets, type: "horizontalDistance", value };
  }
  return { id, mode: "driving", targets, type: "verticalDistance", value };
}

function isRoundEntity(entity: SketchEntity): entity is RoundEntity {
  return entity.kind === "circle" || entity.kind === "arc";
}

function radialDimensionTargets(entity: RoundEntity): [EntityConstraintTarget] {
  return [{ kind: "entity", entityId: entity.id }];
}

function radialDimensionConstraint(
  document: ShapeDocument,
  entity: RoundEntity,
  sequencer: IdSequencer,
  role: "driving" | "reference" | "reference-if-redundant",
): DimensionalSketchConstraint {
  const id = sequencer.nextConstraintId();
  const targets = radialDimensionTargets(entity);
  if (entity.kind === "arc") {
    if (role === "reference") return { id, mode: "reference", targets, type: "radius" };
    return {
      id,
      mode: "driving",
      targets,
      type: "radius",
      value: radialDimensionValue(document, entity, "radius"),
    };
  }
  if (role === "reference") return { id, mode: "reference", targets, type: "diameter" };
  return {
    id,
    mode: "driving",
    targets,
    type: "diameter",
    value: radialDimensionValue(document, entity, "diameter"),
  };
}

function radialDimensionValue(
  document: ShapeDocument,
  entity: RoundEntity,
  mode: RadialDimensionMode,
): number {
  const resolved = resolveEntity(document.sketch, entity);
  const radius = resolved.kind === "circle" || resolved.kind === "arc" ? resolved.radius : 0;
  return mode === "diameter" ? radius * 2 : radius;
}
