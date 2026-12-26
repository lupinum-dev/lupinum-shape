import type {
  ResolvedArcEntity,
  ResolvedBezierEntity,
  ResolvedCircleEntity,
  ResolvedEllipseEntity,
  ResolvedLineEntity,
  ResolvedSketchEntity,
  SketchEntity,
  NodeKind,
} from "../model/entity";
import { pointIdForEntityNode } from "../model/entity";
import type { EntityId, PointId } from "../model/ids";
import { unsafeBrandPointId } from "../model/ids";
import type { MutableSketchState } from "../model/mutableSketch";
import type { SketchPointRecord } from "../model/point";
import { getResolvedEntity } from "../model/resolveEntity";
import { resolveEntities } from "../model/resolveEntity";
import type { SketchState } from "../model/sketch";
import type { SelectionRef } from "../model/selection";
import { isHandleKind } from "../model/selection";
import { pointAtAngle } from "../geometry/transforms";

type FixtureResolvedArcEntity = Omit<
  ResolvedArcEntity,
  "centerPointId" | "end" | "endPointId" | "start" | "startPointId" | "sweepDirection"
>;

export type FixtureResolvedSketchEntity =
  | Omit<ResolvedLineEntity, "endPointId" | "startPointId">
  | Omit<ResolvedCircleEntity, "centerPointId">
  | Omit<ResolvedEllipseEntity, "centerPointId">
  | FixtureResolvedArcEntity
  | Omit<
      ResolvedBezierEntity,
      "control1PointId" | "control2PointId" | "endPointId" | "startPointId"
    >;

export type FixtureResolvedLineEntity = Extract<FixtureResolvedSketchEntity, { kind: "line" }>;
export type FixtureResolvedCircleEntity = Extract<FixtureResolvedSketchEntity, { kind: "circle" }>;

type SketchFixtureInput = Omit<MutableSketchState, "entities" | "points" | "regions"> & {
  readonly entities: readonly FixtureResolvedSketchEntity[];
  readonly regions?: MutableSketchState["regions"];
  readonly weldByCoordinate?: boolean;
};

/**
 * Test-only bridge from readable coordinate fixtures to the durable v2 point
 * model. Each entity node gets its own point record; tests that exercise welds
 * must construct their shared point ids explicitly.
 */
export function sketchFixture(input: SketchFixtureInput): MutableSketchState {
  const points: SketchPointRecord[] = [];
  const welds = input.weldByCoordinate ? new Map<string, PointId>() : undefined;
  const entities = input.entities.map((entity, index) =>
    durableEntity(entity, index, points, welds),
  );
  return {
    constraints: [...input.constraints],
    dimensions: [...input.dimensions],
    entities,
    points,
    regions: input.regions ?? [],
  };
}

export function resolvedFixture(entity: FixtureResolvedSketchEntity): ResolvedSketchEntity {
  const state = sketchFixture({ constraints: [], dimensions: [], entities: [entity] });
  const resolved = resolveEntities(state)[0];
  if (!resolved) throw new Error(`Fixture entity ${entity.id} did not resolve`);
  return resolved;
}

export function resolvedFixtureEntity<Kind extends ResolvedSketchEntity["kind"]>(
  state: SketchState,
  entityId: EntityId,
  kind: Kind,
): Extract<ResolvedSketchEntity, { kind: Kind }> {
  const entity = getResolvedEntity(state, entityId);
  if (!entity || entity.kind !== kind) {
    throw new Error(`Expected ${kind} fixture entity ${entityId}`);
  }
  return entity as Extract<ResolvedSketchEntity, { kind: Kind }>;
}

export function selectionForFixtureNode(
  state: SketchState,
  entityId: EntityId,
  node: NodeKind,
): SelectionRef {
  const entity = state.entities.find((candidate) => candidate.id === entityId);
  if (!entity) throw new Error(`Missing fixture entity ${entityId}`);
  const pointId = pointIdForEntityNode(entity, node);
  if (pointId !== null) return { kind: "point", pointId };
  if (isHandleKind(node)) return { kind: "handle", entityId, handle: node };
  throw new Error(`Fixture entity ${entityId} has no selectable ${node}`);
}

