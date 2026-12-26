import { describe, expect, it } from "vitest";
import type {
  EntityConstraintTarget,
  NodeConstraintTarget,
  PointConstraintTarget,
  SketchConstraint,
} from "../../model/constraint";
import type { SketchEntity } from "../../model/entity";
import type { SketchState } from "../../model/sketch";
import { constraintId, dimensionalConstraintId, entityId, pointId } from "../../test/idHelpers";
import { mapSketchSolverParameters } from "../solverMapping";
import { compileSolverEquations } from "./compileEquations";
import type { SolverEquation, SolverParameterId } from "./types";

describe("compileSolverEquations", () => {
  it("compiles stable zero-residual equations for the adopted algebraic vocabulary", () => {
    const sketch = state(
      [
        point("a", 0, 0),
        point("b", 4, 0),
        point("c", 4, 0),
        point("d", 4, 3),
        point("e", 0, 2),
        point("f", 4, 2),
        point("center-1", 10, 10),
        point("center-2", 10, 10),
        point("arc-center", 20, 20),
        point("arc-start", 20, 22),
        point("arc-end", 18, 20),
        point("axis-start", 0, -5),
        point("axis-end", 0, 5),
        point("mirror-a-start", -1, 0),
        point("mirror-a-end", -2, 1),
        point("mirror-b-start", 1, 0),
        point("mirror-b-end", 2, 1),
      ],
      [
        line("horizontal", "a", "b"),
        line("vertical", "c", "d"),
        line("parallel", "e", "f"),
        circle("circle-1", "center-1", 2),
        circle("circle-2", "center-2", 2),
        arc("arc", "arc-center", "arc-start", "arc-end"),
        line("axis", "axis-start", "axis-end"),
        line("mirror-a", "mirror-a-start", "mirror-a-end"),
        line("mirror-b", "mirror-b-start", "mirror-b-end"),
      ],
      [
        geometric("horizontal", "horizontal", [entity("horizontal")]),
        geometric("vertical", "vertical", [entity("vertical")]),
        geometric("parallel", "parallel", [entity("horizontal"), entity("parallel")]),
        geometric("perpendicular", "perpendicular", [entity("horizontal"), entity("vertical")]),
        geometric("coincident", "coincident", [pointTarget("b"), pointTarget("c")]),
        geometric("concentric", "concentric", [entity("circle-1"), entity("circle-2")]),
        geometric("equal", "equal", [entity("circle-1"), entity("circle-2")]),
        geometric("equal-lines", "equal", [entity("horizontal"), entity("parallel")]),
        geometric("fixed", "fixed", [entity("horizontal")]),
        {
          axis: entity("axis"),
          counterparts: [entity("mirror-a"), entity("mirror-b")],
          id: constraintId("mirror"),
          type: "mirror",
        },
        driving("distance", "distance", [pointTarget("a"), pointTarget("b")], 4),
        driving(
          "horizontal-distance",
          "horizontalDistance",
          [pointTarget("a"), pointTarget("b")],
          4,
        ),
        driving("vertical-distance", "verticalDistance", [pointTarget("c"), pointTarget("d")], 3),
        driving("radius", "radius", [entity("circle-1")], 2),
        driving("diameter", "diameter", [entity("circle-2")], 4),
        driving("angle", "angle", [entity("horizontal"), entity("vertical")], Math.PI / 2),
        driving("arc-radius", "radius", [entity("arc")], 2),
        {
          id: dimensionalConstraintId("reference"),
          mode: "reference",
          targets: [pointTarget("a"), pointTarget("b")],
          type: "distance",
        },
      ],
    );

    const compiled = compileSolverEquations(sketch);

    expect(compiled.diagnostics).toEqual([]);
    expect(compiled.equations.map((equation) => equation.id)).toEqual([
      "entityInvariant:arc:equal-radii",
      "constraint:angle:angle",
      "constraint:arc-radius:radius",
      "constraint:coincident:x",
      "constraint:coincident:y",
      "constraint:concentric:1:x",
      "constraint:concentric:1:y",
      "constraint:diameter:diameter",
      "constraint:distance:distance",
      "constraint:equal:radius",
      "constraint:equal-lines:length",
      "constraint:horizontal:horizontal",
      "constraint:horizontal-distance:horizontalDistance",
      "constraint:mirror:point-0:on-axis",
      "constraint:mirror:point-0:perpendicular",
      "constraint:mirror:point-1:on-axis",
      "constraint:mirror:point-1:perpendicular",
      "constraint:parallel:parallel",
      "constraint:perpendicular:perpendicular",
      "constraint:radius:radius",
      "constraint:vertical:vertical",
      "constraint:vertical-distance:verticalDistance",
    ]);
    expect(
      compiled.equations.every((equation) => Math.abs(evaluate(sketch, equation)) < 1e-12),
    ).toBe(true);
    expect(compiled.equations.some((equation) => equation.id.includes("reference"))).toBe(false);
    expect(compiled.equations.some((equation) => equation.id.includes("fixed"))).toBe(false);
    for (const equation of compiled.equations) {
      expect(equation.parameterIds).toEqual([...equation.parameterIds].sort());
      expect(new Set(equation.parameterIds).size).toBe(equation.parameterIds.length);
      expect(equation.metric.acceptanceTolerance).toBeGreaterThan(0);
      expect(equation.metric.objectiveScale).toBeGreaterThan(0);
    }
    expect(
      compiled.equations
        .filter((equation) =>
          [
            "constraint:angle:angle",
            "constraint:parallel:parallel",
            "constraint:perpendicular:perpendicular",
          ].includes(equation.id),
        )
        .every((equation) => equation.metric.quantity === "angle"),
    ).toBe(true);
  });

  it("compiles Line/Arc tangent and G2 Bezier smooth equations", () => {
    const sketch = state(
      [
        point("line-start", 0, 2),
        point("joint-a", 2, 2),
        point("arc-center", 2, 0),
        point("joint-b", 2, 2),
        point("arc-end", 0, 0),
        point("b1-start", 0, 5),
        point("b1-c1", 1, 5),
        point("b1-c2", 2, 5),
        point("smooth-a", 3, 5),
        point("smooth-b", 3, 5),
        point("b2-c1", 4, 5),
        point("b2-c2", 5, 5),
        point("b2-end", 6, 5),
      ],
      [
        line("line", "line-start", "joint-a"),
        arc("arc", "arc-center", "joint-b", "arc-end"),
        bezier("b1", "b1-start", "b1-c1", "b1-c2", "smooth-a"),
        bezier("b2", "smooth-b", "b2-c1", "b2-c2", "b2-end"),
      ],
      [
        {
          id: constraintId("tangent"),
          targets: [node("line", "end"), node("arc", "arcStart")],
          type: "tangent",
        },
        {
          id: constraintId("smooth"),
          targets: [node("b1", "end"), node("b2", "start")],
          type: "smooth",
        },
      ],
    );

    const compiled = compileSolverEquations(sketch);

    expect(compiled.diagnostics).toEqual([]);
    expect(compiled.equations.map((equation) => equation.id)).toEqual([
      "entityInvariant:arc:equal-radii",
      "constraint:smooth:contact-x",
      "constraint:smooth:contact-y",
      "constraint:smooth:direction",
      "constraint:smooth:curvature",
      "constraint:tangent:contact-x",
      "constraint:tangent:contact-y",
      "constraint:tangent:direction",
    ]);
    expect(
      compiled.equations.every((equation) => Math.abs(evaluate(sketch, equation)) < 1e-12),
    ).toBe(true);
  });

  it("does not duplicate contact equations already owned by coincidence", () => {
    const sketch = state(
      [
        point("line-start", 0, 0),
        point("line-end", 2, 0),
        point("curve-start", 2, 0),
        point("curve-c1", 3, 0),
        point("curve-c2", 4, 1),
        point("curve-end", 5, 1),
      ],
      [
        line("line", "line-start", "line-end"),
        bezier("curve", "curve-start", "curve-c1", "curve-c2", "curve-end"),
      ],
      [
        geometric("contact", "coincident", [pointTarget("line-end"), pointTarget("curve-start")]),
        {
          id: constraintId("tangent"),
          targets: [node("line", "end"), node("curve", "start")],
          type: "tangent",
        },
      ],
    );

    expect(compileSolverEquations(sketch).equations.map((equation) => equation.id)).toEqual([
      "constraint:contact:x",
      "constraint:contact:y",
      "constraint:tangent:direction",
    ]);
  });

  it("does not compile zero contact rows for welded continuity endpoints", () => {
    const sketch = state(
      [
        point("line-start", 0, 0),
        point("joint-a", 2, 0),
        point("curve-a-c1", 3, 0),
        point("curve-a-c2", 4, 0),
        point("joint-b", 5, 0),
        point("curve-b-c1", 6, 0),
        point("curve-b-c2", 7, 0),
        point("curve-b-end", 8, 0),
      ],
      [
        line("line", "line-start", "joint-a"),
        bezier("curve-a", "joint-a", "curve-a-c1", "curve-a-c2", "joint-b"),
        bezier("curve-b", "joint-b", "curve-b-c1", "curve-b-c2", "curve-b-end"),
      ],
      [
        {
          id: constraintId("welded-tangent"),
          targets: [node("line", "end"), node("curve-a", "start")],
          type: "tangent",
        },
        {
          id: constraintId("welded-smooth"),
          targets: [node("curve-a", "end"), node("curve-b", "start")],
          type: "smooth",
        },
      ],
    );

    expect(compileSolverEquations(sketch).equations.map((equation) => equation.id)).toEqual([
      "constraint:welded-smooth:direction",
      "constraint:welded-smooth:curvature",
      "constraint:welded-tangent:direction",
    ]);
  });

  it("rejects unsupported Line/Line and same-entity tangent cells atomically", () => {
    const sketch = state(
      [point("a", 0, 0), point("b", 1, 0), point("c", 2, 0)],
      [line("first", "a", "b"), line("second", "b", "c")],
      [
        {
          id: constraintId("line-line"),
          targets: [node("first", "end"), node("second", "start")],
          type: "tangent",
        },
        {
          id: constraintId("same-entity"),
          targets: [node("first", "start"), node("first", "end")],
          type: "tangent",
        },
      ],
    );
    const compiled = compileSolverEquations(sketch);

    expect(compiled.equations).toEqual([]);
    expect(compiled.diagnostics.map((diagnostic) => diagnostic.source)).toEqual([
      { constraintId: constraintId("line-line"), kind: "constraint" },
      { constraintId: constraintId("same-entity"), kind: "constraint" },
    ]);
  });

  it("reports every unsupported semantic cell without producing partial constraint equations", () => {
    const sketch = state(
      [
        point("a", 0, 0),
        point("b", 1, 0),
        point("ellipse-center", 4, 4),
        point("ellipse-center-2", -4, 4),
      ],
      [
        line("line", "a", "b"),
        ellipse("ellipse", "ellipse-center", 3, 2),
        ellipse("ellipse-2", "ellipse-center-2", 3, 2),
      ],
      [
        {
          axis: entity("line"),
          counterparts: [entity("ellipse"), entity("ellipse-2")],
          id: constraintId("mirror"),
          type: "mirror",
        },
        driving("ellipse-radius", "radius", [entity("ellipse")], 3),
        geometric("mixed-equal", "equal", [entity("line"), entity("ellipse")]),
      ],
    );

    const compiled = compileSolverEquations(sketch);

    expect(compiled.equations).toEqual([]);
    expect(compiled.diagnostics).toEqual([
      {
        code: "unsupported-semantic",
        message: "Radial dimensions support Circle and Arc entities",
        parameterIds: expect.arrayContaining([
          `entity:${entityId("ellipse")}:radiusX`,
          `entity:${entityId("ellipse")}:radiusY`,
        ]),
        severity: "blocking",
        source: { constraintId: constraintId("ellipse-radius"), kind: "constraint" },
      },
      {
        code: "unsupported-semantic",
        message:
          "Ellipse mirror needs a rotated-ellipse representation before its axis can move freely",
        parameterIds: expect.arrayContaining([
          `entity:${entityId("ellipse")}:radiusX`,
          `entity:${entityId("ellipse-2")}:radiusY`,
          `point:${pointId("a")}:x`,
        ]),
        severity: "blocking",
        source: { constraintId: constraintId("mirror"), kind: "constraint" },
      },
      {
        code: "unsupported-semantic",
        message: "Equal supports two Lines or two Circle/Arc radii",
        parameterIds: expect.arrayContaining([
          `entity:${entityId("ellipse")}:radiusX`,
          `point:${pointId("a")}:x`,
        ]),
        severity: "blocking",
        source: { constraintId: constraintId("mixed-equal"), kind: "constraint" },
      },
    ]);
  });

  it("reports missing durable references and still compiles independent constraints", () => {
    const sketch = state(
      [point("a", 0, 0), point("b", 1, 0)],
      [line("line", "a", "b")],
      [
        geometric("valid", "horizontal", [entity("line")]),
        geometric("missing", "horizontal", [entity("missing")]),
      ],
    );

    const compiled = compileSolverEquations(sketch);

    expect(compiled.equations.map((equation) => equation.id)).toEqual([
      "constraint:valid:horizontal",
    ]);
    expect(compiled.diagnostics).toEqual([
      {
        code: "missing-target",
        message: "Line missing is missing",
        parameterIds: [],
        severity: "blocking",
        source: { constraintId: constraintId("missing"), kind: "constraint" },
      },
    ]);
  });

  it("keeps angle residual derivatives useful at zero and pi", () => {
    for (const fixture of [
      { end: point("second-end-zero", 2, 0), id: "zero", target: 0 },
      { end: point("second-end-pi", -2, 0), id: "pi", target: Math.PI },
    ]) {
      const sketch = state(
        [point("origin-a", 0, 0), point("first-end", 2, 0), point("origin-b", 0, 0), fixture.end],
        [line("first", "origin-a", "first-end"), line("second", "origin-b", fixture.end.id)],
        [driving(fixture.id, "angle", [entity("first"), entity("second")], fixture.target)],
      );
      const compiled = compileSolverEquations(sketch);
      const equation = compiled.equations[0];
      if (!equation) throw new Error("Expected angle equation");
      const yId = `point:${fixture.end.id}:y` satisfies SolverParameterId;
      const positive = evaluateWith(sketch, equation, yId, 1e-5);
      const negative = evaluateWith(sketch, equation, yId, -1e-5);
      expect((positive - negative) / 2e-5).not.toBeCloseTo(0, 4);
    }
  });

  it("blocks a degenerate source atomically and reports its exact dependencies", () => {
    const sketch = state(
      [point("same-a", 1, 1), point("same-b", 1, 1)],
      [line("collapsed", "same-a", "same-b")],
      [geometric("collapsed-horizontal", "horizontal", [entity("collapsed")])],
    );
    const compiled = compileSolverEquations(sketch);

    expect(compiled.blocked).toBe(true);
    expect(compiled.equations).toEqual([]);
    expect(compiled.diagnostics).toEqual([
      {
        code: "degenerate-target",
        message: "Line collapsed is degenerate",
        parameterIds: [
          `point:${pointId("same-a")}:x`,
          `point:${pointId("same-a")}:y`,
          `point:${pointId("same-b")}:x`,
          `point:${pointId("same-b")}:y`,
        ],
        severity: "blocking",
        source: { constraintId: constraintId("collapsed-horizontal"), kind: "constraint" },
      },
    ]);
  });
});

