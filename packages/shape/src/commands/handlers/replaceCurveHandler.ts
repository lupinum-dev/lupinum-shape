import { constraintTargets, type ConstraintTarget } from "../../model/constraint";
import { entityPointIds, pointIdForEntityNode, type SketchEntity } from "../../model/entity";
import { getPoint } from "../../model/sketch";
import type { ShapeDocument } from "../../model/shapeDocument";
import { distance } from "../../geometry/vector";
import {
  modelGeometryDegeneracyTolerance,
  modelPointsCoincide,
  modelScalarsDiffer,
} from "../../geometry/numericPolicy";
import type { DomainPatch } from "../../transactions/domainPatch";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import { sketchChanged } from "./outcomes";

export function applyReplaceCurve(
  document: ShapeDocument,
  payload: CommandPayload<"replaceCurve">,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const before = document.sketch.entities.find((entity) => entity.id === payload.entityId);
  if (!before || before.kind !== "bezier") {
    return rejectedCommandOutcome("Only a curve can be replaced");
  }
  const controls = new Set([before.control1PointId, before.control2PointId]);
  const refersToControl = (target: ConstraintTarget) => {
    if (target.kind === "point") return controls.has(target.pointId);
    if (target.kind !== "node") return false;
    const entity = document.sketch.entities.find((candidate) => candidate.id === target.entityId);
    const pointId = entity ? pointIdForEntityNode(entity, target.node) : null;
    return pointId !== null && controls.has(pointId);
  };
  for (const constraint of document.sketch.constraints) {
    const targets = constraintTargets(constraint);
    const continuity = constraint.type === "tangent" || constraint.type === "smooth";
    if (
      !targets.some(refersToControl) &&
      !(
        continuity &&
        targets.some((target) => target.kind !== "point" && target.entityId === before.id)
      )
    )
      continue;
    // Dimensions own geometry references through their underlying constraint.
    const dimension = document.sketch.dimensions.find(
      (item) => item.constraintId === constraint.id,
    );
    return rejectedCommandOutcome(
      dimension
        ? `Remove dimension ${dimension.name ?? dimension.id} (${dimension.id}) on this curve first`
        : `Remove the ${constraint.type} rule (${constraint.id}) on this curve first`,
    );
  }

  const { control1PointId, control2PointId, kind: _kind, ...base } = before;
  const patches: DomainPatch[] = [];
  let after: SketchEntity;
  if (payload.with.kind === "line") {
    after = { ...base, kind: "line" };
  } else {
    const start = getPoint(document.sketch, before.startPointId);
    const end = getPoint(document.sketch, before.endPointId);
    if (!start || !end) return rejectedCommandOutcome("Curve endpoints must exist");
    const center = payload.with.center;
    const startRadius = distance(center, start);
    const endRadius = distance(center, end);
    if (modelScalarsDiffer(startRadius, endRadius, [center, start, end])) {
      return rejectedCommandOutcome(
        `Arc endpoints must share one radius: start distance ${startRadius}, end distance ${endRadius}`,
      );
    }
    if (startRadius <= modelGeometryDegeneracyTolerance) {
      return rejectedCommandOutcome("Arc radius too small");
    }
    if (modelPointsCoincide(start, end)) {
      return rejectedCommandOutcome("Arc endpoints must be distinct; use Circle for full circles");
    }
    const centerPoint = { ...center, id: sequencer.nextPointId() };
    patches.push({ kind: "pointAdd", point: centerPoint });
    after = {
      ...base,
      kind: "arc",
      centerPointId: centerPoint.id,
      sweepDirection: payload.with.sweepDirection,
    };
  }
  patches.push({ kind: "entityReplace", entityId: before.id, before, after });
  const retainedPoints = new Set([
    ...entityPointIds(after),
    ...document.sketch.entities.filter((entity) => entity.id !== before.id).flatMap(entityPointIds),
  ]);
  for (const pointId of new Set([control1PointId, control2PointId])) {
    const point = getPoint(document.sketch, pointId);
    if (point && !retainedPoints.has(pointId)) {
      patches.push({ kind: "pointRemove", pointId, before: point });
    }
  }
  return sketchChanged(document, patches, "Curve replaced");
}