export function pointIdForFixtureNode(
  state: SketchState,
  entityId: EntityId,
  node: NodeKind,
): PointId {
  const entity = state.entities.find((candidate) => candidate.id === entityId);
  if (!entity) throw new Error(`Missing fixture entity ${entityId}`);
  const pointId = pointIdForEntityNode(entity, node);
  if (pointId === null) throw new Error(`Fixture entity ${entityId} has no point-backed ${node}`);
  return pointId;
}

export function appendFixtureEntity(
  state: MutableSketchState,
  entity: FixtureResolvedSketchEntity,
): SketchEntity {
  const durable = durableEntity(entity, state.entities.length, state.points);
  state.entities.push(durable);
  return durable;
}

export function setFixturePoint(
  state: MutableSketchState,
  entityId: EntityId,
  role: "center" | "control1" | "control2" | "end" | "start",
  position: { readonly x: number; readonly y: number },
): void {
  const entity = state.entities.find((candidate) => candidate.id === entityId);
  if (!entity) throw new Error(`Missing fixture entity ${entityId}`);
  const pointId =
    role === "center" &&
    (entity.kind === "circle" || entity.kind === "ellipse" || entity.kind === "arc")
      ? entity.centerPointId
      : role === "start" &&
          (entity.kind === "line" || entity.kind === "bezier" || entity.kind === "arc")
        ? entity.startPointId
        : role === "end" &&
            (entity.kind === "line" || entity.kind === "bezier" || entity.kind === "arc")
          ? entity.endPointId
          : role === "control1" && entity.kind === "bezier"
            ? entity.control1PointId
            : role === "control2" && entity.kind === "bezier"
              ? entity.control2PointId
              : undefined;
  if (!pointId) throw new Error(`Fixture entity ${entityId} has no ${role} point`);
  const index = state.points.findIndex((point) => point.id === pointId);
  if (index === -1) throw new Error(`Missing fixture point ${pointId}`);
  state.points[index] = { id: pointId, x: position.x, y: position.y };
}

function durableEntity(
  entity: FixtureResolvedSketchEntity,
  index: number,
  points: SketchPointRecord[],
  welds?: Map<string, PointId>,
): SketchEntity {
  const base = {
    id: entity.id,
    construction: entity.construction,
    ...(entity.appearance !== undefined ? { appearance: { ...entity.appearance } } : {}),
    ...(entity.exportRole !== undefined ? { exportRole: entity.exportRole } : {}),
    ...(entity.hidden !== undefined ? { hidden: entity.hidden } : {}),
    ...(entity.label !== undefined ? { label: entity.label } : {}),
    ...(entity.locked !== undefined ? { locked: entity.locked } : {}),
  };
  const point = (role: string, position: { readonly x: number; readonly y: number }) => {
    const coordinateKey = `${position.x}:${position.y}`;
    const welded = welds?.get(coordinateKey);
    if (welded) return welded;
    const id = unsafeBrandPointId(`${entity.id}:${index}:${role}`);
    points.push({ id, x: position.x, y: position.y });
    welds?.set(coordinateKey, id);
    return id;
  };

  switch (entity.kind) {
    case "line":
      return {
        ...base,
        kind: "line",
        ...(entity.infinite ? { infinite: entity.infinite } : {}),
        startPointId: point("start", entity.start),
        endPointId: point("end", entity.end),
      };
    case "circle":
      return {
        ...base,
        kind: "circle",
        centerPointId: point("center", entity.center),
        radius: entity.radius,
      };
    case "ellipse":
      return {
        ...base,
        kind: "ellipse",
        centerPointId: point("center", entity.center),
        radiusX: entity.radiusX,
        radiusY: entity.radiusY,
      };
    case "arc": {
      const start = pointAtAngle(entity.center, entity.radius, entity.startAngle);
      const end = pointAtAngle(entity.center, entity.radius, entity.endAngle);
      return {
        ...base,
        kind: "arc",
        centerPointId: point("center", entity.center),
        startPointId: point("start", start),
        endPointId: point("end", end),
        sweepDirection: entity.endAngle - entity.startAngle < 0 ? "negative" : "positive",
      };
    }
    case "bezier":
      return {
        ...base,
        kind: "bezier",
        startPointId: point("start", entity.start),
        control1PointId: point("control1", entity.control1),
        control2PointId: point("control2", entity.control2),
        endPointId: point("end", entity.end),
      };
  }
}
