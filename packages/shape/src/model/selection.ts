import type { NodeKind } from "./entity";
import type { ConstraintId, DimensionId, EntityId, PointId } from "./ids";

export type EntitySelectionRef = {
  readonly kind: "entity";
  readonly entityId: EntityId;
};

export type PointSelectionRef = {
  readonly kind: "point";
  readonly pointId: PointId;
};

export const handleKinds = [
  "midpoint",
  "arcMid",
  "bezierMid",
  "radius",
  "radiusX",
  "radiusY",
] as const satisfies readonly NodeKind[];

export type HandleKind = (typeof handleKinds)[number];

export function isHandleKind(node: NodeKind): node is HandleKind {
  return handleKinds.some((handle) => handle === node);
}

export type HandleSelectionRef = {
  readonly kind: "handle";
  readonly entityId: EntityId;
  readonly handle: HandleKind;
};

/** Entity-local incidence used by commands that still need a curve endpoint. */
export type EntityNodeRef = {
  readonly kind: "node";
  readonly entityId: EntityId;
  readonly node: NodeKind;
};

export type DimensionSelectionRef = {
  readonly kind: "dimension";
  readonly dimensionId: DimensionId;
};

export type ConstraintSelectionRef = {
  readonly kind: "constraint";
  readonly constraintId: ConstraintId;
};

export type SelectionRef =
  | EntitySelectionRef
  | PointSelectionRef
  | HandleSelectionRef
  | DimensionSelectionRef
  | ConstraintSelectionRef;

export function selectedEntityIds(selection: readonly SelectionRef[]) {
  const ids = new Set<EntityId>();
  for (const item of selection) {
    if (item.kind === "entity" || item.kind === "handle") {
      ids.add(item.entityId);
    }
  }
  return ids;
}

export function selectionKey(selection: SelectionRef) {
  if (selection.kind === "entity") {
    return `entity:${selection.entityId}`;
  }
  if (selection.kind === "point") {
    return `point:${selection.pointId}`;
  }
  if (selection.kind === "handle") {
    return `handle:${selection.entityId}:${selection.handle}`;
  }
  if (selection.kind === "dimension") {
    return `dimension:${selection.dimensionId}`;
  }
  return `constraint:${selection.constraintId}`;
}
