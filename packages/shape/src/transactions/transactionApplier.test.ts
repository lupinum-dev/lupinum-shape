import { describe, expect, it } from "vitest";
import {
  defaultExportSettings,
  shapeDocumentVersion,
  type ShapeDocument,
} from "../model/shapeDocument";
import { unsafeBrandEntityId, unsafeBrandPointId } from "../model/ids";
import { PatchApplyError } from "./patchApplier";
import { applyCoreTransaction } from "./transactionApplier";
import { buildCoreTransaction } from "./transactionFactory";

describe("applyCoreTransaction", () => {
  it("rejects transactions whose changed refs do not match patch evidence", () => {
    const start = { id: unsafeBrandPointId("p1"), x: 0, y: 0 };
    const end = { id: unsafeBrandPointId("p2"), x: 10, y: 0 };
    const entity = {
      construction: false,
      endPointId: end.id,
      id: unsafeBrandEntityId("e1"),
      kind: "line" as const,
      startPointId: start.id,
    };
    const before: ShapeDocument = {
      exportSettings: { ...defaultExportSettings },
      sketch: { constraints: [], dimensions: [], entities: [], points: [], regions: [] },
      title: "Before",
      version: shapeDocumentVersion,
    };
    const transaction = buildCoreTransaction({
      beforeSketch: before.sketch,
      commandId: "cmd-tampered-refs",
      commandType: "createLine",
      label: "Create line",
      patches: [
        { kind: "pointAdd", point: start },
        { kind: "pointAdd", point: end },
        { entity, kind: "entityAdd" },
      ],
    });

    expect(() =>
      applyCoreTransaction(
        before,
        { ...transaction, changedEntityIds: [unsafeBrandEntityId("wrong-id")] },
        "redo",
      ),
    ).toThrow(PatchApplyError);

    expect(() =>
      applyCoreTransaction(
        before,
        { ...transaction, changedPointIds: [unsafeBrandPointId("wrong-point")] },
        "redo",
      ),
    ).toThrow(PatchApplyError);
  });

  it("rejects transaction evidence that leaves a dangling point reference", () => {
    const start = { id: unsafeBrandPointId("p1"), x: 0, y: 0 };
    const end = { id: unsafeBrandPointId("p2"), x: 10, y: 0 };
    const before: ShapeDocument = {
      exportSettings: { ...defaultExportSettings },
      sketch: {
        constraints: [],
        dimensions: [],
        regions: [],
        entities: [
          {
            construction: false,
            endPointId: end.id,
            id: unsafeBrandEntityId("e1"),
            kind: "line",
            startPointId: start.id,
          },
        ],
        points: [start, end],
      },
      title: "Before",
      version: shapeDocumentVersion,
    };
    const transaction = buildCoreTransaction({
      beforeSketch: before.sketch,
      commandId: "cmd-dangling-point",
      commandType: "removePoint",
      label: "Remove point",
      patches: [{ before: start, kind: "pointRemove", pointId: start.id }],
    });

    try {
      applyCoreTransaction(before, transaction, "redo");
      throw new Error("Expected dangling-point transaction to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(PatchApplyError);
      if (error instanceof PatchApplyError) {
        expect(error.reason).toMatch(/invalid sketch.*missing point/);
      }
    }
  });
});
