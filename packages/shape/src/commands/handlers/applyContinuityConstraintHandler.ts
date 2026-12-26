import { constraintKey } from "../../constraints/geometricConstraints";
import type { ShapeDocument } from "../../model/shapeDocument";
import type {
  ConstraintTarget,
  NodeConstraintTarget,
  PointConstraintTarget,
  SketchConstraint,
} from "../../model/constraint";
import type { BezierEntity, SketchEntity } from "../../model/entity";
import type { SketchPoint } from "../../model/point";
import type { SketchPointRecord } from "../../model/point";
import type { EntityNodeRef } from "../../model/selection";
import { pointIdForEntityNode } from "../../model/entity";
import { getEntity, getPoint, type SketchState } from "../../model/sketch";
import { getNodePoint } from "../../geometry/nodes";
import { resolveEntity } from "../../model/resolveEntity";
import { modelGeometryDegeneracyTolerance } from "../../geometry/numericPolicy";
import {
  continuityEndpointGeometry,
  continuityPairSupported,
} from "../../constraints/continuityDiagnostics";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import type { DomainPatch } from "../../transactions/domainPatch";
import {
  currentEntityTargets,
  currentPointTargets,
  planSolverGoals,
  pointTargets,
} from "../solverGoalPlanning";
import { dot, scale } from "../../geometry/vector";

export type ApplyContinuityConstraintPayload = CommandPayload<"applyContinuityConstraint">;

export function applyContinuityConstraint(
  document: ShapeDocument,
  payload: ApplyContinuityConstraintPayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const label = payload.continuity === "tangent" ? "Tangent" : "Smooth";
  const firstTarget = nodeTarget(payload.first);
  const secondTarget = nodeTarget(payload.second);

  if (
    constraintKey(payload.continuity, [firstTarget]) ===
    constraintKey(payload.continuity, [secondTarget])
  ) {
    return rejectedCommandOutcome(`${label} needs a different endpoint`);
  }

  if (hasGeometricConstraint(document.sketch, payload.continuity, [firstTarget, secondTarget])) {
    return rejectedCommandOutcome(`${label} constraint already applied`);
  }

  if (!continuityPairSupported(document.sketch, firstTarget, secondTarget, payload.continuity))
    return rejectedCommandOutcome(
      payload.continuity === "tangent"
        ? "Tangent needs two different endpoints with at least one Arc or Bezier"
        : "Smooth (G2) needs opposite endpoints and at least one Bezier",
    );

  const firstEntity = getEntity(document.sketch, payload.first.entityId);
  const secondEntity = getEntity(document.sketch, payload.second.entityId);
  const firstPoint = firstEntity
    ? getNodePoint(resolveEntity(document.sketch, firstEntity), payload.first.node)
    : null;
  const secondPoint = secondEntity
    ? getNodePoint(resolveEntity(document.sketch, secondEntity), payload.second.node)
    : null;
  const secondPointId = secondEntity
    ? pointIdForEntityNode(secondEntity, payload.second.node)
    : null;
  const firstPointId = firstEntity ? pointIdForEntityNode(firstEntity, payload.first.node) : null;

  if (!firstPoint || !secondPoint || firstPointId === null || secondPointId === null) {
    return rejectedCommandOutcome("Endpoint target is missing");
  }

  const contactCandidate: SketchState = {
    ...document.sketch,
    points: document.sketch.points.map((point) =>
      point.id === secondPointId ? { id: point.id, x: firstPoint.x, y: firstPoint.y } : point,
    ),
  };
  const alignment = alignInitialTangent(
    contactCandidate,
    payload.first,
    payload.second,
    payload.continuity === "tangent",
  );
  if (alignment.status === "unsupported") {
    return rejectedCommandOutcome(`${label} target is unsupported`);
  }

  const constraintPatches: DomainPatch[] = [];
  const coincidentConstraint =
    firstPointId === secondPointId
      ? null
      : createPointConstraintIfMissing(
          document.sketch,
          [
            { kind: "point", pointId: firstPointId },
            { kind: "point", pointId: secondPointId },
          ],
          sequencer,
        );
  if (coincidentConstraint) {
    constraintPatches.push({ constraint: coincidentConstraint, kind: "constraintAdd" });
  }

  const continuityConstraint = createNodeConstraintIfMissing(
    document.sketch,
    payload.continuity,
    [firstTarget, secondTarget],
    sequencer,
  );
  if (continuityConstraint) {
    constraintPatches.push({ constraint: continuityConstraint, kind: "constraintAdd" });
  }
  const addedConstraints = constraintPatches.flatMap((patch) =>
    patch.kind === "constraintAdd" ? [patch.constraint] : [],
  );
  const nextSketch = {
    ...document.sketch,
    constraints: [...document.sketch.constraints, ...addedConstraints],
  };
  const requestedTargets = [
    ...currentEntityTargets(document.sketch, payload.first.entityId),
    ...currentPointTargets(document.sketch, firstPointId),
    ...pointTargets(secondPointId, firstPoint),
    ...(alignment.status === "updated" ? pointTargets(alignment.after.id, alignment.after) : []),
  ];
  const goals = planSolverGoals(
    document.sketch,
    `continuity:${continuityConstraint?.id}`,
    requestedTargets,
  );
  if (!goals.ok)
    return {
      diagnostics: goals.diagnostics,
      message: goals.diagnostics[0]?.message ?? `${label} constraint rejected`,
      ok: false,
      patches: [],
    };

  return {
    patches: constraintPatches,
    nextDocument: { ...document, sketch: nextSketch },
    diagnostics: [],
    ok: true,
    message: `${label} constraint applied`,
    solverGoals: goals.goals,
  };
}

