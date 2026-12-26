import {
  constraintTargets,
  targetKey,
  type ConstraintTarget,
  type SketchConstraint,
  type GeometricConstraintType,
} from "../model/constraint";
import type { EntityId } from "../model/ids";
import { type SketchState } from "../model/sketch";

const unorderedConstraintTypes = new Set<GeometricConstraintType>([
  "alignHorizontal",
  "alignVertical",
  "coincident",
  "concentric",
  "equal",
  "fixed",
  "parallel",
  "perpendicular",
  "smooth",
  "symmetric",
  "tangent",
]);

export function constraintKey(type: GeometricConstraintType, targets: readonly ConstraintTarget[]) {
  const keys = targets.map((target) => targetKey(target));
  const ordered = unorderedConstraintTypes.has(type) ? keys.sort() : keys;
  return `${type}:${ordered.join("|")}`;
}

export type LineAxisConstraintInput = {
  axis: "horizontal" | "vertical";
  entityId: EntityId;
};

export function hasConstraint(
  state: SketchState,
  type: GeometricConstraintType,
  targets: readonly ConstraintTarget[],
) {
  return state.constraints.some(
    (constraint) =>
      !("value" in constraint) &&
      constraint.type === type &&
      constraintKey(type, constraintTargets(constraint)) === constraintKey(type, targets),
  );
}

/** Reversing the point pair also reverses its angle; full turns do not change the relation. */
export function rotationalConstraintsEquivalent(
  first: Extract<SketchConstraint, { type: "rotational" }>,
  second: Extract<SketchConstraint, { type: "rotational" }>,
): boolean {
  if (first.center !== second.center) return false;
  const sameOrder = first.points[0] === second.points[0] && first.points[1] === second.points[1];
  const reverseOrder = first.points[0] === second.points[1] && first.points[1] === second.points[0];
  if (!sameOrder && !reverseOrder) return false;
  const difference = (first.angle - (sameOrder ? second.angle : -second.angle)) % (2 * Math.PI);
  return Math.abs(difference) <= 1e-9 || 2 * Math.PI - Math.abs(difference) <= 1e-9;
}
