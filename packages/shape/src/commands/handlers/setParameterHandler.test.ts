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

/** A 40 × 20 rectangle with its width dimension named `gap`. */
function rectangle() {
  let document = run(createDocument(), {
    payload: {
      construction: false,
      first: { kind: "new", point: { x: 0, y: 0 } },
      second: { kind: "new", point: { x: 40, y: 20 } },
    },
    type: "createRectangle",
  });
  const bottom = document.sketch.entities[0]!;
  document = run(document, {
    payload: { dimensions: [{ lineId: bottom.id, mode: "aligned" }], role: "driving" },
    type: "addLineDimensions",
  });
  const width = document.sketch.dimensions[0]!;
  document = run(document, {
    payload: { dimensionId: width.id, name: "gap" },
    type: "setDimensionParameter",
  });
  return { corners: document.sketch.points.map((point) => point.id), document, width: width.id };
}

const radii = (document: ShapeDocument) =>
  document.sketch.points.map((point) => point.corner?.radius);

describe("parameter table and corners", () => {
  it("adds no undo step when a command asks for the value that is already there", () => {
    let { corners, document, width } = rectangle();
    const repeated: CoreCommand[] = [
      { payload: { expression: "5", name: "corner" }, type: "setParameter" },
      { payload: { expression: "corner", pointIds: corners }, type: "setCorners" },
      { payload: { dimensionId: width, value: 50 }, type: "editDimension" },
      { payload: { dimensionId: width, expression: "corner * 8" }, type: "setDimensionParameter" },
      {
        payload: { construction: true, entityIds: [document.sketch.entities[0]!.id] },
        type: "setEntityConstruction",
      },
    ];
    for (const command of repeated) {
      document = exec(document, command).after;
      expect(exec(document, command).status, command.type).toBe("no-op");
    }
  });

  it("moves every corner that follows a table parameter when it changes", () => {
    let { corners, document } = rectangle();
    document = run(document, {
      payload: { expression: "5", name: "corner" },
      type: "setParameter",
    });
    document = run(document, {
      payload: { expression: "corner", pointIds: corners },
      type: "setCorners",
    });
    document = run(document, {
      payload: { expression: "7", name: "corner" },
      type: "setParameter",
    });
    expect(radii(document)).toEqual([7, 7, 7, 7]);
  });

  it("keeps a corner formula on a dimension name live when the dimension is edited", () => {
    let { corners, document, width } = rectangle();
    document = run(document, {
      payload: { expression: "gap / 8", pointIds: [corners[0]!] },
      type: "setCorners",
    });
    expect(radii(document)[0]).toBe(5);
    document = run(document, { payload: { dimensionId: width, value: 48 }, type: "editDimension" });
    expect(radii(document)[0]).toBe(6);
  });

  it("keeps a golden-ratio dimension following a table parameter", () => {
    let { document, width } = rectangle();
    document = run(document, {
      payload: { expression: "10", name: "unit" },
      type: "setParameter",
    });
    document = run(document, {
      payload: { dimensionId: width, expression: "unit * phi" },
      type: "setDimensionParameter",
    });
    let dimension = document.sketch.dimensions.find((entry) => entry.id === width)!;
    expect(dimensionValue(document.sketch, dimension)).toBeCloseTo(16.1803398875, 6);
    document = run(document, {
      payload: { expression: "20", name: "unit" },
      type: "setParameter",
    });
    dimension = document.sketch.dimensions.find((entry) => entry.id === width)!;
    expect(dimensionValue(document.sketch, dimension)).toBeCloseTo(32.360679775, 6);
    expect(dimension.expression).toBe("unit * phi");
  });

  it.each(["phi", "pi"])("rejects %s as a table or dimension name", (name) => {
    const { document, width } = rectangle();
    for (const command of [
      { type: "setParameter", payload: { name, expression: "3" } },
      { type: "setDimensionParameter", payload: { dimensionId: width, name } },
    ] as const) {
      const result = exec(document, command);
      expect(result.status).toBe("rejected");
      expect(result.status === "rejected" && result.message).toContain(
        `${name} is a built-in constant`,
      );
    }
  });

  it("lets a dimension formula read the table", () => {
    let { document, width } = rectangle();
    document = run(document, {
      payload: { expression: "30", name: "module" },
      type: "setParameter",
    });
    document = run(document, {
      payload: { dimensionId: width, expression: "module * 2" },
      type: "setDimensionParameter",
    });
    document = run(document, {
      payload: { expression: "25", name: "module" },
      type: "setParameter",
    });
    const dimension = document.sketch.dimensions.find((entry) => entry.id === width)!;
    expect(dimensionValue(document.sketch, dimension)).toBeCloseTo(50, 6);
  });

  it.each([
    ["a used parameter cannot be removed", { expression: null, name: "corner" }, "still used"],
    [
      "a table name cannot repeat a dimension name",
      { expression: "3", name: "gap" },
      "already used",
    ],
    [
      "a table formula reads only the table",
      { expression: "gap * 2", name: "band" },
      "not in the parameter table",
    ],
  ] as const)("%s", (_, payload, message) => {
    let { corners, document } = rectangle();
    document = run(document, {
      payload: { expression: "5", name: "corner" },
      type: "setParameter",
    });
    document = run(document, {
      payload: { expression: "corner", pointIds: corners },
      type: "setCorners",
    });
    const result = exec(document, { payload, type: "setParameter" });
    expect(result.status).toBe("rejected");
    expect(result.status === "rejected" && result.message).toContain(message);
  });

  it("refuses a corner radius that is not above zero", () => {
    const { corners, document } = rectangle();
    const result = exec(document, {
      payload: { expression: "gap - 40", pointIds: [corners[0]!] },
      type: "setCorners",
    });
    expect(result.status).toBe("rejected");
  });

  it("undo brings back the table and the corners as they were", () => {
    let { corners, document } = rectangle();
    document = run(document, {
      payload: { expression: "5", name: "corner" },
      type: "setParameter",
    });
    document = run(document, {
      payload: { expression: "corner", pointIds: corners },
      type: "setCorners",
    });
    const before = document;
    const result = exec(document, {
      payload: { expression: "9", name: "corner" },
      type: "setParameter",
    });
    if (result.status !== "committed") throw new Error("expected commit");
    const undone = applyCoreTransaction(result.after, result.transaction, "undo");
    expect(undone.sketch).toEqual(before.sketch);
  });
});
