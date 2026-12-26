import { describe, expect, it } from "vitest";
import { executeCommand } from "../executeCommand";
import type { CoreCommand } from "../commandHandler";
import type { CoreResult } from "../coreResult";
import { createDocument, nextSketchSerial, type ShapeDocument } from "../../model/shapeDocument";
import { dimensionValue } from "../../model/sketch";
import { applyCoreTransaction } from "../../transactions/transactionApplier";

function exec(document: ShapeDocument, command: CoreCommand): CoreResult {
  return executeCommand(document, command, {
    commandId: command.type,
    idSerialInitial: nextSketchSerial(document.sketch),
  });
}

function run(document: ShapeDocument, command: CoreCommand): ShapeDocument {
  const result = exec(document, command);
  if (result.status !== "committed")
    throw new Error(
      `${command.type}: ${result.status} ${"message" in result ? result.message : ""}`,
    );
  return result.after;
}

/** A 40 × 20 rectangle with its width (d1) and height (d2) dimensioned. */
function dimensionedRectangle() {
  let document = run(createDocument(), {
    type: "createRectangle",
    payload: {
      construction: false,
      first: { kind: "new", point: { x: 0, y: 0 } },
      second: { kind: "new", point: { x: 40, y: 20 } },
    },
  });
  const [bottom, right] = document.sketch.entities;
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
  const [width, height] = document.sketch.dimensions;
  if (!width || !height) throw new Error("Expected two dimensions");
  return { document, height: height.id, width: width.id };
}

function value(document: ShapeDocument, id: string) {
  const dimension = document.sketch.dimensions.find((candidate) => candidate.id === id);
  if (!dimension) throw new Error(`Missing ${id}`);
  return dimensionValue(document.sketch, dimension);
}

describe("dimension parameters", () => {
  it("keeps a formula live when the parameter it reads changes", () => {
    let { document, height, width } = dimensionedRectangle();
    document = run(document, {
      type: "setDimensionParameter",
      payload: { dimensionId: width, name: "width" },
    });
    document = run(document, {
      type: "setDimensionParameter",
      payload: { dimensionId: height, expression: "width / 2" },
    });
    expect(value(document, height)).toBeCloseTo(20);

    const edit = exec(document, {
      type: "editDimension",
      payload: { dimensionId: width, value: 100 },
    });
    expect(edit.status).toBe("committed");
    if (edit.status !== "committed") return;
    expect(value(edit.after, width)).toBeCloseTo(100);
    expect(value(edit.after, height)).toBeCloseTo(50);

    // One undo restores both values.
    const undone = applyCoreTransaction(edit.after, edit.transaction, "undo");
    expect(value(undone, width)).toBeCloseTo(40);
    expect(value(undone, height)).toBeCloseTo(20);
  });

  it.each([
    ["a cycle", "height_ref", "These formulas depend on each other"],
    ["an unknown name", "nothing * 2", "There is no parameter named “nothing”"],
    ["a malformed formula", "2 *", "The formula ends too early"],
  ])("rejects %s with a readable message", (_case, expression, message) => {
    let { document, height, width } = dimensionedRectangle();
    document = run(document, {
      type: "setDimensionParameter",
      payload: { dimensionId: width, name: "width_ref" },
    });
    document = run(document, {
      type: "setDimensionParameter",
      payload: { dimensionId: height, expression: "width_ref / 2", name: "height_ref" },
    });
    const result = exec(document, {
      type: "setDimensionParameter",
      payload: { dimensionId: width, expression },
    });
    expect(result.status).toBe("rejected");
    expect(result.status === "rejected" ? result.message : "").toContain(message);
  });

  it("rejects a duplicate name and a delete that would orphan a formula", () => {
    let { document, height, width } = dimensionedRectangle();
    document = run(document, {
      type: "setDimensionParameter",
      payload: { dimensionId: width, name: "gap" },
    });
    const duplicate = exec(document, {
      type: "setDimensionParameter",
      payload: { dimensionId: height, name: "gap" },
    });
    expect(duplicate.status).toBe("rejected");

    document = run(document, {
      type: "setDimensionParameter",
      payload: { dimensionId: height, expression: "gap" },
    });
    const orphan = exec(document, {
      type: "deleteSelection",
      payload: { selection: [{ dimensionId: width, kind: "dimension" }] },
    });
    expect(orphan.status).toBe("rejected");
  });

  it("replaces a formula when a plain value is typed", () => {
    let { document, height, width } = dimensionedRectangle();
    document = run(document, {
      type: "setDimensionParameter",
      payload: { dimensionId: height, expression: `${width} / 4` },
    });
    expect(value(document, height)).toBeCloseTo(10);
    document = run(document, {
      type: "editDimension",
      payload: { dimensionId: height, value: 30 },
    });
    expect(
      document.sketch.dimensions.find((dimension) => dimension.id === height)?.expression,
    ).toBeUndefined();
    expect(value(document, height)).toBeCloseTo(30);
  });
});
