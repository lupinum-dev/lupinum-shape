import type { SketchConstraint } from "../model/constraint";
import { constraintId, entityId } from "../test/idHelpers";
import { describe, expect, it } from "vitest";
import { dimensionKey, isDimensionalConstraint, isDrivingDimensionConstraint } from "./dimensions";

const referenceRadius: SketchConstraint = {
  id: constraintId("reference-radius"),
  mode: "reference",
  targets: [{ entityId: entityId("circle"), kind: "entity" }],
  type: "radius",
};

const drivingRadius: SketchConstraint = {
  id: constraintId("driving-radius"),
  mode: "driving",
  targets: [{ entityId: entityId("circle"), kind: "entity" }],
  type: "radius",
  value: 4,
};

describe("sketch dimensions", () => {
  it("uses canonical keys for unordered point-to-point dimensions", () => {
    const first = { kind: "node" as const, entityId: entityId("c1"), node: "center" as const };
    const second = { kind: "node" as const, entityId: entityId("c2"), node: "center" as const };

    expect(dimensionKey("distance", [first, second])).toBe(
      dimensionKey("distance", [second, first]),
    );
    expect(dimensionKey("horizontalDistance", [first, second])).toBe(
      dimensionKey("horizontalDistance", [second, first]),
    );
    expect(dimensionKey("verticalDistance", [first, second])).toBe(
      dimensionKey("verticalDistance", [second, first]),
    );
  });

  it("distinguishes reference measurements from driving dimensions", () => {
    expect(isDimensionalConstraint(referenceRadius)).toBe(true);
    expect(isDrivingDimensionConstraint(referenceRadius)).toBe(false);
    expect(referenceRadius).not.toHaveProperty("value");

    expect(isDimensionalConstraint(drivingRadius)).toBe(true);
    expect(isDrivingDimensionConstraint(drivingRadius)).toBe(true);
  });
});
