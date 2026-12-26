import { describe, expect, it } from "vitest";
import { executeCommand } from "../commands/executeCommand";
import type { CoreCommand } from "../commands/commandHandler";
import { createDocument, type ShapeDocument } from "../model/shapeDocument";
import { nextSketchSerial } from "../model/shapeDocument";
import type { EntityId, PointId } from "../model/ids";
import { analyzeSketchFreedom } from "./analyzeSketchFreedom";

function run(document: ShapeDocument, command: CoreCommand): ShapeDocument {
  const result = executeCommand(document, command, {
    commandId: command.type,
    idSerialInitial: nextSketchSerial(document.sketch),
  });
  if (result.status !== "committed") throw new Error(`${command.type}: ${result.status}`);
  return result.after;
}

function lineIds(document: ShapeDocument) {
  return document.sketch.entities.flatMap((entity) => (entity.kind === "line" ? [entity] : []));
}

describe("analyzeSketchFreedom", () => {
  it("reports a rectangle as free until it is sized and anchored", () => {
    let document = run(createDocument(), {
      type: "createRectangle",
      payload: {
        construction: false,
        first: { kind: "new", point: { x: 0, y: 0 } },
        second: { kind: "new", point: { x: 40, y: 20 } },
      },
    });
    const before = analyzeSketchFreedom(document.sketch);
    expect(before.status).toBe("solved");
    if (before.status !== "solved") return;
    expect(before.definedEntityIds.size).toBe(0);

    const [bottom, right] = lineIds(document);
    if (!bottom || !right) throw new Error("Expected rectangle edges");
    document = run(document, {
      type: "addLineDimensions",
      payload: {
        dimensions: [
          { lineId: bottom.id, mode: "aligned" },
          { lineId: right.id, mode: "aligned" },
        ],
        role: "driving",
      },
    });
    const corner = document.sketch.points[0];
    if (!corner) throw new Error("Expected a corner point");
    document = run(document, {
      type: "setPointLocked",
      payload: { locked: true, pointIds: [corner.id] },
    });

    const after = analyzeSketchFreedom(document.sketch);
    expect(after.status).toBe("solved");
    if (after.status !== "solved") return;
    expect(after.definedEntityIds.size).toBe(4);
    expect([...after.points.values()].every((point) => point.freeAxes === 0)).toBe(true);
  });

  it("reports the sliding direction of a point that has one axis left", () => {
    let document = run(createDocument(), {
      type: "createLine",
      payload: {
        construction: false,
        start: { kind: "new", point: { x: 0, y: 0 } },
        end: { kind: "new", point: { x: 30, y: 0 } },
      },
    });
    const [line] = lineIds(document);
    if (!line) throw new Error("Expected a line");
    document = run(document, {
      type: "applyLineAxisConstraint",
      payload: { axis: "horizontal", entityIds: [line.id] },
    });
    document = run(document, {
      type: "setPointLocked",
      payload: { locked: true, pointIds: [line.startPointId] },
    });

    const analysis = analyzeSketchFreedom(document.sketch);
    expect(analysis.status).toBe("solved");
    if (analysis.status !== "solved") return;
    expect(analysis.points.get(line.startPointId)).toEqual({ freeAxes: 0 });
    const end = analysis.points.get(line.endPointId);
    expect(end?.freeAxes).toBe(1);
    expect(Math.abs(end?.direction?.x ?? 0)).toBeCloseTo(1);
    expect(end?.direction?.y ?? 0).toBeCloseTo(0);
  });

  it("sees a free radius whatever the id of the circle looks like", () => {
    const freedom = analyzeSketchFreedom({
      ...createDocument().sketch,
      entities: [
        {
          centerPointId: "o" as PointId,
          construction: false,
          id: "logo:circle" as EntityId,
          kind: "circle",
          radius: 5,
        },
      ],
      points: [{ id: "o" as PointId, locked: true, x: 0, y: 0 }],
    });
    if (freedom.status !== "solved") throw new Error(freedom.status);
    expect([...freedom.freeScalars]).toEqual([["logo:circle", 1]]);
    expect(freedom.definedEntityIds.size).toBe(0);
  });
});
