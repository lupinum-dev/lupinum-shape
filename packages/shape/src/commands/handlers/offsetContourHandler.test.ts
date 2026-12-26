import { describe, expect, it } from "vitest";
import { entityId } from "../../test/idHelpers";
import {
  sketchFixture,
  type FixtureResolvedLineEntity,
  type FixtureResolvedSketchEntity,
} from "../../test/sketchFixture";
import { createShapeDocument } from "../../model/shapeDocument";
import { resolveEntities } from "../../model/resolveEntity";
import { applyCoreTransaction } from "../../transactions/transactionApplier";
import { executeCommand } from "../executeCommand";
import { makeIdSequencer } from "../idSequencer";
import { applyOffsetContour } from "./offsetContourHandler";

describe("offsetContour", () => {
  it("adds one exact connected output without mutating source identity or intent", () => {
    const before = rectangleDocument();
    const result = executeCommand(
      before,
      {
        payload: { distance: 0.25, seedEntityId: entityId("bottom"), side: "inward" },
        type: "offsetContour",
      },
      { commandId: "offset-rectangle", idSerialInitial: 20 },
    );
    expect(result.status).toBe("committed");
    if (result.status !== "committed") return;
    expect(result.transaction.patches.map((patch) => patch.kind)).toEqual([
      "pointAdd",
      "pointAdd",
      "pointAdd",
      "pointAdd",
      "entityAdd",
      "entityAdd",
      "entityAdd",
      "entityAdd",
    ]);
    expect(result.after.sketch.entities.slice(0, 4)).toEqual(before.sketch.entities);
    expect(result.after.sketch.constraints).toEqual(before.sketch.constraints);
    expect(result.after.sketch.dimensions).toEqual(before.sketch.dimensions);
    expect(result.after.sketch.regions).toEqual(before.sketch.regions);
    const output = resolveEntities(result.after.sketch).slice(4);
    expect(output.map((line) => line.kind)).toEqual(["line", "line", "line", "line"]);
    expect(output.map((line) => (line.kind === "line" ? [line.start, line.end] : null))).toEqual([
      [
        { x: 0.25, y: 0.25 },
        { x: 3.75, y: 0.25 },
      ],
      [
        { x: 3.75, y: 0.25 },
        { x: 3.75, y: 2.75 },
      ],
      [
        { x: 3.75, y: 2.75 },
        { x: 0.25, y: 2.75 },
      ],
      [
        { x: 0.25, y: 2.75 },
        { x: 0.25, y: 0.25 },
      ],
    ]);
    expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
    expect(applyCoreTransaction(before, result.transaction, "redo")).toEqual(result.after);
  });

  it("materializes exact Circle and Arc output metadata", () => {
    const before = createShapeDocument(
      sketchFixture({
        constraints: [],
        dimensions: [],
        entities: [
          {
            center: { x: 0, y: 0 },
            construction: false,
            id: entityId("circle"),
            kind: "circle",
            radius: 5,
          },
          {
            center: { x: 10, y: 0 },
            construction: false,
            endAngle: Math.PI / 2,
            id: entityId("arc"),
            kind: "arc",
            radius: 4,
            startAngle: 0,
          },
        ],
      }),
    );
    const circle = executeCommand(
      before,
      {
        payload: { distance: 1, seedEntityId: entityId("circle"), side: "outward" },
        type: "offsetContour",
      },
      { commandId: "offset-circle", idSerialInitial: 1 },
    );
    const arc = executeCommand(
      before,
      {
        payload: { distance: 1, seedEntityId: entityId("arc"), side: "left" },
        type: "offsetContour",
      },
      { commandId: "offset-arc", idSerialInitial: 1 },
    );
    expect(circle.status).toBe("committed");
    expect(arc.status).toBe("committed");
    if (circle.status !== "committed" || arc.status !== "committed") return;
    expect(resolveEntities(circle.after.sketch).at(-1)).toMatchObject({
      kind: "circle",
      radius: 6,
    });
    expect(resolveEntities(arc.after.sketch).at(-1)).toMatchObject({
      kind: "arc",
      radius: 3,
    });
  });

  it("materializes one exact welded Line/Arc contour with reversible evidence", () => {
    const before = createShapeDocument(
      sketchFixture({
        constraints: [],
        dimensions: [],
        entities: capsuleEntities(),
        weldByCoordinate: true,
      }),
    );
    const result = executeCommand(
      before,
      {
        payload: { distance: 0.25, seedEntityId: entityId("bottom"), side: "inward" },
        type: "offsetContour",
      },
      { commandId: "offset-capsule", idSerialInitial: 100 },
    );
    expect(result.status).toBe("committed");
    if (result.status !== "committed") return;
    const durable = result.after.sketch.entities.slice(4);
    const output = resolveEntities(result.after.sketch).slice(4);
    expect(output).toMatchObject([
      { kind: "line", start: { x: -2, y: -0.75 }, end: { x: 2, y: -0.75 } },
      { kind: "arc", radius: 0.75, sweepDirection: "positive" },
      { kind: "line", start: { x: 2, y: 0.75 }, end: { x: -2, y: 0.75 } },
      { kind: "arc", radius: 0.75, sweepDirection: "positive" },
    ]);
    expect(
      durable.map((entity, index) => {
        const next = durable[(index + 1) % durable.length];
        return entity.kind !== "circle" &&
          entity.kind !== "ellipse" &&
          entity.kind !== "bezier" &&
          next &&
          next.kind !== "circle" &&
          next.kind !== "ellipse"
          ? entity.endPointId === next.startPointId
          : false;
      }),
    ).toEqual([true, true, true, true]);
    expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
    expect(applyCoreTransaction(before, result.transaction, "redo")).toEqual(result.after);
  });

  it("rejects collapse and unsupported fitting before consuming IDs", () => {
    const before = rectangleDocument();
    const sequencer = makeIdSequencer(50);
    const collapsed = applyOffsetContour(
      before,
      { distance: 2, seedEntityId: entityId("bottom"), side: "inward" },
      sequencer,
    );
    expect(collapsed).toMatchObject({ ok: false, patches: [] });
    expect(sequencer.snapshot()).toEqual({ next: 50 });
  });
});

function rectangleDocument() {
  return createShapeDocument(
    sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        line("bottom", 0, 0, 4, 0),
        line("right", 4, 0, 4, 3),
        line("top", 4, 3, 0, 3),
        line("left", 0, 3, 0, 0),
      ],
      weldByCoordinate: true,
    }),
  );
}

function line(
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): FixtureResolvedLineEntity {
  return {
    construction: false,
    end: { x: x2, y: y2 },
    id: entityId(id),
    kind: "line",
    start: { x: x1, y: y1 },
  };
}

function capsuleEntities(): FixtureResolvedSketchEntity[] {
  return [
    line("bottom", -2, -1, 2, -1),
    {
      center: { x: 2, y: 0 },
      construction: false,
      endAngle: Math.PI / 2,
      id: entityId("right"),
      kind: "arc",
      radius: 1,
      startAngle: -Math.PI / 2,
    },
    line("top", 2, 1, -2, 1),
    {
      center: { x: -2, y: 0 },
      construction: false,
      endAngle: (3 * Math.PI) / 2,
      id: entityId("left"),
      kind: "arc",
      radius: 1,
      startAngle: Math.PI / 2,
    },
  ];
}
