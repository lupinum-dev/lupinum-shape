import { describe, expect, it } from "vitest";
import { createShapeDocument, type ShapeDocument } from "../../model/shapeDocument";
import type { SketchConstraint } from "../../model/constraint";
import { resolveEntities } from "../../model/resolveEntity";
import { sketchFixture, type FixtureResolvedSketchEntity } from "../../test/sketchFixture";
import { constraintId, entityId } from "../../test/idHelpers";
import { applyCoreTransaction } from "../../transactions/transactionApplier";
import { executeCommand } from "../executeCommand";
import { makeIdSequencer } from "../idSequencer";
import { applyModifyLine } from "./modifyLineHandler";

describe("modifyLine", () => {
  it("trims either endpoint and a twice-crossed middle with exact inverse evidence", () => {
    const before = document([
      line("source", 0, 0, 10, 0),
      line("left", 2, -2, 2, 2),
      line("right", 8, -2, 8, 2),
    ]);
    const middle = executeCommand(
      before,
      {
        payload: { operation: "trim", pickParameter: 0.5, targetEntityId: entityId("source") },
        type: "modifyLine",
      },
      { commandId: "trim-middle", idSerialInitial: 20 },
    );
    expect(middle.status).toBe("committed");
    if (middle.status !== "committed") return;
    expect(middle.transaction.patches.map((patch) => patch.kind)).toEqual([
      "pointAdd",
      "pointAdd",
      "entityRemove",
      "entityAdd",
      "entityAdd",
    ]);
    expect(
      resolveEntities(middle.after.sketch)
        .filter((entity) => entity.id !== "left" && entity.id !== "right")
        .map((entity) =>
          entity.kind === "line" ? [entity.start.x, entity.end.x] : [Number.NaN, Number.NaN],
        ),
    ).toEqual([
      [0, 2],
      [8, 10],
    ]);
    expect(applyCoreTransaction(middle.after, middle.transaction, "undo")).toEqual(before);
    expect(applyCoreTransaction(before, middle.transaction, "redo")).toEqual(middle.after);

    for (const [pickParameter, expected] of [
      [0.1, [2, 10]],
      [0.9, [0, 8]],
    ] as const) {
      const result = executeCommand(
        before,
        {
          payload: { operation: "trim", pickParameter, targetEntityId: entityId("source") },
          type: "modifyLine",
        },
        { commandId: `trim-${pickParameter}`, idSerialInitial: 30 },
      );
      expect(result.status).toBe("committed");
      if (result.status !== "committed") continue;
      const survivor = resolveEntities(result.after.sketch).find(
        (entity) => entity.id !== "left" && entity.id !== "right",
      );
      expect(survivor).toMatchObject({
        kind: "line",
        start: { x: expected[0] },
        end: { x: expected[1] },
      });
    }
  });

  it("extends the picked endpoint to the nearest Line boundary independent of document order", () => {
    for (const boundaries of [
      [line("far", 10, -2, 10, 2), line("near", 6, -2, 6, 2)],
      [line("near", 6, -2, 6, 2), line("far", 10, -2, 10, 2)],
    ]) {
      const before = document([line("source", 0, 0, 4, 0), ...boundaries]);
      const result = executeCommand(
        before,
        {
          payload: { operation: "extend", pickParameter: 0.9, targetEntityId: entityId("source") },
          type: "modifyLine",
        },
        { commandId: "extend-nearest", idSerialInitial: 40 },
      );
      expect(result.status).toBe("committed");
      if (result.status !== "committed") continue;
      const extended = resolveEntities(result.after.sketch).find(
        (entity) => entity.id !== "near" && entity.id !== "far",
      );
      expect(extended).toMatchObject({ kind: "line", start: { x: 0 }, end: { x: 6 } });
      expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
    }
  });

  it("extends through the canonical command to Circle, tangent Circle, Arc, and Bezier boundaries", () => {
    const cases: readonly {
      readonly boundary: FixtureResolvedSketchEntity;
      readonly expectedX: number;
    }[] = [
      { boundary: circle("circle", 8, 0, 1), expectedX: 7 },
      { boundary: circle("tangent", 6, 1, 1), expectedX: 6 },
      { boundary: arc("arc", 8, 0, 1), expectedX: 7 },
      { boundary: bezier("bezier", 6), expectedX: 6 },
    ];
    for (const { boundary, expectedX } of cases) {
      const before = document([line("source", 0, 0, 4, 0), boundary]);
      const result = executeCommand(
        before,
        {
          payload: { operation: "extend", pickParameter: 0.9, targetEntityId: entityId("source") },
          type: "modifyLine",
        },
        { commandId: `extend-${boundary.id}`, idSerialInitial: 45 },
      );
      expect(result.status).toBe("committed");
      if (result.status !== "committed") continue;
      const extended = resolveEntities(result.after.sketch).find(
        (entity) => entity.id !== boundary.id,
      );
      expect(extended).toMatchObject({ kind: "line", start: { x: 0 }, end: { x: expectedX } });
      expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
    }
  });

  it("removes a complete unrestrained closed-loop edge without moving welded neighbors", () => {
    const before = document([
      line("target", 0, 0, 10, 0),
      line("left", 0, 0, 0, 5),
      line("right", 10, 0, 10, 5),
      line("top", 0, 5, 10, 5),
    ]);
    const result = executeCommand(
      before,
      {
        payload: { operation: "trim", pickParameter: 0.5, targetEntityId: entityId("target") },
        type: "modifyLine",
      },
      { commandId: "trim-whole-edge", idSerialInitial: 50 },
    );
    expect(result.status).toBe("committed");
    if (result.status !== "committed") return;
    expect(result.after.sketch.entities.map(({ id }) => id)).toEqual([
      entityId("left"),
      entityId("right"),
      entityId("top"),
    ]);
    expect(resolveEntities(result.after.sketch)).toMatchObject([
      { start: { x: 0, y: 0 }, end: { x: 0, y: 5 } },
      { start: { x: 10, y: 0 }, end: { x: 10, y: 5 } },
      { start: { x: 0, y: 5 }, end: { x: 10, y: 5 } },
    ]);
  });

  it("rejects locks, Regions, constraints, tangencies, overlap, and malformed picks atomically", () => {
    const base = document([line("source", 0, 0, 10, 0), line("cut", 5, -2, 5, 2)]);
    const source = base.sketch.entities.find(({ id }) => id === "source");
    if (!source || source.kind !== "line") throw new Error("Expected source Line");
    const locked = {
      ...base,
      sketch: {
        ...base.sketch,
        entities: base.sketch.entities.map((entity) =>
          entity.id === source.id ? { ...entity, locked: true } : entity,
        ),
      },
    };
    const overlap = document([line("source", 0, 0, 10, 0), line("overlap", 2, 0, 8, 0)]);
    const tangent = document([line("source", -5, 0, 5, 0), circle("tangent", 0, 2, 2)]);
    const cases: readonly [ShapeDocument, "extend" | "trim", number][] = [
      [locked, "trim", 0.2],
      [overlap, "trim", 0.5],
      [tangent, "trim", 0.5],
      [base, "trim", Number.NaN],
      [base, "extend", 0.5],
    ];
    for (const [candidate, operation, pickParameter] of cases) {
      const sequencer = makeIdSequencer(80);
      const outcome = applyModifyLine(
        candidate,
        { operation, pickParameter, targetEntityId: entityId("source") },
        sequencer,
      );
      expect(outcome.ok).toBe(false);
      expect(outcome.patches).toEqual([]);
      expect(sequencer.snapshot()).toEqual({ next: 80 });
    }
  });

  it("repairs axis intent onto every survivor and rejects intent on a removed endpoint", () => {
    const base = document([
      line("source", 0, 0, 10, 0),
      line("left", 2, -2, 2, 2),
      line("right", 8, -2, 8, 2),
      line("other", -2, 0, 0, 0),
    ]);
    const horizontal: SketchConstraint = {
      id: constraintId("horizontal"),
      targets: [{ entityId: entityId("source"), kind: "entity" }],
      type: "horizontal",
    };
    const constrained: ShapeDocument = {
      ...base,
      sketch: { ...base.sketch, constraints: [horizontal] },
    };
    const repaired = executeCommand(
      constrained,
      {
        payload: { operation: "trim", pickParameter: 0.5, targetEntityId: entityId("source") },
        type: "modifyLine",
      },
      { commandId: "trim-repair-axis", idSerialInitial: 90 },
    );
    expect(repaired.status).toBe("committed");
    if (repaired.status === "committed") {
      expect(repaired.after.sketch.constraints).toHaveLength(2);
      expect(repaired.after.sketch.constraints.map(({ type }) => type)).toEqual([
        "horizontal",
        "horizontal",
      ]);
      expect(applyCoreTransaction(repaired.after, repaired.transaction, "undo")).toEqual(
        constrained,
      );
    }

    const tangent: SketchConstraint = {
      id: constraintId("tangent"),
      targets: [
        { entityId: entityId("source"), kind: "node", node: "start" },
        { entityId: entityId("other"), kind: "node", node: "end" },
      ],
      type: "tangent",
    };
    const losesEndpoint: ShapeDocument = {
      ...base,
      sketch: { ...base.sketch, constraints: [tangent] },
    };
    const sequencer = makeIdSequencer(100);
    const rejected = applyModifyLine(
      losesEndpoint,
      { operation: "trim", pickParameter: 0.1, targetEntityId: entityId("source") },
      sequencer,
    );
    expect(rejected).toMatchObject({
      message: "Constraint tangent loses its start endpoint",
      ok: false,
      patches: [],
    });
    expect(sequencer.snapshot()).toEqual({ next: 100 });
  });
});

function document(entities: readonly FixtureResolvedSketchEntity[]) {
  return createShapeDocument(sketchFixture({ constraints: [], dimensions: [], entities }));
}

function line(id: string, startX: number, startY: number, endX: number, endY: number) {
  return {
    construction: false,
    end: { x: endX, y: endY },
    id: entityId(id),
    kind: "line" as const,
    start: { x: startX, y: startY },
  };
}

function circle(id: string, centerX: number, centerY: number, radius: number) {
  return {
    center: { x: centerX, y: centerY },
    construction: false,
    id: entityId(id),
    kind: "circle" as const,
    radius,
  };
}

function arc(id: string, centerX: number, centerY: number, radius: number) {
  return {
    center: { x: centerX, y: centerY },
    construction: false,
    endAngle: Math.PI * 2,
    id: entityId(id),
    kind: "arc" as const,
    radius,
    startAngle: Math.PI,
    sweepDirection: "positive" as const,
  };
}

function bezier(id: string, x: number) {
  return {
    construction: false,
    control1: { x, y: -1 },
    control2: { x, y: 1 },
    end: { x, y: 2 },
    id: entityId(id),
    kind: "bezier" as const,
    start: { x, y: -2 },
  };
}