function evaluate(sketch: SketchState, equation: SolverEquation): number {
  const values = new Map(
    mapSketchSolverParameters(sketch).map((parameter) => [parameter.id, parameter.value]),
  );
  return equation.evaluate((id) => requiredValue(values, id));
}

function requiredValue(values: ReadonlyMap<SolverParameterId, number>, id: SolverParameterId) {
  const value = values.get(id);
  if (value === undefined) throw new Error(`Missing test parameter ${id}`);
  return value;
}

function evaluateWith(
  sketch: SketchState,
  equation: SolverEquation,
  changedId: SolverParameterId,
  changedValue: number,
): number {
  const values = new Map(
    mapSketchSolverParameters(sketch).map((parameter) => [parameter.id, parameter.value]),
  );
  values.set(changedId, changedValue);
  return equation.evaluate((id) => requiredValue(values, id));
}

function state(
  points: SketchState["points"],
  entities: SketchEntity[],
  constraints: SketchConstraint[],
): SketchState {
  return { constraints, dimensions: [], entities, points, regions: [] };
}

function point(id: string, x: number, y: number): SketchState["points"][number] {
  return { id: pointId(id), x, y };
}

function entity(id: string): EntityConstraintTarget {
  return { entityId: entityId(id), kind: "entity" };
}

