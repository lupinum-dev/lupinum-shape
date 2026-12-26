import { describe, expect, it } from "vitest";
import { analyzeSketchConstraints } from "../../constraints/analyzeSketchConstraints";
import { distance } from "../../geometry/vector";
import { resolveEntities } from "../../model/resolveEntity";
import { createDocument, nextSketchSerial, type ShapeDocument } from "../../model/shapeDocument";
import { applyCoreTransaction } from "../../transactions/transactionApplier";
import type { CoreCommand } from "../commandHandler";
import { executeCommand } from "../executeCommand";

const phi = (1 + Math.sqrt(5)) / 2;

function execute(document: ShapeDocument, command: CoreCommand) {
  return executeCommand(document, command, {
    commandId: command.type,
    idSerialInitial: nextSketchSerial(document.sketch),
  });
}

function commit(document: ShapeDocument, command: CoreCommand) {
  const result = execute(document, command);
  expect(result.status, JSON.stringify(result.diagnostics)).toBe("committed");
  if (result.status !== "committed") throw new Error(result.message);
  return result.after;
}

describe("parameter solve continuation", () => {
  // A far starting point must not reject a geometrically valid scaled layout.
  // Several full solves per case: slow under a parallel suite.
  it.each([
    ["editDimension", 500],
    ["editDimension", 120],
    ["setDimensionParameter", 500],
    ["setDimensionParameter", 120],
    ["setParameter", 500],
    ["setParameter", 120],
  ] as const)(
    "%s scales the eight-level golden layout to %s atomically",
    (type, value) => {
      let before = commit(createDocument(), {
        type: "createGoldenLayout",
        payload: { corner: { x: 10, y: 20 }, width: 300, toward: { x: 1, y: 1 } },
      });
      const dimension = before.sketch.dimensions.find((entry) => entry.name === "golden")!;
      if (type === "setParameter") {
        before = commit(before, {
          type: "setParameter",
          payload: { name: "size", expression: "300" },
        });
        before = commit(before, {
          type: "setDimensionParameter",
          payload: { dimensionId: dimension.id, expression: "size" },
        });
      }
      const command: CoreCommand =
        type === "editDimension"
          ? { type, payload: { dimensionId: dimension.id, value } }
          : type === "setDimensionParameter"
            ? { type, payload: { dimensionId: dimension.id, expression: String(value) } }
            : { type, payload: { name: "size", expression: String(value) } };
      const result = execute(before, command);
      expect(result.status, JSON.stringify(result.diagnostics)).toBe("committed");
      if (result.status !== "committed") throw new Error(result.message);
      const entities = resolveEntities(result.after.sketch);
      const lines = entities.filter((entity) => entity.kind === "line");
      const arcs = entities.filter((entity) => entity.kind === "arc");
      expect(Math.abs(distance(lines[0]!.start, lines[0]!.end) - value)).toBeLessThan(1e-6);
      expect(Math.abs(Math.min(...arcs.map((arc) => arc.radius)) - value / phi ** 8)).toBeLessThan(
        1e-6,
      );
      expect(analyzeSketchConstraints(result.after.sketch)).toMatchObject({
        degreesOfFreedom: 2,
        conflictConstraintIds: [],
      });
      if (type === "setParameter") {
        expect(result.after.sketch.parameters).toEqual([
          { name: "size", expression: String(value) },
        ]);
        expect(
          result.after.sketch.dimensions.find((entry) => entry.id === dimension.id)?.expression,
        ).toBe("size");
      }
      const undone = applyCoreTransaction(result.after, result.transaction, "undo");
      expect(undone).toEqual(before);
      expect(applyCoreTransaction(undone, result.transaction, "redo")).toEqual(result.after);
    },
    20_000,
  );
});
