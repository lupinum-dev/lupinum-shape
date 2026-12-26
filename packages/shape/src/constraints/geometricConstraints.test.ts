import { sketchFixture } from "../test/sketchFixture";
import { entityId, constraintId } from "../test/idHelpers";
import { describe, expect, it } from "vitest";
import type { SketchState } from "../model/sketch";
import { constraintKey, hasConstraint } from "./geometricConstraints";

describe("sketch constraints", () => {
  it("uses canonical keys for unordered constraints", () => {
    const first = { kind: "node" as const, entityId: entityId("l1"), node: "start" as const };
    const second = { kind: "node" as const, entityId: entityId("l2"), node: "end" as const };

    expect(constraintKey("coincident", [first, second])).toBe(
      constraintKey("coincident", [second, first]),
    );
  });

  it("does not add duplicate geometric constraints", () => {
    const state: SketchState = sketchFixture({
      constraints: [
        {
          id: constraintId("c1"),
          targets: [
            { kind: "entity", entityId: entityId("l1") },
            { kind: "entity", entityId: entityId("l2") },
          ],
          type: "parallel",
        },
      ],
      dimensions: [],
      entities: [],
    });
    const first = { kind: "entity" as const, entityId: entityId("l1") };
    const second = { kind: "entity" as const, entityId: entityId("l2") };

    expect(hasConstraint(state, "parallel", [first, second])).toBe(true);
    expect(hasConstraint(state, "parallel", [second, first])).toBe(true);
  });
});
