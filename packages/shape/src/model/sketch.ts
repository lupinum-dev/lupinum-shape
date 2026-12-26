import { mapRegionArea } from "./region";
import { dimensionModeFromConstraint, getDimensionConstraint } from "../constraints/dimensions";
import { entityCenter, includedLineAngle } from "../geometry/transforms";
import { distance } from "../geometry/vector";
import { getNodePoint } from "../geometry/nodes";
import type {
  ConstraintTarget,
  DimensionalSketchConstraint,
  EntityConstraintTarget,
  NodeConstraintTarget,
  PointConstraintTarget,
  SketchConstraint,
} from "./constraint";
import type { SketchDimension } from "./dimension";
import { entityPointIds, type EntityBase, type SketchEntity } from "./entity";
import type { ConstraintId, DimensionId, EntityId } from "./ids";
import type { PointId } from "./ids";
import type { SketchPointRecord } from "./point";
import type { SketchRegion } from "./region";
import type { SketchStateSchema } from "../schema/shapeDocument";
import { resolveEntity } from "./resolveEntity";

export type SketchState = SketchStateSchema;

export function cloneSketchState(sketch: SketchState): SketchState {
  return {
    ...(sketch.parameters !== undefined
      ? { parameters: sketch.parameters.map((parameter) => ({ ...parameter })) }
      : {}),
    ...(sketch.strokes !== undefined
      ? {
          strokes: sketch.strokes.map((stroke) => ({
            ...stroke,
            paint:
              typeof stroke.paint === "string"
                ? stroke.paint
                : { ...stroke.paint, stops: stroke.paint.stops.map((stop) => ({ ...stop })) },
          })),
        }
      : {}),
    ...(sketch.annotations === undefined
      ? {}
      : {
          annotations: sketch.annotations.map((annotation) => ({
            ...annotation,
            at: { ...annotation.at },
          })),
        }),
    points: sketch.points.map(cloneSketchPointRecord),
    constraints: sketch.constraints.map(cloneSketchConstraint),
    dimensions: sketch.dimensions.map(cloneSketchDimension),
    entities: sketch.entities.map(cloneSketchEntity),
    regions: sketch.regions.map(cloneSketchRegion),
  };
}

export function cloneSketchRegion(region: SketchRegion): SketchRegion {
  return {
    ...region,
    ...mapRegionArea(region.area, (seed) => ({ ...seed })),
    holeSeedEntityIds: [...region.holeSeedEntityIds],
  };
}

export function cloneSketchEntity(entity: SketchEntity): SketchEntity {
  const base = cloneEntityBase(entity);

  switch (entity.kind) {
    case "line":
      return {
        ...base,
        endPointId: entity.endPointId,
        kind: "line",
        ...(entity.infinite ? { infinite: entity.infinite } : {}),
        startPointId: entity.startPointId,
      };
    case "circle":
      return {
        ...base,
        centerPointId: entity.centerPointId,
        kind: "circle",
        radius: entity.radius,
      };
    case "ellipse":
      return {
        ...base,
        centerPointId: entity.centerPointId,
        kind: "ellipse",
        radiusX: entity.radiusX,
        radiusY: entity.radiusY,
      };
    case "arc":
      return {
        ...base,
        centerPointId: entity.centerPointId,
        endPointId: entity.endPointId,
        kind: "arc",
        startPointId: entity.startPointId,
        sweepDirection: entity.sweepDirection,
      };
    case "bezier":
      return {
        ...base,
        control1PointId: entity.control1PointId,
        control2PointId: entity.control2PointId,
        endPointId: entity.endPointId,
        kind: "bezier",
        startPointId: entity.startPointId,
      };
  }
}

export function cloneSketchPointRecord(point: SketchPointRecord): SketchPointRecord {
  return {
    id: point.id,
    ...(point.corner !== undefined ? { corner: { ...point.corner } } : {}),
    ...(point.locked !== undefined ? { locked: point.locked } : {}),
    x: point.x,
    y: point.y,
  };
}

