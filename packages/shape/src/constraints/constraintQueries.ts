import type { SketchPoint } from "../model/point";
import type { ConstraintTarget, LinearDimensionMode } from "../model/constraint";
import { getEntity, getPoint, type SketchState } from "../model/sketch";
import { resolveEntity } from "../model/resolveEntity";
import { distance } from "../geometry/vector";
import { getNodePoint } from "../geometry/nodes";

export function targetResolves(state: SketchState, target: ConstraintTarget) {
  if (target.kind === "point") return getPoint(state, target.pointId) !== undefined;
  const entity = getEntity(state, target.entityId);

  if (!entity) {
    return false;
  }

  return (
    target.kind === "entity" || getNodePoint(resolveEntity(state, entity), target.node) !== null
  );
}

export function projectedDimensionPoint(
  anchor: SketchPoint,
  moving: SketchPoint,
  value: number,
  mode: LinearDimensionMode,
) {
  if (mode === "horizontal") {
    const direction = moving.x < anchor.x ? -1 : 1;
    return { x: anchor.x + direction * value, y: moving.y };
  }

  if (mode === "vertical") {
    const direction = moving.y < anchor.y ? -1 : 1;
    return { x: moving.x, y: anchor.y + direction * value };
  }

  const current = distance(anchor, moving);

  if (current === 0) {
    return { x: anchor.x + value, y: anchor.y };
  }

  return {
    x: anchor.x + ((moving.x - anchor.x) / current) * value,
    y: anchor.y + ((moving.y - anchor.y) / current) * value,
  };
}
