import { describe, expect, it } from "vitest";
import { createShapeDocument, defaultExportSettings } from "../model/shapeDocument";
import { unsafeBrandEntityId, unsafeBrandPointId } from "../model/ids";
import type { DomainPatch } from "./domainPatch";
import { PatchInvertError } from "./patchApplier";
import {
  buildCorePreviewTransaction,
  buildCoreTransaction,
  TransactionBuildError,
} from "./transactionFactory";

describe("buildCoreTransaction", () => {
  it("builds inverse evidence and changed IDs", () => {
    const entity = line("e1");
    const start = { id: entity.startPointId, x: 0, y: 0 };
    const end = { id: entity.endPointId, x: 10, y: 0 };
    const patches: DomainPatch[] = [
      { kind: "pointAdd", point: start },
      { kind: "pointAdd", point: end },
      { kind: "entityAdd", entity },
    ];
    const transaction = buildCoreTransaction({
      commandId: "cmd-1",
      commandType: "createLine",
      label: "Create line",
      beforeSketch: emptySketch(),
      patches,
    });

    expect(transaction.commandId).toBe("cmd-1");
    expect(transaction.patches).toEqual(patches);
    expect(transaction.inversePatches.map((patch) => patch.kind)).toEqual([
      "entityRemove",
      "pointRemove",
      "pointRemove",
    ]);
    expect(transaction.changedEntityIds).toEqual([unsafeBrandEntityId("e1")]);
    expect(transaction.changedPointIds).toEqual([start.id, end.id]);
    expect(transaction.beforeSketchIdSignature).toBe('{"e":[],"p":[],"c":[],"d":[],"r":[]}');
    expect(transaction.afterSketchIdSignature).toBe(
      '{"e":["e1"],"p":["e1:start","e1:end"],"c":[],"d":[],"r":[]}',
    );
  });

  it("keeps the ID signature stable for geometry-only changes", () => {
    const beforeSketch = lineState("e1", 10);
    const beforeEnd = beforeSketch.points[1];
    if (!beforeEnd) throw new Error("Expected line end point");
    const afterEnd = { ...beforeEnd, x: 20 };
    const transaction = buildCoreTransaction({
      commandId: "cmd-geometry-1",
      commandType: "moveSelection",
      label: "Move selection",
      beforeSketch,
      patches: [
        {
          kind: "pointReplace",
          pointId: beforeEnd.id,
          before: beforeEnd,
          after: afterEnd,
        },
      ],
    });

    expect(transaction.beforeSketchIdSignature).toBe(transaction.afterSketchIdSignature);
  });

  it("builds preview metadata byte-equivalent to verified transaction evidence", () => {
    const beforeSketch = lineState("e1", 10);
    const beforeEnd = beforeSketch.points[1];
    if (!beforeEnd) throw new Error("Expected line end point");
    const afterEnd = { ...beforeEnd, x: 20 };
    const afterSketch = {
      ...beforeSketch,
      points: beforeSketch.points.map((point) => (point.id === afterEnd.id ? afterEnd : point)),
    };
    const patches: DomainPatch[] = [
      {
        after: afterEnd,
        before: beforeEnd,
        kind: "pointReplace",
        pointId: beforeEnd.id,
      },
    ];
    const input = {
      afterSketch,
      beforeSketch,
      commandId: "cmd-preview-parity",
      commandType: "moveSelection",
      label: "Move selection",
      patches,
    };

    expect(buildCorePreviewTransaction(input)).toEqual(buildCoreTransaction(input));
  });

  it("uses the replacement document sketch as after evidence", () => {
    const beforeSketch = emptySketch();
    const afterSketch = lineState("e1", 10);
    const transaction = buildCoreTransaction({
      afterSketch,
      beforeSketch,
      commandId: "cmd-replace-1",
      commandType: "replaceDocument",
      documentPatches: [
        {
          after: createShapeDocument(afterSketch, defaultExportSettings, "After"),
          before: createShapeDocument(beforeSketch, defaultExportSettings, "Before"),
          kind: "documentReplace",
        },
      ],
      label: "Document replaced",
      patches: [],
    });

    expect(transaction.afterSketchIdSignature).toBe(
      '{"e":["e1"],"p":["e1:start","e1:end"],"c":[],"d":[],"r":[]}',
    );
  });

  it("throws when explicit after state contradicts patch evidence", () => {
    expect(() =>
      buildCoreTransaction({
        afterSketch: lineState("e1", 10),
        beforeSketch: emptySketch(),
        commandId: "cmd-mismatch-1",
        commandType: "createLine",
        label: "Mismatched transaction",
        patches: [],
      }),
    ).toThrow(TransactionBuildError);
  });

  it("throws when inverse evidence cannot be computed", () => {
    const missing = line("e404");
    expect(() =>
      buildCoreTransaction({
        commandId: "cmd-2",
        commandType: "removeMissing",
        label: "Remove missing",
        beforeSketch: emptySketch(),
        patches: [{ kind: "entityRemove", entityId: missing.id, before: missing }],
      }),
    ).toThrow(PatchInvertError);
  });
});

function emptySketch() {
  return { entities: [], constraints: [], dimensions: [], points: [], regions: [] };
}

function line(rawId: string) {
  return {
    id: unsafeBrandEntityId(rawId),
    kind: "line" as const,
    startPointId: unsafeBrandPointId(`${rawId}:start`),
    endPointId: unsafeBrandPointId(`${rawId}:end`),
    construction: false,
  };
}

function lineState(rawId: string, endX: number) {
  const entity = line(rawId);
  return {
    constraints: [],
    dimensions: [],
    entities: [entity],
    points: [
      { id: entity.startPointId, x: 0, y: 0 },
      { id: entity.endPointId, x: endX, y: 0 },
    ],
    regions: [],
  };
}
