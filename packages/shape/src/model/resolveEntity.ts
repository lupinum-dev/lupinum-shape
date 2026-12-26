import type { EntityBase, ResolvedSketchEntity, SketchEntity } from "./entity";
import type { SketchState } from "./sketch";
import type { EntityId, PointId } from "./ids";
import type { SketchPoint, SketchPointRecord } from "./point";

export function resolveEntity(state: SketchState, entity: SketchEntity): ResolvedSketchEntity {
  return resolveEntityFromPointIndex(
    new Map(state.points.map((point) => [point.id, point])),
    entity,
  );
}

function resolveEntityFromPointIndex(
  pointsById: ReadonlyMap<PointId, SketchPointRecord>,
  entity: SketchEntity,
): ResolvedSketchEntity {
  const base = entityBase(entity);

  switch (entity.kind) {
    case "line":
      return {
        ...base,
        kind: "line",
        ...(entity.infinite ? { infinite: entity.infinite } : {}),
        startPointId: entity.startPointId,
        endPointId: entity.endPointId,
        start: requirePoint(pointsById, entity.startPointId),
        end: requirePoint(pointsById, entity.endPointId),
      };
    case "circle":
      return {
        ...base,
        kind: "circle",
        centerPointId: entity.centerPointId,
        center: requirePoint(pointsById, entity.centerPointId),
        radius: entity.radius,
      };
    case "ellipse":
      return {
        ...base,
        kind: "ellipse",
        centerPointId: entity.centerPointId,
        center: requirePoint(pointsById, entity.centerPointId),
        radiusX: entity.radiusX,
        radiusY: entity.radiusY,
      };
    case "arc": {
      const center = requirePoint(pointsById, entity.centerPointId);
      const start = requirePoint(pointsById, entity.startPointId);
      const end = requirePoint(pointsById, entity.endPointId);
      const startAngle = angleBetween(center, start);
      const endAngle = directedArcEndAngle(
        startAngle,
        angleBetween(center, end),
        entity.sweepDirection,
      );
      return {
        ...base,
        kind: "arc",
        centerPointId: entity.centerPointId,
        startPointId: entity.startPointId,
        endPointId: entity.endPointId,
        sweepDirection: entity.sweepDirection,
        center,
        start,
        end,
        radius: Math.hypot(start.x - center.x, start.y - center.y),
        startAngle,
        endAngle,
      };
    }
    case "bezier":
      return {
        ...base,
        kind: "bezier",
        startPointId: entity.startPointId,
        control1PointId: entity.control1PointId,
        control2PointId: entity.control2PointId,
        endPointId: entity.endPointId,
        start: requirePoint(pointsById, entity.startPointId),
        control1: requirePoint(pointsById, entity.control1PointId),
        control2: requirePoint(pointsById, entity.control2PointId),
        end: requirePoint(pointsById, entity.endPointId),
      };
  }
}

export function resolveEntities(state: SketchState): ResolvedSketchEntity[] {
  return resolveEntitySelection(state, state.entities);
}

export function resolveEntitySelection(
  state: SketchState,
  entities: readonly SketchEntity[],
): ResolvedSketchEntity[] {
  const pointsById = new Map(state.points.map((point) => [point.id, point]));
  return entities.map((entity) => resolveEntityFromPointIndex(pointsById, entity));
}

export function getResolvedEntity(
  state: SketchState,
  entityId: EntityId,
): ResolvedSketchEntity | undefined {
  const entity = state.entities.find((candidate) => candidate.id === entityId);
  return entity ? resolveEntity(state, entity) : undefined;
}

export function pointPosition(state: SketchState, pointId: PointId): SketchPoint {
  return requirePoint(new Map(state.points.map((point) => [point.id, point])), pointId);
}

function requirePoint(
  pointsById: ReadonlyMap<PointId, SketchPointRecord>,
  pointId: PointId,
): SketchPoint {
  const point = pointsById.get(pointId);
  if (!point) {
    throw new Error(`Entity references missing point ${pointId}`);
  }
  return { x: point.x, y: point.y };
}

function entityBase(entity: SketchEntity): EntityBase {
  return {
    id: entity.id,
    construction: entity.construction,
    ...(entity.appearance !== undefined ? { appearance: entity.appearance } : {}),
    ...(entity.exportRole !== undefined ? { exportRole: entity.exportRole } : {}),
    ...(entity.hidden !== undefined ? { hidden: entity.hidden } : {}),
    ...(entity.label !== undefined ? { label: entity.label } : {}),
    ...(entity.locked !== undefined ? { locked: entity.locked } : {}),
  };
}

function angleBetween(center: SketchPoint, point: SketchPoint): number {
  return Math.atan2(point.y - center.y, point.x - center.x);
}

function directedArcEndAngle(
  startAngle: number,
  endpointAngle: number,
  direction: "negative" | "positive",
): number {
  const fullTurn = Math.PI * 2;
  const positiveDelta = (((endpointAngle - startAngle) % fullTurn) + fullTurn) % fullTurn;
  if (direction === "positive") return startAngle + positiveDelta;
  return startAngle - (positiveDelta === 0 ? 0 : fullTurn - positiveDelta);
}
