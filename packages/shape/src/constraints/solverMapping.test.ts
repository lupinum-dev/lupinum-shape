import { describe, expect, it } from "vitest";
import type { SketchState } from "../model/sketch";
import { unsafeBrandEntityId, unsafeBrandPointId } from "../model/ids";
import { constraintId } from "../test/idHelpers";
import {
  isSolverParameterFixed,
  mapSketchPointParameters,
  mapSketchSolverParameters,
  materializeSolverParameters,
} from "./solverMapping";
import type { SolverFixedOwner } from "./solverMapping";

describe("solver point parameter mapping", () => {
  it("maps one stable parameter pair per durable point regardless of document order", () => {
    const first = unsafeBrandPointId("corner-a");
    const second = unsafeBrandPointId("corner-b");
    const top = unsafeBrandEntityId("top");
    const bottom = unsafeBrandEntityId("bottom");
    const state: SketchState = {
      constraints: [],
      dimensions: [],
      regions: [],
      entities: [
        {
          construction: false,
          endPointId: second,
          id: top,
          kind: "line",
          startPointId: first,
        },
        {
          construction: false,
          endPointId: first,
          id: bottom,
          kind: "line",
          startPointId: second,
        },
      ],
      points: [
        { id: second, x: 6, y: 4 },
        { id: first, locked: true, x: 0, y: 0 },
      ],
    };

    const expected = [
      {
        axis: "x",
        fixedBy: [{ kind: "pointLock", pointId: first }],
        id: "point:corner-a:x",
        kind: "pointCoordinate",
        pointId: first,
        value: 0,
      },
      {
        axis: "y",
        fixedBy: [{ kind: "pointLock", pointId: first }],
        id: "point:corner-a:y",
        kind: "pointCoordinate",
        pointId: first,
        value: 0,
      },
      {
        axis: "x",
        fixedBy: [],
        id: "point:corner-b:x",
        kind: "pointCoordinate",
        pointId: second,
        value: 6,
      },
      {
        axis: "y",
        fixedBy: [],
        id: "point:corner-b:y",
        kind: "pointCoordinate",
        pointId: second,
        value: 4,
      },
    ];

    expect(mapSketchPointParameters(state)).toEqual(expected);
    expect(
      mapSketchPointParameters({
        ...state,
        entities: [...state.entities].reverse(),
        points: [...state.points].reverse(),
      }),
    ).toEqual(expected);
  });

  it("maps canonical round-entity scalars without inventing an arc radius parameter", () => {
    const center = unsafeBrandPointId("center");
    const start = unsafeBrandPointId("start");
    const end = unsafeBrandPointId("end");
    const circle = unsafeBrandEntityId("circle");
    const ellipse = unsafeBrandEntityId("ellipse");
    const arc = unsafeBrandEntityId("arc");
    const state: SketchState = {
      constraints: [],
      dimensions: [],
      regions: [],
      entities: [
        {
          centerPointId: center,
          construction: false,
          endPointId: end,
          id: arc,
          kind: "arc",
          startPointId: start,
          sweepDirection: "positive",
        },
        {
          centerPointId: center,
          construction: false,
          id: ellipse,
          kind: "ellipse",
          radiusX: 8,
          radiusY: 3,
        },
        {
          centerPointId: center,
          construction: false,
          id: circle,
          kind: "circle",
          radius: 5,
        },
      ],
      points: [
        { id: center, x: 0, y: 0 },
        { id: start, x: 5, y: 0 },
        { id: end, x: 0, y: 5 },
      ],
    };

    const scalarParameters = mapSketchSolverParameters(state).filter(
      (parameter) => parameter.kind === "entityScalar",
    );
    expect(scalarParameters.map((parameter) => parameter.id)).toEqual([
      "entity:circle:radius",
      "entity:ellipse:radiusX",
      "entity:ellipse:radiusY",
    ]);
  });

  it("derives fixed parameter ownership from point, entity, and fixed-constraint authority", () => {
    const a = unsafeBrandPointId("a");
    const b = unsafeBrandPointId("b");
    const center = unsafeBrandPointId("center");
    const line = unsafeBrandEntityId("line");
    const circle = unsafeBrandEntityId("circle");
    const state: SketchState = {
      constraints: [
        {
          id: constraintId("fixed-circle"),
          targets: [{ entityId: circle, kind: "entity" }],
          type: "fixed",
        },
      ],
      dimensions: [],
      regions: [],
      entities: [
        {
          construction: false,
          endPointId: b,
          id: line,
          kind: "line",
          locked: true,
          startPointId: a,
        },
        {
          centerPointId: center,
          construction: false,
          id: circle,
          kind: "circle",
          locked: true,
          radius: 4,
        },
      ],
      points: [
        { id: a, x: 0, y: 0 },
        { id: b, x: 3, y: 0 },
        { id: center, locked: true, x: 10, y: 10 },
      ],
    };

    const lineOwner: SolverFixedOwner = { entityId: line, kind: "entityLock" };
    const circleOwner: SolverFixedOwner = { entityId: circle, kind: "entityLock" };
    const constraintOwner: SolverFixedOwner = {
      constraintId: constraintId("fixed-circle"),
      entityId: circle,
      kind: "fixedConstraint",
    };
    const pointOwner: SolverFixedOwner = { kind: "pointLock", pointId: center };
    expect(mapSketchSolverParameters(state).map(({ fixedBy, id }) => [id, fixedBy])).toEqual([
      ["point:a:x", [lineOwner]],
      ["point:a:y", [lineOwner]],
      ["point:b:x", [lineOwner]],
      ["point:b:y", [lineOwner]],
      ["point:center:x", [circleOwner, constraintOwner, pointOwner]],
      ["point:center:y", [circleOwner, constraintOwner, pointOwner]],
      ["entity:circle:radius", [circleOwner, constraintOwner]],
    ]);
    expect(mapSketchSolverParameters(state).every(isSolverParameterFixed)).toBe(true);
  });

  it("materializes a complete shuffled vector and rejects invalid vectors atomically", () => {
    const center = unsafeBrandPointId("center");
    const circle = unsafeBrandEntityId("circle");
    const state: SketchState = {
      constraints: [],
      dimensions: [],
      regions: [],
      entities: [
        {
          centerPointId: center,
          construction: false,
          id: circle,
          kind: "circle",
          radius: 4,
        },
      ],
      points: [{ id: center, x: 1, y: 2 }],
    };
    const changed = mapSketchSolverParameters(state)
      .map((parameter) =>
        parameter.kind === "pointCoordinate" &&
        parameter.pointId === center &&
        parameter.axis === "x"
          ? { ...parameter, value: 8 }
          : parameter.kind === "entityScalar" &&
              parameter.entityId === circle &&
              parameter.scalar === "radius"
            ? { ...parameter, value: 6 }
            : parameter,
      )
      .reverse();

    const result = materializeSolverParameters(state, changed);
    expect(result).toEqual({
      ok: true,
      state: {
        ...state,
        entities: [{ ...state.entities[0], radius: 6 }],
        points: [{ id: center, x: 8, y: 2 }],
      },
    });
    expect(materializeSolverParameters(state, changed.slice(1))).toEqual({
      ok: false,
      reason: "Solver parameter vector is incomplete",
    });
    expect(
      materializeSolverParameters(
        state,
        changed.map((parameter) =>
          parameter.kind === "entityScalar" &&
          parameter.entityId === circle &&
          parameter.scalar === "radius"
            ? { ...parameter, value: 0 }
            : parameter,
        ),
      ),
    ).toEqual({ ok: false, reason: "Parameter entity:circle:radius must be positive" });
  });
});
