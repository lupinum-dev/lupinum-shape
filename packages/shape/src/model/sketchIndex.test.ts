import { appendFixtureEntity, sketchFixture } from "../test/sketchFixture";
import { entityId, constraintId, dimensionalConstraintId, dimensionId } from "../test/idHelpers";
import { describe, expect, it } from "vitest";
import type { MutableSketchState } from "./mutableSketch";
import { createSketchIndex } from "./sketchIndex";

describe("sketch index", () => {
  it("builds rebuildable lookup maps from canonical sketch arrays", () => {
    const state: MutableSketchState = sketchFixture({
      constraints: [
        {
          id: constraintId("c1"),
          targets: [{ entityId: entityId("e1"), kind: "entity" }],
          type: "horizontal",
        },
      ],
      dimensions: [{ constraintId: dimensionalConstraintId("c1"), id: dimensionId("d1") }],
      entities: [
        {
          construction: false,
          end: { x: 10, y: 0 },
          id: entityId("e1"),
          kind: "line",
          start: { x: 0, y: 0 },
        },
      ],
    });

    const index = createSketchIndex(state);

    expect(index.entitiesById.get("e1")).toBe(state.entities[0]);
    expect(index.constraintsById.get("c1")).toBe(state.constraints[0]);
    expect(index.dimensionsById.get("d1")).toBe(state.dimensions[0]);

    appendFixtureEntity(state, {
      center: { x: 4, y: 4 },
      construction: false,
      id: entityId("e2"),
      kind: "circle",
      radius: 2,
    });

    expect(index.entitiesById.has("e2")).toBe(false);
    expect(createSketchIndex(state).entitiesById.get("e2")).toBe(state.entities[1]);
  });
});
