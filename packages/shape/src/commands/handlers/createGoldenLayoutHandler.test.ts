import { describe, expect, it } from "@effect/vitest";
import { Console, Effect, Schema } from "effect";
import { analyzeSketchConstraints } from "../../constraints/analyzeSketchConstraints";
import { goldenLayout } from "../../geometry/goldenLayout";
import { distance } from "../../geometry/vector";
import { resolveEntities } from "../../model/resolveEntity";
import { createDocument } from "../../model/shapeDocument";
import type { SketchPoint } from "../../model/point";
import { CoreCommandSchema } from "../../schema/coreCommand";
import { executeCommand } from "../executeCommand";
import type { CreateGoldenLayoutPayload } from "./createGoldenLayoutHandler";

const phi = (1 + Math.sqrt(5)) / 2;
const payload: CreateGoldenLayoutPayload = {
  corner: { x: 10, y: 20 },
  width: 300,
  toward: { x: 1, y: 1 },
  levels: 6,
};

function create(input = payload) {
  const result = executeCommand(
    createDocument(),
    { type: "createGoldenLayout", payload: input },
    {
      commandId: "golden-create",
      idSerialInitial: 1,
    },
  );
  expect(result.status, JSON.stringify(result.diagnostics)).toBe("committed");
  if (result.status !== "committed") throw new Error(result.message);
  return result;
}

function expectPoint(actual: SketchPoint, expected: SketchPoint) {
  expect(Math.abs(actual.x - expected.x)).toBeLessThanOrEqual(1e-6);
  expect(Math.abs(actual.y - expected.y)).toBeLessThanOrEqual(1e-6);
}

describe("createGoldenLayout", () => {
  it.live("creates the golden layout with only two translation freedoms and no conflicts", () =>
    Effect.gen(function* () {
      const result = create();
      const sketch = result.after.sketch;
      const analysis = analyzeSketchConstraints(sketch);
      expect(analysis).toEqual({
        degreesOfFreedom: 2,
        status: "under-constrained",
        conflictConstraintIds: [],
        locallyRedundantConstraintIds: [],
      });
      yield* Console.log(
        `Golden layout: DOF=${analysis.degreesOfFreedom}, conflicts=${analysis.conflictConstraintIds.length}`,
      );
      const expected = goldenLayout(payload.corner, payload.width, payload.toward, payload.levels);
      const entities = resolveEntities(sketch);
      const lines = entities.filter((entity) => entity.kind === "line");
      const arcs = entities.filter((entity) => entity.kind === "arc");
      expect(lines).toHaveLength(expected.lines.length);
      expect(arcs).toHaveLength(expected.arcs.length);
      for (const [index, line] of lines.entries()) {
        expectPoint(line.start, expected.lines[index]![0]);
        expectPoint(line.end, expected.lines[index]![1]);
      }
      for (const [index, arc] of arcs.entries()) {
        expectPoint(arc.center, expected.arcs[index]!.center);
        expectPoint(arc.start, expected.arcs[index]!.start);
        expectPoint(arc.end, expected.arcs[index]!.end);
        expect(arc.sweepDirection).toBe(expected.arcs[index]!.sweep);
      }
      expect(entities.every((entity) => entity.construction)).toBe(true);
      expect(new Set(sketch.points.map(({ x, y }) => `${x},${y}`)).size).toBe(sketch.points.length);
      expect(sketch.points).toHaveLength(4 + 2 * payload.levels!);
      expect(result.transaction.changedEntityIds).toEqual(
        sketch.entities.map((entity) => entity.id),
      );
    }),
  );

  it.each([
    { toward: { x: 1, y: 1 }, levels: 6 },
    { toward: { x: -1, y: 1 }, levels: 6 },
    { toward: { x: 1, y: -1 }, levels: 6 },
    { toward: { x: -1, y: -1 }, levels: 6 },
    { toward: { x: 1, y: 1 }, levels: 1 },
    { toward: { x: 1, y: 1 }, levels: 12 },
  ] as const)("resizes every square and arc from one dimension: %j", ({ toward, levels }) => {
    const created = create({ ...payload, toward, levels, name: "layoutWidth" });
    const dimension = created.after.sketch.dimensions.find(
      (current) => current.name === "layoutWidth",
    )!;
    const result = executeCommand(
      created.after,
      { type: "editDimension", payload: { dimensionId: dimension.id, value: 500 } },
      { commandId: "golden-edit", idSerialInitial: 1000 },
    );
    expect(result.status, JSON.stringify(result.diagnostics)).toBe("committed");
    if (result.status !== "committed") throw new Error(result.message);
    const entities = resolveEntities(result.after.sketch);
    const lines = entities.filter((entity) => entity.kind === "line");
    const arcs = entities.filter((entity) => entity.kind === "arc");
    expect(distance(lines[0]!.start, lines[0]!.end)).toBeCloseTo(500, 6);
    expect(distance(lines[1]!.start, lines[1]!.end)).toBeCloseTo(500 / phi, 6);
    expect(arcs[levels - 1]!.radius).toBeCloseTo(500 / phi ** levels, 6);
    expectPoint(lines[0]!.start, payload.corner);
    const expected = goldenLayout(payload.corner, 500, toward, levels);
    for (const [index, line] of lines.entries()) {
      expectPoint(line.start, expected.lines[index]![0]);
      expectPoint(line.end, expected.lines[index]![1]);
    }
    for (const [index, arc] of arcs.entries()) {
      expectPoint(arc.center, expected.arcs[index]!.center);
      expectPoint(arc.start, expected.arcs[index]!.start);
      expectPoint(arc.end, expected.arcs[index]!.end);
      expect(arc.radius).toBeCloseTo(500 / phi ** (index + 1), 6);
    }
    expect(analyzeSketchConstraints(result.after.sketch)).toMatchObject({
      degreesOfFreedom: 2,
      conflictConstraintIds: [],
      locallyRedundantConstraintIds: [],
    });
  });

  it("defaults to eight levels and the golden dimension name", () => {
    const { levels: _levels, ...defaults } = payload;
    const result = create(defaults);
    expect(result.after.sketch.entities.filter((entity) => entity.kind === "arc")).toHaveLength(8);
    expect(result.after.sketch.dimensions[0]!.name).toBe("golden");
    expect(analyzeSketchConstraints(result.after.sketch).degreesOfFreedom).toBe(2);
  });

  it.each([{ width: 0 }, { levels: 13 }, { levels: 0 }, { levels: 1.5 }])(
    "rejects an invalid payload %j",
    (invalid) => {
      expect(
        Schema.decodeUnknownOption(CoreCommandSchema)({
          type: "createGoldenLayout",
          payload: { ...payload, ...invalid },
        })._tag,
      ).toBe("None");
    },
  );
});