function cloneEntityBase(entity: SketchEntity): EntityBase {
  return {
    id: entity.id,
    construction: entity.construction,
    ...(entity.appearance !== undefined ? { appearance: { ...entity.appearance } } : {}),
    ...(entity.exportRole !== undefined ? { exportRole: entity.exportRole } : {}),
    ...(entity.hidden !== undefined ? { hidden: entity.hidden } : {}),
    ...(entity.label !== undefined ? { label: entity.label } : {}),
    ...(entity.locked !== undefined ? { locked: entity.locked } : {}),
  };
}

export function cloneSketchConstraint(constraint: SketchConstraint): SketchConstraint {
  switch (constraint.type) {
    case "horizontal":
    case "vertical":
    case "fixed":
    case "radius":
    case "diameter":
      return { ...constraint, targets: [cloneEntityTarget(constraint.targets[0])] };
    case "parallel":
    case "perpendicular":
    case "equal":
    case "angle":
      return {
        ...constraint,
        targets: [
          cloneEntityTarget(constraint.targets[0]),
          cloneEntityTarget(constraint.targets[1]),
        ],
      };
    case "pointLineDistance":
      return {
        ...constraint,
        targets: [
          clonePointTarget(constraint.targets[0]),
          cloneEntityTarget(constraint.targets[1]),
        ],
      };
    case "rotational":
      return { ...constraint, points: [...constraint.points] };
    case "symmetric":
      return {
        ...constraint,
        points: [...constraint.points],
        axis: cloneEntityTarget(constraint.axis),
      };
    case "mirror":
      return {
        axis: cloneEntityTarget(constraint.axis),
        counterparts: [
          cloneEntityTarget(constraint.counterparts[0]),
          cloneEntityTarget(constraint.counterparts[1]),
        ],
        id: constraint.id,
        type: "mirror",
      };
    case "alignHorizontal":
    case "alignVertical":
    case "coincident":
    case "distance":
    case "horizontalDistance":
    case "verticalDistance":
      return {
        ...constraint,
        targets: [clonePointTarget(constraint.targets[0]), clonePointTarget(constraint.targets[1])],
      };
    case "smooth":
    case "tangent":
      return {
        ...constraint,
        targets: [cloneNodeTarget(constraint.targets[0]), cloneNodeTarget(constraint.targets[1])],
      };
    case "concentric":
      return { ...constraint, targets: constraint.targets.map(cloneEntityTarget) };
  }
}

function cloneEntityTarget(target: EntityConstraintTarget): EntityConstraintTarget {
  return { entityId: target.entityId, kind: "entity" };
}

function clonePointTarget(target: PointConstraintTarget): PointConstraintTarget {
  return { kind: "point", pointId: target.pointId };
}

function cloneNodeTarget(target: NodeConstraintTarget): NodeConstraintTarget {
  return { entityId: target.entityId, kind: "node", node: target.node };
}

export function cloneSketchDimension(dimension: SketchDimension): SketchDimension {
  return {
    ...(dimension.sheet ? { sheet: { ...dimension.sheet } } : {}),
    constraintId: dimension.constraintId,
    id: dimension.id,
    ...(dimension.name === undefined ? {} : { name: dimension.name }),
    ...(dimension.expression === undefined ? {} : { expression: dimension.expression }),
  };
}

export function getEntity<State extends SketchState>(
  state: State,
  entityId: EntityId,
): State["entities"][number] | undefined {
  return state.entities.find((entity) => entity.id === entityId);
}

export function getPoint<State extends SketchState>(
  state: State,
  pointId: PointId,
): State["points"][number] | undefined {
  return state.points.find((point) => point.id === pointId);
}
export function getRegion<State extends SketchState>(
  state: State,
  regionId: import("./ids").RegionId,
) {
  return state.regions.find((region) => region.id === regionId);
}

export function isPointLocked(state: SketchState, pointId: PointId): boolean {
  return getPoint(state, pointId)?.locked === true;
}

export function getDimension<State extends SketchState>(
  state: State,
  dimensionId: DimensionId,
): State["dimensions"][number] | undefined {
  return state.dimensions.find((dimension) => dimension.id === dimensionId);
}

export function getConstraint<State extends SketchState>(
  state: State,
  constraintId: ConstraintId,
): State["constraints"][number] | undefined {
  return state.constraints.find((constraint) => constraint.id === constraintId);
}