function pointTarget(id: string): PointConstraintTarget {
  return { kind: "point", pointId: pointId(id) };
}

function node(id: string, nodeKind: "arcStart" | "end" | "start"): NodeConstraintTarget {
  return { entityId: entityId(id), kind: "node", node: nodeKind };
}

function geometric(
  id: string,
  type:
    | "coincident"
    | "concentric"
    | "equal"
    | "fixed"
    | "horizontal"
    | "parallel"
    | "perpendicular"
    | "vertical",
  targets: readonly ReturnType<typeof entity>[] | readonly ReturnType<typeof pointTarget>[],
): SketchConstraint {
  if (type === "horizontal" || type === "vertical" || type === "fixed") {
    const target = targets[0];
    if (!target || target.kind !== "entity") throw new Error(`${type} test target is invalid`);
    return { id: constraintId(id), targets: [target], type };
  }
  if (type === "coincident") {
    const first = targets[0];
    const second = targets[1];
    if (!first || !second || first.kind !== "point" || second.kind !== "point")
      throw new Error("Coincident test targets are invalid");
    return { id: constraintId(id), targets: [first, second], type };
  }
  const first = targets[0];
  const second = targets[1];
  if (!first || !second || first.kind !== "entity" || second.kind !== "entity")
    throw new Error(`${type} test targets are invalid`);
  return { id: constraintId(id), targets: [first, second], type };
}

