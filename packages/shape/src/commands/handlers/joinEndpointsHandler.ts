import { modelPointsCoincide } from "../../geometry/numericPolicy";
import { isEntityLocked, pointIdForEntityNode, type SketchEntity } from "../../model/entity";
import { constraintTargets } from "../../model/constraint";
import type { PointId } from "../../model/ids";
import { getEntity, getPoint, isPointLocked } from "../../model/sketch";
import type { ShapeDocument } from "../../model/shapeDocument";
import type { DomainPatch } from "../../transactions/domainPatch";
import type { CommandHandlerOutcome, CommandPayload } from "../commandHandler";
import { rejectedCommandOutcome } from "../commandHandler";
import { sketchChanged } from "./outcomes";

export type JoinEndpointsPayload = CommandPayload<"joinEndpoints">;

type PathEntity = Extract<SketchEntity, { kind: "arc" | "bezier" | "line" }>;

export function applyJoinEndpoints(
  document: ShapeDocument,
  payload: JoinEndpointsPayload,
): CommandHandlerOutcome {
  if (payload.first.entityId === payload.second.entityId) {
    return rejectedCommandOutcome("Join requires endpoints from two different entities");
  }
  const first = endpoint(document, payload.first);
  if (!first.ok) return rejectedCommandOutcome(first.message);
  const second = endpoint(document, payload.second);
  if (!second.ok) return rejectedCommandOutcome(second.message);
  if (first.pointId === second.pointId) {
    return rejectedCommandOutcome("Endpoints are already joined");
  }
  if (isEntityLocked(first.entity) || isEntityLocked(second.entity)) {
    return rejectedCommandOutcome("Locked geometry cannot be joined");
  }
  if (
    isPointLocked(document.sketch, first.pointId) ||
    isPointLocked(document.sketch, second.pointId)
  ) {
    return rejectedCommandOutcome("Locked endpoints cannot be joined");
  }
  if (
    endpointDegree(document, first.pointId) !== 1 ||
    endpointDegree(document, second.pointId) !== 1
  ) {
    return rejectedCommandOutcome("Join requires two open endpoints");
  }
  const firstPoint = getPoint(document.sketch, first.pointId);
  const secondPoint = getPoint(document.sketch, second.pointId);
  if (!firstPoint || !secondPoint) return rejectedCommandOutcome("Join endpoint is missing");
  if (!modelPointsCoincide(firstPoint, secondPoint)) {
    return rejectedCommandOutcome("Join endpoints must coincide; move or extend them first");
  }

  const survivorPointId =
    first.pointId.localeCompare(second.pointId) <= 0 ? first.pointId : second.pointId;
  const removedPointId = survivorPointId === first.pointId ? second.pointId : first.pointId;
  const replaced = survivorPointId === first.pointId ? second : first;
  const intentIssue = pointIntentIssue(document, removedPointId);
  if (intentIssue) return rejectedCommandOutcome(intentIssue);

  const after = replaceEndpoint(replaced.entity, replaced.node, survivorPointId);
  const removedPoint = getPoint(document.sketch, removedPointId);
  if (!after || !removedPoint) return rejectedCommandOutcome("Join endpoint is unsupported");
  const patches: DomainPatch[] = [
    {
      after,
      before: replaced.entity,
      entityId: replaced.entity.id,
      kind: "entityReplace",
    },
    { before: removedPoint, kind: "pointRemove", pointId: removedPointId },
  ];
  return sketchChanged(document, patches, "Endpoints joined", {
    selection: [
      { entityId: first.entity.id, kind: "entity" },
      { entityId: second.entity.id, kind: "entity" },
    ],
  });
}

function endpoint(
  document: ShapeDocument,
  ref: JoinEndpointsPayload["first"],
):
  | {
      readonly entity: PathEntity;
      readonly node: "arcEnd" | "arcStart" | "end" | "start";
      readonly ok: true;
      readonly pointId: PointId;
    }
  | { readonly message: string; readonly ok: false } {
  const entity = getEntity(document.sketch, ref.entityId);
  if (!entity) return { message: `Entity ${ref.entityId} not found`, ok: false };
  if (entity.kind !== "line" && entity.kind !== "arc" && entity.kind !== "bezier") {
    return { message: "Join supports Line, Arc, and Bezier endpoints", ok: false };
  }
  if (!isEndpointNode(ref.node)) {
    return { message: "Join target must be an entity endpoint", ok: false };
  }
  const pointId = pointIdForEntityNode(entity, ref.node);
  if (!pointId) return { message: "Join target must be an entity endpoint", ok: false };
  return { entity, node: ref.node, ok: true, pointId };
}

function isEndpointNode(
  node: JoinEndpointsPayload["first"]["node"],
): node is "arcEnd" | "arcStart" | "end" | "start" {
  return node === "start" || node === "end" || node === "arcStart" || node === "arcEnd";
}

function endpointDegree(document: ShapeDocument, pointId: PointId) {
  return document.sketch.entities.filter(
    (entity) =>
      (entity.kind === "line" || entity.kind === "arc" || entity.kind === "bezier") &&
      endpointPointIds(entity).includes(pointId),
  ).length;
}

function endpointPointIds(entity: PathEntity): readonly PointId[] {
  return [entity.startPointId, entity.endPointId];
}

function replaceEndpoint(
  entity: PathEntity,
  node: "arcEnd" | "arcStart" | "end" | "start",
  pointId: PointId,
): PathEntity | null {
  if (entity.kind === "arc") {
    if (node === "arcStart") return { ...entity, startPointId: pointId };
    if (node === "arcEnd") return { ...entity, endPointId: pointId };
    return null;
  }
  if (node === "start") return { ...entity, startPointId: pointId };
  if (node === "end") return { ...entity, endPointId: pointId };
  return null;
}

function pointIntentIssue(document: ShapeDocument, pointId: PointId): string | null {
  const constraint = document.sketch.constraints.find((candidate) =>
    constraintTargets(candidate).some(
      (target) => target.kind === "point" && target.pointId === pointId,
    ),
  );
  if (!constraint) return null;
  const dimension = document.sketch.dimensions.find(
    (candidate) => candidate.constraintId === constraint.id,
  );
  return dimension
    ? `Dimension ${dimension.id} references the endpoint; remove it before Join`
    : `Constraint ${constraint.id} references the endpoint; remove it before Join`;
}