export function dimensionEntityIds(state: SketchState, dimension: SketchDimension) {
  const constraint = getDimensionConstraint(state, dimension);
  return constraint
    ? [...new Set(constraint.targets.flatMap((target) => targetEntityIds(state, target)))]
    : [];
}

export function targetEntityIds(state: SketchState, target: ConstraintTarget): EntityId[] {
  if (target.kind !== "point") return [target.entityId];
  return state.entities
    .filter((entity) => entityPointIds(entity).includes(target.pointId))
    .map((entity) => entity.id);
}

export function targetReferencesEntity(
  state: SketchState,
  target: ConstraintTarget,
  entityId: EntityId,
): boolean {
  return targetEntityIds(state, target).includes(entityId);
}

export function dimensionMode(state: SketchState, dimension: SketchDimension) {
  const constraint = getDimensionConstraint(state, dimension);
  if (!constraint) {
    return null;
  }
  return dimensionModeFromConstraint(constraint);
}

export function dimensionValue(state: SketchState, dimension: SketchDimension) {
  const constraint = getDimensionConstraint(state, dimension);
  return constraint ? measureDimensionConstraint(state, constraint) : null;
}

export function measureDimensionConstraint(
  state: SketchState,
  constraint: DimensionalSketchConstraint,
) {
  if (constraint.type === "pointLineDistance") {
    const point = getPoint(state, constraint.targets[0].pointId);
    const entity = getEntity(state, constraint.targets[1].entityId);
    if (!point || entity?.kind !== "line") return null;
    const line = resolveEntity(state, entity);
    if (line.kind !== "line") return null;
    const dx = line.end.x - line.start.x;
    const dy = line.end.y - line.start.y;
    const length = Math.hypot(dx, dy);
    return length > 0
      ? Math.abs(dx * (point.y - line.start.y) - dy * (point.x - line.start.x)) / length
      : null;
  }

  if (constraint.type === "angle") {
    const [firstTarget, secondTarget] = constraint.targets;
    const first =
      firstTarget?.kind === "entity" ? getEntity(state, firstTarget.entityId) : undefined;
    const second =
      secondTarget?.kind === "entity" ? getEntity(state, secondTarget.entityId) : undefined;

    if (!first || !second || first.kind !== "line" || second.kind !== "line") {
      return null;
    }

    const firstLine = resolveEntity(state, first);
    const secondLine = resolveEntity(state, second);
    if (firstLine.kind !== "line" || secondLine.kind !== "line") {
      return null;
    }

    return includedLineAngle(firstLine, secondLine);
  }

  if (
    constraint.type === "distance" ||
    constraint.type === "horizontalDistance" ||
    constraint.type === "verticalDistance"
  ) {
    const [firstTarget, secondTarget] = constraint.targets;
    const first = firstTarget ? targetPoint(state, firstTarget) : null;
    const second = secondTarget ? targetPoint(state, secondTarget) : null;

    if (!first || !second) {
      return null;
    }

    if (constraint.type === "horizontalDistance") {
      return Math.abs(second.x - first.x);
    }

    if (constraint.type === "verticalDistance") {
      return Math.abs(second.y - first.y);
    }

    return distance(first, second);
  }

  const target = constraint.targets[0];
  const entity = target && target.kind !== "point" ? getEntity(state, target.entityId) : undefined;

  if (!entity || (entity.kind !== "circle" && entity.kind !== "ellipse" && entity.kind !== "arc")) {
    return null;
  }

  if (entity.kind === "ellipse") {
    const size = Math.max(entity.radiusX, entity.radiusY);
    return constraint.type === "diameter" ? size * 2 : size;
  }

  const resolved = resolveEntity(state, entity);
  const radius = resolved.kind === "circle" || resolved.kind === "arc" ? resolved.radius : 0;
  return constraint.type === "diameter" ? radius * 2 : radius;
}

function targetPoint(state: SketchState, target: ConstraintTarget) {
  if (target.kind === "point") return getPoint(state, target.pointId) ?? null;
  const entity = getEntity(state, target.entityId);
  if (!entity) {
    return null;
  }
  if (target.kind === "node") {
    return getNodePoint(resolveEntity(state, entity), target.node);
  }
  return entityCenter(resolveEntity(state, entity));
}