function driving(
  id: string,
  type: "angle" | "diameter" | "distance" | "horizontalDistance" | "radius" | "verticalDistance",
  targets: readonly ReturnType<typeof entity>[] | readonly ReturnType<typeof pointTarget>[],
  value: number,
): SketchConstraint {
  if (type === "radius" || type === "diameter") {
    const target = targets[0];
    if (!target || target.kind !== "entity") throw new Error(`${type} test target is invalid`);
    return { id: dimensionalConstraintId(id), mode: "driving", targets: [target], type, value };
  }
  const first = targets[0];
  const second = targets[1];
  if (!first || !second) throw new Error(`${type} test targets are invalid`);
  if (type === "angle") {
    if (first.kind !== "entity" || second.kind !== "entity")
      throw new Error("Angle test targets are invalid");
    return {
      id: dimensionalConstraintId(id),
      mode: "driving",
      targets: [first, second],
      type,
      value,
    };
  }
  if (first.kind !== "point" || second.kind !== "point")
    throw new Error(`${type} test targets are invalid`);
  return {
    id: dimensionalConstraintId(id),
    mode: "driving",
    targets: [first, second],
    type,
    value,
  };
}

function line(id: string, start: string, end: string): SketchEntity {
  return {
    construction: false,
    endPointId: pointId(end),
    id: entityId(id),
    kind: "line",
    startPointId: pointId(start),
  };
}

