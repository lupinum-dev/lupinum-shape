import {
  appendFixtureEntity,
  resolvedFixtureEntity,
  setFixturePoint,
  sketchFixture,
} from "../test/sketchFixture";
import {
  entityId,
  constraintId,
  dimensionalConstraintId,
  dimensionId,
  pointId,
} from "../test/idHelpers";
import { describe, expect, it } from "vitest";
import { entityExportRole } from "./entity";
import { selectionKey } from "./selection";
import { dimensionValue, getDimension, getEntity, type SketchState } from "./sketch";
import type { MutableSketchState } from "./mutableSketch";
import type { LinearDimensionMode, RadialDimensionMode } from "./constraint";
import { bezierPath } from "../geometry/paths";
import { resolveEntity } from "./resolveEntity";

function baseState(): MutableSketchState {
  return sketchFixture({
    constraints: [],
    dimensions: [],
    entities: [],
  });
}

function lineState(): MutableSketchState {
  return sketchFixture({
    constraints: [],
    dimensions: [],
    entities: [
      {
        id: entityId("l1"),
        kind: "line",
        start: { x: 0, y: 0 },
        end: { x: 10, y: 0 },
        construction: false,
      },
    ],
  });
}

function bezierState(): MutableSketchState {
  return sketchFixture({
    constraints: [],
    dimensions: [],
    entities: [
      {
        id: entityId("b1"),
        kind: "bezier",
        start: { x: 0, y: 0 },
        control1: { x: 10, y: 20 },
        control2: { x: 30, y: 20 },
        end: { x: 40, y: 0 },
        construction: false,
      },
    ],
  });
}

function addLineDimension(
  state: MutableSketchState,
  mode: LinearDimensionMode = "aligned",
  rawId = "d1",
  rawConstraintId = "dc1",
) {
  const targets = [
    { kind: "point" as const, pointId: pointId("l1:0:start") },
    { kind: "point" as const, pointId: pointId("l1:0:end") },
  ] as const;
  const fields = {
    id: constraintId(rawConstraintId),
    mode: "driving" as const,
    targets,
    value: lineDimensionValue(state, mode),
  };
  state.constraints.push(
    mode === "horizontal"
      ? { ...fields, type: "horizontalDistance" }
      : mode === "vertical"
        ? { ...fields, type: "verticalDistance" }
        : { ...fields, type: "distance" },
  );
  const dimension = {
    id: dimensionId(rawId),
    constraintId: dimensionalConstraintId(rawConstraintId),
  };
  state.dimensions.push(dimension);
  return dimension;
}

function addRadialDimension(
  state: MutableSketchState,
  rawEntityId: string,
  mode: RadialDimensionMode,
  rawId: string,
  rawConstraintId: string,
) {
  const brandedEntityId = entityId(rawEntityId);
  const entity = getEntity(state, brandedEntityId);

  if (!entity || (entity.kind !== "circle" && entity.kind !== "arc")) {
    throw new Error("Radial test dimension needs circle or arc geometry");
  }

  const resolved = resolveEntity(state, entity);
  if (resolved.kind !== "circle" && resolved.kind !== "arc") {
    throw new Error("Radial test dimension needs resolved round geometry");
  }

  state.constraints.push({
    id: constraintId(rawConstraintId),
    mode: "driving",
    type: mode,
    targets: [{ kind: "entity", entityId: brandedEntityId }],
    value: mode === "diameter" ? resolved.radius * 2 : resolved.radius,
  });
  const dimension = {
    id: dimensionId(rawId),
    constraintId: dimensionalConstraintId(rawConstraintId),
  };
  state.dimensions.push(dimension);
  return dimension;
}

function lineDimensionValue(state: SketchState, mode: LinearDimensionMode) {
  const line = getEntity(state, entityId("l1"));

  if (!line || line.kind !== "line") {
    throw new Error("Line test dimension needs l1");
  }
  const resolved = resolvedFixtureEntity(state, line.id, "line");

  if (mode === "horizontal") {
    return Math.abs(resolved.end.x - resolved.start.x);
  }

  if (mode === "vertical") {
    return Math.abs(resolved.end.y - resolved.start.y);
  }

  return Math.hypot(resolved.end.x - resolved.start.x, resolved.end.y - resolved.start.y);
}

