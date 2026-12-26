import type {
  ConstraintTarget,
  DimensionalConstraintType,
  DimensionalSketchConstraint,
  DrivingDimensionalSketchConstraint,
  LinearDimensionMode,
  RadialDimensionMode,
  ResolvedDimensionMode,
  SketchConstraint,
} from "../model/constraint";
import { isDimensionalConstraintType } from "../model/constraint";
import type { SketchDimension } from "../model/dimension";
import { getConstraint, type SketchState } from "../model/sketch";

export function isDimensionalConstraint(
  constraint: SketchConstraint,
): constraint is DimensionalSketchConstraint {
  return isDimensionalConstraintType(constraint.type);
}

export function isDrivingDimensionConstraint(
  constraint: SketchConstraint,
): constraint is DrivingDimensionalSketchConstraint {
  return isDimensionalConstraint(constraint) && constraint.mode === "driving";
}

export function getDimensionConstraint(state: SketchState, dimension: SketchDimension) {
  const constraint = getConstraint(state, dimension.constraintId);
  return constraint && isDimensionalConstraint(constraint) ? constraint : undefined;
}

export function linearDimensionMode(
  constraint: DimensionalSketchConstraint,
): LinearDimensionMode | null {
  if (constraint.type === "distance") {
    return "aligned";
  }

  if (constraint.type === "horizontalDistance") {
    return "horizontal";
  }

  if (constraint.type === "verticalDistance") {
    return "vertical";
  }

  return null;
}

export function dimensionModeFromConstraint(
  constraint: DimensionalSketchConstraint,
): ResolvedDimensionMode | null {
  if (constraint.type === "angle") {
    return "angle";
  }

  return linearDimensionMode(constraint) ?? radialDimensionModeFromConstraint(constraint);
}

export function radialDimensionModeFromConstraint(
  constraint: DimensionalSketchConstraint,
): RadialDimensionMode | null {
  if (constraint.type === "radius" || constraint.type === "diameter") {
    return constraint.type;
  }

  return null;
}

export function dimensionKey(
  type: DimensionalConstraintType,
  targets: readonly ConstraintTarget[],
) {
  const targetKeys = targets.map((target) =>
    target.kind === "entity"
      ? `entity:${target.entityId}`
      : target.kind === "point"
        ? `point:${target.pointId}`
        : `node:${target.entityId}:${target.node}`,
  );
  const ordered =
    type === "distance" ||
    type === "horizontalDistance" ||
    type === "verticalDistance" ||
    type === "angle"
      ? targetKeys.sort()
      : targetKeys;
  return `${type}:${ordered.join("|")}`;
}

export function dimensionMatches(
  state: SketchState,
  dimension: SketchDimension,
  type: DimensionalConstraintType,
  targets: readonly ConstraintTarget[],
) {
  const constraint = getDimensionConstraint(state, dimension);
  return constraint
    ? dimensionKey(constraint.type, constraint.targets) === dimensionKey(type, targets)
    : false;
}