function circle(id: string, center: string, radius: number): SketchEntity {
  return {
    centerPointId: pointId(center),
    construction: false,
    id: entityId(id),
    kind: "circle",
    radius,
  };
}

function ellipse(id: string, center: string, radiusX: number, radiusY: number): SketchEntity {
  return {
    centerPointId: pointId(center),
    construction: false,
    id: entityId(id),
    kind: "ellipse",
    radiusX,
    radiusY,
  };
}

function arc(id: string, center: string, start: string, end: string): SketchEntity {
  return {
    centerPointId: pointId(center),
    construction: false,
    endPointId: pointId(end),
    id: entityId(id),
    kind: "arc",
    startPointId: pointId(start),
    sweepDirection: "positive",
  };
}

function bezier(
  id: string,
  start: string,
  control1: string,
  control2: string,
  end: string,
): SketchEntity {
  return {
    construction: false,
    control1PointId: pointId(control1),
    control2PointId: pointId(control2),
    endPointId: pointId(end),
    id: entityId(id),
    kind: "bezier",
    startPointId: pointId(start),
  };
}

it("differentiates point-line distance at each candidate, including moving line endpoints", () => {
  const sketch = state(
    [point("a", 1, 2), point("b", 7, 5), point("p", -2, 8)],
    [line("axis", "a", "b")],
    [
      {
        id: constraintId("gap"),
        type: "pointLineDistance",
        mode: "driving",
        side: 1,
        value: 5,
        targets: [pointTarget("p"), entity("axis")],
      },
    ],
  );
  const compilation = compileSolverEquations(sketch);
  expect(compilation.blocked).toBe(false);
  const equation = compilation.equations[0]!;
  const parameters = mapSketchSolverParameters(sketch);
  for (const displacement of [0, 2]) {
    const values = new Map(
      parameters.map((p) => [
        p.id,
        p.value + (p.id === `point:${pointId("b")}:x` ? displacement : 0),
      ]),
    );
    const value = (id: SolverParameterId) => values.get(id)!;
    for (const parameter of parameters) {
      const original = value(parameter.id);
      values.set(parameter.id, original + 1e-5);
      const plus = equation.evaluate(value);
      values.set(parameter.id, original - 1e-5);
      const minus = equation.evaluate(value);
      values.set(parameter.id, original);
      expect(equation.derivative!(parameter.id, value)).toBeCloseTo((plus - minus) / 2e-5, 8);
    }
  }
});