describe("sketch model selection refs", () => {
  it("resolves entities, dimensions, and stable selection keys", () => {
    const state = lineState();
    addLineDimension(state);

    expect(getEntity(state, entityId("l1"))?.kind).toBe("line");
    expect(getDimension(state, dimensionId("d1"))?.constraintId).toBe(
      dimensionalConstraintId("dc1"),
    );
    const line = getEntity(state, entityId("l1"));
    if (!line || line.kind !== "line") throw new Error("Expected line");
    expect(selectionKey({ kind: "point", pointId: line.startPointId })).toBe(
      `point:${line.startPointId}`,
    );
  });
});

describe("sketch model bezier paths", () => {
  it("generates SVG path data from structured bezier geometry", () => {
    const state = bezierState();
    const entity = resolvedFixtureEntity(state, entityId("b1"), "bezier");

    expect(bezierPath(entity)).toBe("M 0 0 C 10 20 30 20 40 0");
  });
});

describe("sketch model dimensions", () => {
  it("derives aligned, horizontal, and vertical line dimension values", () => {
    const state = lineState();
    setFixturePoint(state, entityId("l1"), "end", { x: 3, y: 4 });

    expect(dimensionValue(state, addLineDimension(state, "aligned", "d1", "dc1"))).toBe(5);
    expect(dimensionValue(state, addLineDimension(state, "horizontal", "d2", "dc2"))).toBe(3);
    expect(dimensionValue(state, addLineDimension(state, "vertical", "d3", "dc3"))).toBe(4);
  });

  it("derives angle dimensions between two lines in radians", () => {
    const state = baseState();
    appendFixtureEntity(state, {
      id: entityId("base"),
      kind: "line",
      start: { x: 0, y: 0 },
      end: { x: 10, y: 0 },
      construction: false,
    });
    appendFixtureEntity(state, {
      id: entityId("side"),
      kind: "line",
      start: { x: 10, y: 0 },
      end: { x: 10, y: 10 },
      construction: false,
    });
    state.constraints.push({
      id: constraintId("dc-angle"),
      mode: "driving",
      type: "angle",
      targets: [
        { kind: "entity", entityId: entityId("base") },
        { kind: "entity", entityId: entityId("side") },
      ],
      value: Math.PI / 2,
    });
    state.dimensions.push({
      id: dimensionId("d-angle"),
      constraintId: dimensionalConstraintId("dc-angle"),
    });

    expect(dimensionValue(state, state.dimensions[0])).toBeCloseTo(Math.PI / 2);
  });

  it("derives radial dimensions from circle and arc geometry", () => {
    const state = baseState();
    appendFixtureEntity(state, {
      id: entityId("circle1"),
      kind: "circle",
      center: { x: 0, y: 0 },
      radius: 5,
      construction: false,
    });
    appendFixtureEntity(state, {
      id: entityId("arc1"),
      kind: "arc",
      center: { x: 0, y: 0 },
      radius: 6,
      startAngle: 0,
      endAngle: 1,
      construction: false,
    });

    expect(
      dimensionValue(state, addRadialDimension(state, "circle1", "diameter", "d2", "dc2")),
    ).toBe(10);
    expect(dimensionValue(state, addRadialDimension(state, "arc1", "radius", "d3", "dc3"))).toBe(6);
  });
});

describe("sketch model entity role derivation", () => {
  it("resolves effective export roles from canonical entity flags", () => {
    const state = lineState();

    expect(entityExportRole(state.entities[0])).toBe("final");

    state.entities[0] = { ...state.entities[0], exportRole: "source" };
    expect(entityExportRole(state.entities[0])).toBe("source");

    state.entities[0] = { ...state.entities[0], construction: true };
    expect(entityExportRole(state.entities[0])).toBe("construction");
  });
});
