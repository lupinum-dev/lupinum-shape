import { describe, expect, it } from "vitest";
import { unsafeBrandEntityId, unsafeBrandPointId } from "../model/ids";
import type { MutableSketchState } from "../model/mutableSketch";
import { cloneSketchState } from "../model/sketch";
import { resolveEntities } from "../model/resolveEntity";
import { buildArrangement, containingLoopsFromEntities } from "./arrangement";

type XY = readonly [number, number];
type Input = { id: string; construction?: boolean; hidden?: boolean } & (
  | { kind: "circle"; center: XY; radius: number }
  | { kind: "line"; start: XY; end: XY }
  | { kind: "bezier"; start: XY; control1: XY; control2: XY; end: XY }
  | { kind: "arc"; center: XY; start: XY; end: XY; sweepDirection: "positive" | "negative" }
);
function sketch(inputs: readonly Input[]): MutableSketchState {
  const state: MutableSketchState = {
    points: [],
    entities: [],
    constraints: [],
    dimensions: [],
    regions: [],
  };
  const point = ([x, y]: XY) => {
    const id = unsafeBrandPointId(`${x},${y}`);
    if (!state.points.some((p) => p.id === id)) state.points.push({ id, x, y });
    return id;
  };
  state.entities = inputs.map((input) => {
    const base = {
      id: unsafeBrandEntityId(input.id),
      construction: input.construction ?? false,
      ...(input.hidden ? { hidden: true } : {}),
    };
    if (input.kind === "circle")
      return { ...base, kind: "circle", centerPointId: point(input.center), radius: input.radius };
    const endpoints = { startPointId: point(input.start), endPointId: point(input.end) };
    if (input.kind === "line") return { ...base, ...endpoints, kind: "line" };
    if (input.kind === "arc")
      return {
        ...base,
        ...endpoints,
        kind: "arc",
        centerPointId: point(input.center),
        sweepDirection: input.sweepDirection,
      };
    return {
      ...base,
      ...endpoints,
      kind: "bezier",
      control1PointId: point(input.control1),
      control2PointId: point(input.control2),
    };
  });
  return state;
}
const square: readonly Input[] = [
  { id: "top", kind: "line", start: [0, 0], end: [100, 0] },
  { id: "right", kind: "line", start: [100, 0], end: [100, 100] },
  { id: "bottom", kind: "line", start: [100, 100], end: [0, 100] },
  { id: "left", kind: "line", start: [0, 100], end: [0, 0] },
];
const circles = (distance: number): Input[] => [
  { id: "a", kind: "circle", center: [0, 0], radius: 60 },
  { id: "b", kind: "circle", center: [distance, 0], radius: 60 },
];
function expectRelative(actual: number, expected: number) {
  expect(Math.abs(actual - expected) / expected).toBeLessThan(1e-6);
}