function nodeTarget(node: EntityNodeRef): NodeConstraintTarget {
  return { kind: "node", entityId: node.entityId, node: node.node };
}

function hasGeometricConstraint(
  state: SketchState,
  type: "coincident" | "smooth" | "tangent",
  targets: readonly ConstraintTarget[],
) {
  const key = constraintKey(type, [...targets]);
  return state.constraints.some(
    (constraint) =>
      !("value" in constraint) &&
      constraint.type === type &&
      constraintKey(type, constraint.targets) === key,
  );
}

function createPointConstraintIfMissing(
  state: SketchState,
  targets: [PointConstraintTarget, PointConstraintTarget],
  sequencer: IdSequencer,
): SketchConstraint | null {
  if (hasGeometricConstraint(state, "coincident", targets)) {
    return null;
  }
  return {
    id: sequencer.nextConstraintId(),
    type: "coincident",
    targets: [
      { kind: "point", pointId: targets[0].pointId },
      { kind: "point", pointId: targets[1].pointId },
    ],
  };
}

function createNodeConstraintIfMissing(
  state: SketchState,
  type: "smooth" | "tangent",
  targets: [NodeConstraintTarget, NodeConstraintTarget],
  sequencer: IdSequencer,
): SketchConstraint | null {
  if (hasGeometricConstraint(state, type, targets)) {
    return null;
  }
  const clonedTargets: [NodeConstraintTarget, NodeConstraintTarget] = [
    { entityId: targets[0].entityId, kind: "node", node: targets[0].node },
    { entityId: targets[1].entityId, kind: "node", node: targets[1].node },
  ];
  return type === "smooth"
    ? { id: sequencer.nextConstraintId(), targets: clonedTargets, type: "smooth" }
    : { id: sequencer.nextConstraintId(), targets: clonedTargets, type: "tangent" };
}

function isEndpointNode(node: EntityNodeRef) {
  return (
    node.node === "start" ||
    node.node === "end" ||
    node.node === "arcStart" ||
    node.node === "arcEnd"
  );
}

function alignInitialTangent(
  state: SketchState,
  first: EntityNodeRef,
  second: EntityNodeRef,
  allowFlip: boolean,
):
  | { readonly status: "unchanged" | "unsupported" }
  | {
      readonly before: SketchPointRecord;
      readonly status: "updated";
      readonly after: SketchPointRecord;
    } {
  const firstDirection = endpointDirection(state, first);
  const secondDirection = endpointDirection(state, second);

  if (!firstDirection || !secondDirection) {
    return { status: "unsupported" };
  }

  const secondEntity = alignBezierEndpoint(state, second, firstDirection, allowFlip);
  if (secondEntity) {
    return { before: secondEntity.before, after: secondEntity.after, status: "updated" };
  }

  const firstEntity = alignBezierEndpoint(state, first, secondDirection, allowFlip);
  if (firstEntity) {
    return { before: firstEntity.before, after: firstEntity.after, status: "updated" };
  }
  return { status: "unchanged" };
}

function alignBezierEndpoint(
  state: SketchState,
  node: EntityNodeRef,
  derivativeDirection: SketchPoint,
  allowFlip: boolean,
): { readonly before: SketchPointRecord; readonly after: SketchPointRecord } | null {
  const entity = getEntity(state, node.entityId);

  if (!isBezierEndpointEntity(entity) || !isEndpointNode(node)) {
    return null;
  }

  const resolved = resolveEntity(state, entity);
  if (resolved.kind !== "bezier") return null;
  const anchor = node.node === "start" ? resolved.start : resolved.end;
  const current = node.node === "start" ? resolved.control1 : resolved.control2;
  const length = Math.max(Math.hypot(anchor.x - current.x, anchor.y - current.y), 1);
  const baseDirection =
    node.node === "start" ? derivativeDirection : scale(derivativeDirection, -1);
  const currentDirection = normalizePoint({
    x: current.x - anchor.x,
    y: current.y - anchor.y,
  });
  const direction =
    allowFlip && currentDirection && dot(currentDirection, baseDirection) < 0
      ? scale(baseDirection, -1)
      : baseDirection;
  const control = {
    x: anchor.x + direction.x * length,
    y: anchor.y + direction.y * length,
  };

  const pointId = node.node === "start" ? entity.control1PointId : entity.control2PointId;
  const before = getPoint(state, pointId);
  if (!before) return null;
  return { after: { id: pointId, ...control }, before };
}

function endpointDirection(state: SketchState, node: EntityNodeRef) {
  return continuityEndpointGeometry(state, nodeTarget(node))?.direction ?? null;
}

function isBezierEndpointEntity(entity: SketchEntity | undefined): entity is BezierEntity {
  return entity?.kind === "bezier";
}

function normalizePoint(point: SketchPoint) {
  const length = Math.hypot(point.x, point.y);

  if (length <= modelGeometryDegeneracyTolerance) {
    return null;
  }

  return { x: point.x / length, y: point.y / length };
}
