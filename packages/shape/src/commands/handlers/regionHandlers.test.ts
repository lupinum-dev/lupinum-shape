import { describe, expect, it } from "vitest";
import { exportSketchSvg } from "../../export/svgExport";
import { createShapeDocument } from "../../model/shapeDocument";
import { unsafeBrandEntityId, unsafeBrandRegionId } from "../../model/ids";
import { applyCoreTransaction } from "../../transactions/transactionApplier";
import { sketchFixture } from "../../test/sketchFixture";
import { entityId } from "../../test/idHelpers";
import { executeCommand } from "../executeCommand";
import { regionPathArea } from "../../test/regionPathArea";
import { splitSquareFixture } from "../../test/splitSquareFixture";
import { classifyPointInRegion, rebuildRegions } from "../../geometry/regions";

describe("durable Region commands", () => {
  it("repairs both directional Region seeds when their shared line is split", () => {
    const state = splitSquareFixture();
    state.regions.push(
      {
        id: unsafeBrandRegionId("left"),
        outerSeedEntityId: entityId("middle"),
        outerSeedDirection: "reverse",
        holeSeedEntityIds: [],
        fillRule: "evenodd",
        fill: "#ff0000",
      },
      {
        id: unsafeBrandRegionId("right"),
        outerSeedEntityId: entityId("middle"),
        outerSeedDirection: "forward",
        holeSeedEntityIds: [],
        fillRule: "evenodd",
        fill: "#0000ff",
      },
    );
    const before = createShapeDocument(state);
    const result = executeCommand(
      before,
      { type: "splitEdge", payload: { entityId: entityId("middle"), parameter: 0.5 } },
      { commandId: "split-shared-seed", idSerialInitial: 100 },
    );
    expect(result.status).toBe("committed");
    const beforeRegions = rebuildRegions(before.sketch);
    const afterRegions = rebuildRegions(result.after.sketch);
    expect(afterRegions.diagnostics).toEqual([]);
    for (const region of beforeRegions.regions) {
      const after = afterRegions.regions.find((candidate) => candidate.id === region.id);
      if (!after) throw new Error("Split lost region");
      expect(Math.abs(regionPathArea(after.d) - regionPathArea(region.d))).toBeLessThan(1e-6);
    }
    expect(result.after.sketch.regions.map((region) => region.outerSeedDirection)).toEqual([
      "reverse",
      "forward",
    ]);
    expect(
      classifyPointInRegion(result.after.sketch, unsafeBrandRegionId("left"), { x: 2, y: 5 })
        .membership,
    ).toBe("inside");
    expect(
      classifyPointInRegion(result.after.sketch, unsafeBrandRegionId("right"), { x: 2, y: 5 })
        .membership,
    ).toBe("outside");
    if (result.status !== "committed") throw new Error("Expected split to commit");
    expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
  });

  it("creates, replaces, deletes, and replays Region intent with exact patch evidence", () => {
    const before = triangleDocument();
    const created = executeCommand(
      before,
      {
        type: "createRegion",
        payload: {
          fill: "#89E5D2",
          fillRule: "nonzero",
          holeSeedEntityIds: [],
          outerSeedEntityId: entityId("a"),
        },
      },
      { commandId: "region-create", idSerialInitial: 20 },
    );
    expect(created.status).toBe("committed");
    if (created.status !== "committed") return;
    expect(created.after.sketch.regions).toEqual([
      {
        fill: "#89e5d2",
        fillRule: "nonzero",
        holeSeedEntityIds: [],
        id: unsafeBrandRegionId("r20"),
        outerSeedEntityId: entityId("a"),
      },
    ]);
    expect(created.transaction.changedRegionIds).toEqual([unsafeBrandRegionId("r20")]);
    expect(created.transaction.patches.map((patch) => patch.kind)).toEqual(["regionAdd"]);
    expect(applyCoreTransaction(created.after, created.transaction, "undo")).toEqual(before);

    const updated = executeCommand(
      created.after,
      {
        type: "setRegionIntent",
        payload: {
          fill: "#FDC039",
          fillRule: "evenodd",
          holeSeedEntityIds: [],
          outerSeedEntityId: entityId("b"),
          regionId: unsafeBrandRegionId("r20"),
        },
      },
      { commandId: "region-update", idSerialInitial: 30 },
    );
    expect(updated.status).toBe("committed");
    if (updated.status !== "committed") return;
    expect(updated.transaction.patches.map((patch) => patch.kind)).toEqual(["regionReplace"]);
    expect(updated.after.sketch.regions[0]).toMatchObject({
      fill: "#fdc039",
      fillRule: "evenodd",
      outerSeedEntityId: entityId("b"),
    });
    expect(exportSketchSvg(updated.after.sketch).svg).toContain('fill="#fdc039"');

    const deleted = executeCommand(
      updated.after,
      { type: "deleteRegion", payload: { regionId: unsafeBrandRegionId("r20") } },
      { commandId: "region-delete", idSerialInitial: 40 },
    );
    expect(deleted.status).toBe("committed");
    if (deleted.status !== "committed") return;
    expect(deleted.after.sketch.regions).toEqual([]);
    expect(applyCoreTransaction(deleted.after, deleted.transaction, "undo")).toEqual(updated.after);
  });

  it("repairs a split seed to the first half", () => {
    const before = withRegion(triangleDocument(), "a");
    const result = executeCommand(
      before,
      { type: "splitEdge", payload: { entityId: entityId("a"), parameter: 0.5 } },
      { commandId: "split-region", idSerialInitial: 50 },
    );
    expect(result.status).toBe("committed");
    if (result.status !== "committed") return;
    expect(result.transaction.patches.map((patch) => patch.kind)).toContain("regionReplace");
    expect(result.transaction.changedRegionIds).toEqual([unsafeBrandRegionId("region")]);
    expect(result.after.sketch.regions[0]?.outerSeedEntityId).toBe(entityId("e51"));
    expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
  });

  it("rejects deleting a durable seed until its Region is deleted", () => {
    const before = withRegion(triangleDocument(), "a");
    const result = executeCommand(
      before,
      {
        type: "deleteSelection",
        payload: { selection: [{ kind: "entity", entityId: entityId("a") }] },
      },
      { commandId: "delete-seed", idSerialInitial: 60 },
    );
    expect(result.status).toBe("rejected");
    expect(result.after).toEqual(before);

    const member = executeCommand(
      before,
      {
        type: "deleteSelection",
        payload: { selection: [{ kind: "entity", entityId: entityId("b") }] },
      },
      { commandId: "delete-region-member", idSerialInitial: 61 },
    );
    expect(member.status).toBe("rejected");
    expect(member.after).toEqual(before);
  });
});

function triangleDocument() {
  return createShapeDocument(
    sketchFixture({
      constraints: [],
      dimensions: [],
      weldByCoordinate: true,
      entities: [
        {
          construction: false,
          end: { x: 10, y: 0 },
          id: entityId("a"),
          kind: "line",
          start: { x: 0, y: 0 },
        },
        {
          construction: false,
          end: { x: 5, y: 10 },
          id: entityId("b"),
          kind: "line",
          start: { x: 10, y: 0 },
        },
        {
          construction: false,
          end: { x: 0, y: 0 },
          id: entityId("c"),
          kind: "line",
          start: { x: 5, y: 10 },
        },
      ],
    }),
  );
}

function withRegion(document: ReturnType<typeof triangleDocument>, seed: string) {
  return {
    ...document,
    sketch: {
      ...document.sketch,
      regions: [
        {
          fill: "currentColor" as const,
          fillRule: "nonzero" as const,
          holeSeedEntityIds: [],
          id: unsafeBrandRegionId("region"),
          outerSeedEntityId: unsafeBrandEntityId(seed),
        },
      ],
    },
  };
}
