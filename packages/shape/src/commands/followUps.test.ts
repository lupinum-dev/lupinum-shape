import { describe, expect, it } from "vitest";
import { followUpCommands } from "./followUps";
import { createDocument, createShapeDocument, type ShapeDocument } from "../model/shapeDocument";
import { resolveEntities } from "../model/resolveEntity";
import { entityId } from "../test/idHelpers";
import { sketchFixture, type FixtureResolvedSketchEntity } from "../test/sketchFixture";
import { applyCoreTransaction } from "../transactions/transactionApplier";
import { rebuildRegions } from "../geometry/regions";
import { executeCommand } from "./executeCommand";
import type { CoreCommand } from "./commandHandler";

const at = (x: number, y: number) => ({ kind: "new" as const, point: { x, y } });

function run(document: ShapeDocument, command: CoreCommand, serial = 100) {
  const result = executeCommand(document, command, {
    commandId: `test-${serial}`,
    idSerialInitial: serial,
  });
  expect(result.status).toBe("committed");
  if (result.status !== "committed") throw new Error(result.message);
  return result;
}

function settle(before: ShapeDocument, initial: ShapeDocument) {
  let after = initial;
  const results = [];
  // A bounded test loop catches repeated commands instead of hanging the suite.
  for (let step = 0; step < 10; step += 1) {
    const command = followUpCommands(before, after);
    if (!command) return { after, results };
    const result = run(after, command, 200 + step * 100);
    results.push(result);
    after = result.after;
  }
  throw new Error("Follow-ups did not terminate");
}

