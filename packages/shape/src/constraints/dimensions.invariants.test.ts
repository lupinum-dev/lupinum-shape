import { sketchFixture } from "../test/sketchFixture";
import { constraintId, dimensionalConstraintId, dimensionId, entityId } from "../test/idHelpers";
import { describe, expect, it } from "vitest";
import { validateSketchState } from "./validate";
import type { SketchState } from "../model/sketch";
import type { MutableSketchState } from "../model/mutableSketch";
import { unsafeBrandPointId } from "../model/ids";

function lineState(): MutableSketchState {
  return sketchFixture({
    constraints: [],
    dimensions: [],
    entities: [
      {
        construction: false,
        end: { x: 10, y: 0 },
        id: entityId("l1"),
        kind: "line",
        start: { x: 0, y: 0 },
      },
    ],
  });
}

function withDistance(state: MutableSketchState): MutableSketchState {
  const line = state.entities.find((entity) => entity.id === "l1");
  if (!line || line.kind !== "line") throw new Error("Expected line fixture");
  state.constraints.push({
    id: constraintId("dc1"),
    targets: [
      { kind: "point", pointId: line.startPointId },
      { kind: "point", pointId: line.endPointId },
    ],
    mode: "driving",
    type: "distance",
    value: 10,
  });
  state.dimensions.push({ id: dimensionId("d1"), constraintId: dimensionalConstraintId("dc1") });
  return state;
}

function hasError(state: SketchState, code: string) {
  return validateSketchState(state).some(
    (diagnostic) => diagnostic.severity === "error" && diagnostic.code === code,
  );
}

describe("dimension annotation invariants", () => {
  it("every dimension references an existing dimensional constraint", () => {
    const state = lineState();
    state.dimensions.push({
      id: dimensionId("d1"),
      constraintId: dimensionalConstraintId("missing"),
    });

    expect(hasError(state, "dimension-target-missing")).toBe(true);
  });

  it("rejects dimensions that reference a non-dimensional constraint", () => {
    const state = lineState();
    state.constraints.push({
      id: constraintId("geom1"),
      targets: [{ entityId: entityId("l1"), kind: "entity" }],
      type: "horizontal",
    });
    state.dimensions.push({
      id: dimensionId("d1"),
      constraintId: dimensionalConstraintId("geom1"),
    });

    expect(hasError(state, "invalid-dimension-constraint")).toBe(true);
  });

  it("rejects duplicate annotations against the same dimensional constraint", () => {
    const state = withDistance(lineState());
    state.dimensions.push({ id: dimensionId("d2"), constraintId: dimensionalConstraintId("dc1") });

    expect(hasError(state, "duplicate-dimension-annotation")).toBe(true);
  });

  it("rejects dimensions whose driving constraint references missing geometry", () => {
    const state = lineState();
    state.constraints.push({
      id: constraintId("dc1"),
      targets: [
        { kind: "point", pointId: unsafeBrandPointId("missing-start") },
        { kind: "point", pointId: unsafeBrandPointId("missing-end") },
      ],
      mode: "driving",
      type: "distance",
      value: 10,
    });
    state.dimensions.push({ id: dimensionId("d1"), constraintId: dimensionalConstraintId("dc1") });

    const diagnostics = validateSketchState(state);
    expect(
      diagnostics.some(
        (diagnostic) =>
          diagnostic.severity === "error" &&
          (diagnostic.code === "missing-constraint-target" ||
            diagnostic.code === "invalid-constraint-target"),
      ),
    ).toBe(true);
  });

  it("accepts a well-formed dimension annotation", () => {
    const diagnostics = validateSketchState(withDistance(lineState())).filter(
      (diagnostic) => diagnostic.severity === "error",
    );
    expect(diagnostics).toEqual([]);
  });

  it("reports an unsatisfied compiled dimension as a residual, not a proven conflict", () => {
    const state = withDistance(lineState());
    const constraint = state.constraints[0];
    if (!constraint || !("value" in constraint)) throw new Error("Expected driving dimension");
    state.constraints[0] = { ...constraint, value: 12 };

    const diagnostics = validateSketchState(state);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        code: "relation-not-solved",
        constraintId: constraint.id,
      }),
    );
    expect(diagnostics.some((diagnostic) => diagnostic.code === "constraint-conflict")).toBe(false);
  });

  it("includes a delete repair for an orphan dimension", () => {
    const state = lineState();
    state.dimensions.push({
      id: dimensionId("d1"),
      constraintId: dimensionalConstraintId("missing"),
    });

    const diagnostic = validateSketchState(state).find(
      (candidate) => candidate.code === "dimension-target-missing",
    );
    expect(diagnostic?.repair).toEqual({
      command: {
        kind: "deleteSelection",
        selection: [{ dimensionId: dimensionId("d1"), kind: "dimension" }],
      },
      label: "Remove orphan dimension",
      tone: "danger",
    });
  });

  it("includes a delete repair for every duplicate annotation", () => {
    const state = withDistance(lineState());
    state.dimensions.push({ id: dimensionId("d2"), constraintId: dimensionalConstraintId("dc1") });

    const repairs = validateSketchState(state)
      .filter((diagnostic) => diagnostic.code === "duplicate-dimension-annotation")
      .map((diagnostic) => diagnostic.repair?.command);
    expect(repairs).toEqual([
      {
        kind: "deleteSelection",
        selection: [{ dimensionId: dimensionId("d1"), kind: "dimension" }],
      },
      {
        kind: "deleteSelection",
        selection: [{ dimensionId: dimensionId("d2"), kind: "dimension" }],
      },
    ]);
  });

  it("refuses a radius on an ellipse, which has two", () => {
    const state = sketchFixture({
      constraints: [
        {
          id: constraintId("r1"),
          mode: "reference",
          targets: [{ entityId: entityId("oval"), kind: "entity" }],
          type: "radius",
        },
      ],
      dimensions: [],
      entities: [
        {
          center: { x: 0, y: 0 },
          construction: false,
          id: entityId("oval"),
          kind: "ellipse",
          radiusX: 8,
          radiusY: 4,
        },
      ],
    });

    expect(hasError(state, "invalid-constraint-target")).toBe(true);
  });
});