describe("drawn-edge arrangement", () => {
  // Wrong behavior: missing crossings, a zero-area tangent face, or polygonal area error.
  it.each([
    {
      name: "overlapping circles",
      inputs: circles(70),
      areas: (() => {
        const lens = 7200 * Math.acos(70 / 120) - 35 * Math.sqrt(14400 - 4900);
        return [lens, 3600 * Math.PI - lens, 3600 * Math.PI - lens];
      })(),
    },
    { name: "touching circles", inputs: circles(120), areas: [3600 * Math.PI, 3600 * Math.PI] },
    {
      name: "internally touching circles",
      inputs: [
        { id: "outer", kind: "circle", center: [0, 0], radius: 60 },
        { id: "inner", kind: "circle", center: [40, 0], radius: 20 },
      ],
      areas: [400 * Math.PI, 3200 * Math.PI],
    },
    {
      name: "square crossed on one side",
      inputs: [...square, { id: "circle", kind: "circle", center: [100, 50], radius: 20 }],
      areas: [200 * Math.PI, 200 * Math.PI, 10000 - 200 * Math.PI],
    },
    {
      name: "nested circles",
      inputs: [
        { id: "outer", kind: "circle", center: [0, 0], radius: 60 },
        { id: "inner", kind: "circle", center: [0, 0], radius: 20 },
      ],
      areas: [400 * Math.PI, 3200 * Math.PI],
    },
  ] satisfies readonly { name: string; inputs: readonly Input[]; areas: readonly number[] }[])(
    "derives exact areas for $name",
    ({ inputs, areas }) => {
      const state = sketch(inputs),
        before = cloneSketchState(state);
      const result = buildArrangement(state);
      expect(result.diagnostics).toEqual([]);
      expect(result.faces).toHaveLength(areas.length);
      const actual = result.faces.map((face) => face.area).sort((a, b) => a - b);
      const expected = [...areas].sort((a, b) => a - b);
      actual.forEach((area, i) => expectRelative(area, expected[i]!));
      for (const face of result.faces) {
        expect(face.area).toBeGreaterThan(0);
        expect(
          containingLoopsFromEntities(resolveEntities(state), face.samplePoint).length,
        ).toBeGreaterThan(0);
        expect(
          face.d.match(/[MLACZ]/g)?.filter((command) => command !== "M" && command !== "Z"),
        ).toEqual(face.pieces.map((piece) => ({ line: "L", arc: "A", bezier: "C" })[piece.kind]));
        expect(face.d).not.toMatch(/[QHVT]/);
      }
      expect(state).toEqual(before);
    },
  );

  // Wrong behavior: flattened cubics lose area, or an open edge produces a spurious face.
  it("splits an S-curve and its closure against a circle, conserving the union area", () => {
    const state = sketch([
      { id: "circle", kind: "circle", center: [0, 0], radius: 60 },
      {
        id: "s",
        kind: "bezier",
        start: [-80, 0],
        control1: [-80, 120],
        control2: [80, -120],
        end: [80, 0],
      },
      { id: "chord", kind: "line", start: [80, 0], end: [-80, 0] },
    ]);
    const result = buildArrangement(state);
    expect(result.diagnostics).toEqual([]);
    expect(result.faces).toHaveLength(6);
    // Independent analytic integral y dx for the left lobe, minus a circle cap.
    const x = (t: number) => -80 + 480 * t ** 2 - 320 * t ** 3;
    const y = (t: number) => 360 * t - 1080 * t ** 2 + 720 * t ** 3;
    let lo = 0,
      hi = 0.5;
    for (let i = 0; i < 60; i++) {
      const t = (lo + hi) / 2;
      if (x(t) ** 2 + y(t) ** 2 > 3600) lo = t;
      else hi = t;
    }
    const t = (lo + hi) / 2,
      endX = x(t);
    const integral = 115200 * t ** 3 - 345600 * t ** 4 + 345600 * t ** 5 - 115200 * t ** 6;
    const cap =
      (endX * Math.sqrt(3600 - endX ** 2) + 3600 * (Math.asin(endX / 60) + Math.PI / 2)) / 2;
    expectRelative(
      result.faces.reduce((sum, face) => sum + face.area, 0),
      3600 * Math.PI + 2 * (integral - cap),
    );
    expect(result.faces.some((face) => face.d.includes("C ") && face.d.includes("A "))).toBe(true);
    for (const face of result.faces)
      expect(
        containingLoopsFromEntities(resolveEntities(state), face.samplePoint).length,
      ).toBeGreaterThan(0);
  });

  // Wrong behavior: changing graph insertion order or adding distant geometry changes existing fills' ids.
  it("keeps face identities after unrelated additions and source reordering", () => {
    const before = buildArrangement(sketch(circles(70))).faces;
    const after = buildArrangement(
      sketch([
        { id: "far", kind: "circle", center: [-5000, 1000], radius: 5 },
        ...circles(70).reverse(),
      ]),
    ).faces;
    expect(after.filter((face) => !face.pieces.some((piece) => piece.entityId === "far"))).toEqual(
      before,
    );
  });

  // Wrong behavior: cubic/cubic crossings are found but not split into usable face edges.
  it("traces three exact faces between two crossing cubics", () => {
    const state = sketch([
      {
        id: "parabola",
        kind: "bezier",
        start: [-1, 1],
        control1: [-1 / 3, -1 / 3],
        control2: [1 / 3, -1 / 3],
        end: [1, 1],
      },
      {
        id: "straight",
        kind: "bezier",
        start: [-1, 0.25],
        control1: [-1 / 3, 0.25],
        control2: [1 / 3, 0.25],
        end: [1, 0.25],
      },
      { id: "left", kind: "line", start: [-1, 0.25], end: [-1, 1] },
      { id: "right", kind: "line", start: [1, 1], end: [1, 0.25] },
    ]);
    const result = buildArrangement(state);
    expect(result.diagnostics).toEqual([]);
    expect(result.faces).toHaveLength(3);
    result.faces.forEach((face) => {
      expectRelative(face.area, 1 / 6);
      expect(face.d).toContain("C ");
    });
  });

  // Wrong behavior: independent intersection calculations produce separate vertices at one crossing.
  it("merges a cubic, line and diagonal at a three-way crossing", () => {
    const result = buildArrangement(
      sketch([
        ...square,
        { id: "diagonal", kind: "line", start: [0, 0], end: [100, 100] },
        { id: "horizontal", kind: "line", start: [0, 33], end: [100, 33] },
        {
          id: "vertical",
          kind: "bezier",
          start: [33, 0],
          control1: [33, 0],
          control2: [33, 100],
          end: [33, 100],
        },
      ]),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.faces).toHaveLength(6);
    expectRelative(
      result.faces.reduce((sum, face) => sum + face.area, 0),
      10000,
    );
  });

  // Wrong behavior: a self-crossing cubic's closed lobe is lost with its dangling ends.
  it("retains a cubic's self-crossing lobe", () => {
    const result = buildArrangement(
      sketch([
        {
          id: "loop",
          kind: "bezier",
          start: [0, 0],
          control1: [2, 3],
          control2: [-2, 3],
          end: [1, 0],
        },
      ]),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.faces).toHaveLength(1);
    expect(result.faces[0]!.area).toBeGreaterThan(0);
    expect(result.faces[0]!.pieces).toHaveLength(1);
    expect(result.faces[0]!.d).toContain("C ");
  });

  // Wrong behavior: adjacent arcs on one carrier are reported as overlaps or as two circles.
  it("joins adjacent semicircular arcs without an overlap diagnostic", () => {
    const result = buildArrangement(
      sketch([
        {
          id: "upper",
          kind: "arc",
          center: [0, 0],
          start: [-60, 0],
          end: [60, 0],
          sweepDirection: "positive",
        },
        {
          id: "lower",
          kind: "arc",
          center: [0, 0],
          start: [60, 0],
          end: [-60, 0],
          sweepDirection: "positive",
        },
      ]),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.faces).toHaveLength(1);
    expectRelative(result.faces[0]!.area, 3600 * Math.PI);
  });

  // Wrong behavior: hidden/helper outlines, or derived corner arcs, change live boolean regions.
  it("ignores hidden and construction entities, corner roundings, dangling edges and bridges", () => {
    const state = sketch([
      ...square,
      { id: "hidden", kind: "circle", center: [100, 50], radius: 20, hidden: true },
      { id: "helper", kind: "circle", center: [0, 50], radius: 20, construction: true },
      { id: "tail", kind: "line", start: [0, 0], end: [-50, 0] },
      { id: "other", kind: "circle", center: [200, 0], radius: 10 },
      { id: "bridge", kind: "line", start: [100, 0], end: [190, 0] },
    ]);
    state.points = state.points.map((p) => ({ ...p, corner: { radius: 10 } }));
    const result = buildArrangement(state);
    expect(result.diagnostics).toEqual([]);
    expect(result.faces.map((face) => face.area).sort((a, b) => a - b)).toEqual([
      100 * Math.PI,
      10000,
    ]);
    expect(
      result.faces
        .flatMap((face) => face.pieces)
        .some((piece) => ["tail", "bridge", "helper", "hidden"].includes(piece.entityId)),
    ).toBe(false);
  });

  // Wrong behavior: an arc is extended to a circle, or exact C/A paths disappear after curve crossings.
  it.each(["positive", "negative"] as const)(
    "keeps %s arc pieces when crossing a cubic",
    (sweepDirection) => {
      const state = sketch([
        { id: "arc", kind: "arc", center: [0, 0], start: [-60, 0], end: [60, 0], sweepDirection },
        { id: "diameter", kind: "line", start: [60, 0], end: [-60, 0] },
        {
          id: "curve",
          kind: "bezier",
          start: [-80, -20],
          control1: [-25, -20],
          control2: [25, -20],
          end: [80, -20],
        },
      ]);
      const result = buildArrangement(state);
      expect(result.diagnostics).toEqual([]);
      expect(result.faces).toHaveLength(sweepDirection === "positive" ? 2 : 1);
      expectRelative(
        result.faces.reduce((sum, face) => sum + face.area, 0),
        1800 * Math.PI,
      );
      expect(result.faces.every((face) => face.d.includes("A "))).toBe(true);
      expect(result.faces.some((face) => face.d.includes("C "))).toBe(
        sweepDirection === "positive",
      );
    },
  );

  // Wrong behavior: loop membership includes its boundary or misses curved source loops.
  it.each([
    { point: { x: 35, y: 0 }, seeds: ["a", "b"] },
    { point: { x: -50, y: 0 }, seeds: ["a"] },
    { point: { x: 60, y: 0 }, seeds: ["b"] },
    { point: { x: 500, y: 0 }, seeds: [] },
  ])("returns source loops at $point", ({ point, seeds }) => {
    expect(
      containingLoopsFromEntities(resolveEntities(sketch(circles(70))), point).map(
        (loop) => loop.entityIds[0],
      ),
    ).toEqual(seeds);
  });
});
