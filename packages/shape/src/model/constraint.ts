import type {
  ConstraintTargetSchema,
  DimensionalSketchConstraintSchema,
  DrivingDimensionalSketchConstraintSchema,
  EntityConstraintTargetSchema,
  GeometricSketchConstraintSchema,
  NodeConstraintTargetSchema,
  PointConstraintTargetSchema,
  ReferenceDimensionalSketchConstraintSchema,
  SketchConstraintSchema,
} from "../schema/shapeDocument";

export const geometricConstraintTypes = [
  "horizontal",
  "vertical",
  "parallel",
  "perpendicular",
  "alignHorizontal",
  "alignVertical",
  "coincident",
  "concentric",
  "equal",
  "fixed",
  "mirror",
  "symmetric",
  "rotational",
  "smooth",
  "tangent",
] as const;

export type GeometricConstraintType = (typeof geometricConstraintTypes)[number];

export const dimensionalConstraintTypes = [
  "angle",
  "distance",
  "pointLineDistance",
  "horizontalDistance",
  "verticalDistance",
  "radius",
  "diameter",
] as const;

export type DimensionalConstraintType = (typeof dimensionalConstraintTypes)[number];

export type ConstraintType = GeometricConstraintType | DimensionalConstraintType;

export const linearDimensionModes = ["aligned", "horizontal", "vertical"] as const;
export type LinearDimensionMode = (typeof linearDimensionModes)[number];

export const radialDimensionModes = ["radius", "diameter"] as const;
export type RadialDimensionMode = (typeof radialDimensionModes)[number];

const dimensionalConstraintTypeSet: ReadonlySet<string> = new Set(dimensionalConstraintTypes);

export function isDimensionalConstraintType(type: string): type is DimensionalConstraintType {
  return dimensionalConstraintTypeSet.has(type);
}

export type ResolvedDimensionMode = LinearDimensionMode | RadialDimensionMode | "angle";

export type EntityConstraintTarget = EntityConstraintTargetSchema;
export type NodeConstraintTarget = NodeConstraintTargetSchema;
export type PointConstraintTarget = PointConstraintTargetSchema;
export type ConstraintTarget = ConstraintTargetSchema;
export type GeometricSketchConstraint = GeometricSketchConstraintSchema;
export type DimensionalSketchConstraint = DimensionalSketchConstraintSchema;
export type DrivingDimensionalSketchConstraint = DrivingDimensionalSketchConstraintSchema;
export type ReferenceDimensionalSketchConstraint = ReferenceDimensionalSketchConstraintSchema;
export type SketchConstraint = SketchConstraintSchema;

/**
 * Returns every durable geometry reference owned by a constraint. Mirror keeps
 * its unordered counterpart pair and axis structurally distinct; this helper
 * is only the derived traversal view for generic selection, deletion, and
 * validation code. Point symmetry exposes its two points followed by the axis.
 */
export function constraintTargets(constraint: SketchConstraint): readonly ConstraintTarget[] {
  if (constraint.type === "mirror") return [...constraint.counterparts, constraint.axis];
  if (constraint.type === "symmetric")
    return [
      { kind: "point", pointId: constraint.points[0] },
      { kind: "point", pointId: constraint.points[1] },
      constraint.axis,
    ];
  if (constraint.type === "rotational")
    return [...constraint.points, constraint.center].map((pointId) => ({ kind: "point", pointId }));
  return constraint.targets;
}

export function targetKey(target: ConstraintTarget) {
  if (target.kind === "entity") {
    return `entity:${target.entityId}`;
  }
  if (target.kind === "point") return `point:${target.pointId}`;
  return `node:${target.entityId}:${target.node}`;
}

export function targetEntityId(target: ConstraintTarget) {
  return target.kind === "point" ? null : target.entityId;
}