describe("followUpCommands", () => {
  const sourceId = entityId("source");
  it.each<{ name: string; source: FixtureResolvedSketchEntity; point: [number, number] }>([
    {
      name: "line",
      source: {
        id: sourceId,
        kind: "line",
        construction: false,
        start: { x: 0, y: 0 },
        end: { x: 10, y: 0 },
      },
      point: [5, 0],
    },
    {
      name: "arc",
      source: {
        id: sourceId,
        kind: "arc",
        construction: false,
        center: { x: 0, y: 0 },
        radius: 10,
        startAngle: 0,
        endAngle: Math.PI,
      },
      point: [0, 10],
    },
    {
      name: "circle",
      source: {
        id: sourceId,
        kind: "circle",
        construction: false,
        center: { x: 0, y: 0 },
        radius: 10,
      },
      point: [0, 10],
    },
    {
      name: "bezier",
      source: {
        id: sourceId,
        kind: "bezier",
        construction: false,
        start: { x: 0, y: 0 },
        control1: { x: 0, y: 10 },
        control2: { x: 10, y: 10 },
        end: { x: 10, y: 0 },
      },
      point: [5, 7.5],
    },
  ])("splits a $name at the new end point and terminates", ({ source, point: [x, y] }) => {
    const before = createShapeDocument(
      sketchFixture({ entities: [source], constraints: [], dimensions: [] }),
    );
    const drawn = run(before, {
      type: "createLine",
      payload: { construction: false, start: at(x, y), end: at(20, 20) },
    });
    const newLine = drawn.after.sketch.entities.at(-1)!;
    if (newLine.kind !== "line") throw new Error("Expected line");
    expect(followUpCommands(before, drawn.after)).toMatchObject({
      type: "splitEdge",
      payload: {
        entityId: sourceId,
        splitPointId: newLine.startPointId,
        parameter: source.kind === "circle" ? 0.25 : 0.5,
      },
    });
    const settled = settle(before, drawn.after);
    expect(settled.results).toHaveLength(1);
    expect(settled.after.sketch.entities).toHaveLength(3);
    const edges = settled.after.sketch.entities.filter((entity) => entity.id !== newLine.id);
    expect(
      edges.every(
        (edge) =>
          (edge.kind === "line" || edge.kind === "arc" || edge.kind === "bezier") &&
          (edge.startPointId === newLine.startPointId || edge.endPointId === newLine.startPointId),
      ),
    ).toBe(true);
    expect(followUpCommands(before, settled.after)).toBeNull();
    expect(applyCoreTransaction(settled.after, settled.results[0]!.transaction, "undo")).toEqual(
      drawn.after,
    );
  });

  it("splits both ends of a circle cut in successive follow-ups and then stops", () => {
    const before = run(createDocument(), {
      type: "createCircle",
      payload: { construction: false, center: at(0, 0), radius: 10 },
    }).after;
    const drawn = run(
      before,
      {
        type: "createLine",
        payload: { construction: false, start: at(10, 0), end: at(0, -10) },
      },
      200,
    ).after;
    const settled = settle(before, drawn);
    expect(settled.results).toHaveLength(2);
    expect(
      settled.after.sketch.entities.map((entity) => entity.kind).sort((a, b) => a.localeCompare(b)),
    ).toEqual(["arc", "arc", "arc", "line"]);
    expect(followUpCommands(before, settled.after)).toBeNull();
    let undone = settled.after;
    for (const result of [...settled.results].reverse())
      undone = applyCoreTransaction(undone, result.transaction, "undo");
    expect(undone).toEqual(drawn);
  });

  it("merges coincident new ends and finishes without losing either edge", () => {
    const before = createDocument();
    const after = createShapeDocument(
      sketchFixture({
        constraints: [],
        dimensions: [],
        entities: [
          {
            id: entityId("first"),
            kind: "line",
            construction: false,
            start: { x: 0, y: 0 },
            end: { x: 10, y: 0 },
          },
          {
            id: entityId("second"),
            kind: "line",
            construction: false,
            start: { x: 10, y: 0 },
            end: { x: 10, y: 10 },
          },
        ],
      }),
    );
    expect(followUpCommands(before, after)?.type).toBe("mergePoints");
    const settled = settle(before, after);
    expect(settled.results).toHaveLength(1);
    expect(settled.after.sketch.points).toHaveLength(3);
    expect(resolveEntities(settled.after.sketch).map((entity) => entity.id)).toEqual([
      entityId("first"),
      entityId("second"),
    ]);
  });

  it("adopts a new hole once per classic region, skips area fills, and excludes outlines within existing holes", () => {
    const outer = run(createDocument(), {
      type: "createRectangle",
      payload: { construction: false, first: at(0, 0), second: at(100, 100) },
    }).after;
    const outerId = outer.sketch.entities[0]!.id;
    const before = run(
      outer,
      {
        type: "createRegion",
        payload: {
          outerSeedEntityId: outerId,
          holeSeedEntityIds: [],
          fill: "#123456",
          fillRule: "evenodd",
          outerSeedDirection: "forward",
        },
      },
      200,
    ).after;
    const drawn = run(
      before,
      { type: "createCircle", payload: { construction: false, center: at(50, 50), radius: 20 } },
      400,
    ).after;
    const circleId = drawn.sketch.entities.at(-1)!.id;
    expect(followUpCommands(before, drawn)).toEqual({
      type: "setRegionIntent",
      payload: {
        fill: "#123456",
        fillRule: "evenodd",
        outerSeedEntityId: outerId,
        outerSeedDirection: "forward",
        regionId: before.sketch.regions[0]!.id,
        holeSeedEntityIds: [circleId],
      },
    });
    const settled = settle(before, drawn);
    expect(settled.results).toHaveLength(1);
    expect(settled.after.sketch.regions.map((region) => region.holeSeedEntityIds)).toEqual([
      [circleId],
    ]);
    expect(rebuildRegions(settled.after.sketch).diagnostics).toEqual([]);
    const nested = run(
      settled.after,
      { type: "createCircle", payload: { construction: false, center: at(50, 50), radius: 5 } },
      800,
    ).after;
    expect(followUpCommands(settled.after, nested)).toBeNull();
    const areaDoc = {
      ...drawn,
      sketch: {
        ...drawn.sketch,
        regions: drawn.sketch.regions.map((region) => ({
          ...region,
          area: { inside: [{ entityId: outerId }], outside: [] },
        })),
      },
    };
    expect(followUpCommands(before, areaDoc)).toBeNull();
  });

  it("does nothing for an unrelated edit or a construction end on an edge", () => {
    const before = run(createDocument(), {
      type: "createLine",
      payload: { construction: false, start: at(0, 0), end: at(10, 0) },
    }).after;
    expect(followUpCommands(before, { ...before, title: "Renamed" })).toBeNull();
    const after = run(
      before,
      { type: "createLine", payload: { construction: true, start: at(5, 0), end: at(5, 10) } },
      200,
    ).after;
    expect(followUpCommands(before, after)).toBeNull();
  });
});
