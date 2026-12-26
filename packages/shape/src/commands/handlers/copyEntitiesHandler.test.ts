import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  defaultExportSettings,
  shapeDocumentVersion,
  type ShapeDocument,
} from "../../model/shapeDocument";
import { unsafeBrandDimensionalConstraintId, unsafeBrandRegionId } from "../../model/ids";
import { constraintId, dimensionId, entityId } from "../../test/idHelpers";
import { resolvedFixtureEntity, sketchFixture } from "../../test/sketchFixture";
import { executeCoreCommandEffect } from "../../test/executeCommandEffect";
import { makeIdSequencer } from "../idSequencer";
import { applyCopyEntities } from "./copyEntitiesHandler";
import { createShapeDocument } from "../../model/shapeDocument";
import { splitSquareFixture } from "../../test/splitSquareFixture";
import { classifyPointInRegion, rebuildRegions } from "../../geometry/regions";

describe("applyCopyEntities", () => {
  it("copies both face sides and their fills without choosing the opposite face", () => {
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
    const result = applyCopyEntities(
      createShapeDocument(state),
      {
        entityIds: state.entities.map((entity) => entity.id),
        basePoint: { x: 0, y: 0 },
        targetPoint: { x: 20, y: 0 },
      },
      makeIdSequencer(100),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.message);
    const copies = result.nextDocument.sketch.regions.filter(
      (region) => region.id !== "left" && region.id !== "right",
    );
    expect(copies.map(({ fill, outerSeedDirection }) => ({ fill, outerSeedDirection }))).toEqual([
      { fill: "#ff0000", outerSeedDirection: "reverse" },
      { fill: "#0000ff", outerSeedDirection: "forward" },
    ]);
    expect(rebuildRegions(result.nextDocument.sketch).diagnostics).toEqual([]);
    expect(
      classifyPointInRegion(result.nextDocument.sketch, copies[0]!.id, { x: 22, y: 5 }).membership,
    ).toBe("inside");
    expect(
      classifyPointInRegion(result.nextDocument.sketch, copies[1]!.id, { x: 22, y: 5 }).membership,
    ).toBe("outside");
  });

  it("copies canonical geometry from an explicit base to target", () => {
    const sourceId = entityId("line");
    const outcome = applyCopyEntities(
      document([
        {
          construction: false,
          end: { x: 10, y: 0 },
          id: sourceId,
          kind: "line",
          start: { x: 0, y: 0 },
        },
      ]),
      { basePoint: { x: 2, y: 3 }, entityIds: [sourceId], targetPoint: { x: 102, y: 3 } },
      makeIdSequencer(3),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.patches).toHaveLength(3);
    const entityPatch = outcome.patches.find((patch) => patch.kind === "entityAdd");
    if (!entityPatch || entityPatch.kind !== "entityAdd") throw new Error("Expected copied Line");
    const copy = resolvedFixtureEntity(outcome.nextDocument.sketch, entityPatch.entity.id, "line");
    expect(copy.start).toEqual({ x: 100, y: 0 });
    expect(copy.end).toEqual({ x: 110, y: 0 });
    expect(outcome.selection).toEqual([{ entityId: entityPatch.entity.id, kind: "entity" }]);
  });

  it("normalizes input order and duplicates before allocating deterministic identities", () => {
    const firstId = entityId("a");
    const secondId = entityId("b");
    const before = document(
      [
        {
          construction: false,
          end: { x: 2, y: 0 },
          id: firstId,
          kind: "line",
          start: { x: 0, y: 0 },
        },
        {
          construction: false,
          end: { x: 2, y: 2 },
          id: secondId,
          kind: "line",
          start: { x: 2, y: 0 },
        },
      ],
      true,
    );
    const first = applyCopyEntities(
      before,
      { basePoint: { x: 0, y: 0 }, entityIds: [secondId, firstId], targetPoint: { x: 5, y: 5 } },
      makeIdSequencer(10),
    );
    const second = applyCopyEntities(
      before,
      {
        basePoint: { x: 0, y: 0 },
        entityIds: [firstId, secondId, firstId],
        targetPoint: { x: 5, y: 5 },
      },
      makeIdSequencer(10),
    );
    expect(first).toEqual(second);
    expect(first.patches.filter((patch) => patch.kind === "pointAdd")).toHaveLength(3);
  });

  it("copies fully-contained constraints, dimensions, and Region intent", () => {
    const circleId = entityId("circle");
    const radialId = unsafeBrandDimensionalConstraintId("radius");
    const before = document([
      { center: { x: 0, y: 0 }, construction: false, id: circleId, kind: "circle", radius: 5 },
    ]);
    before.sketch.constraints.push({
      id: radialId,
      mode: "driving",
      targets: [{ entityId: circleId, kind: "entity" }],
      type: "radius",
      value: 5,
    });
    before.sketch.dimensions.push({ constraintId: radialId, id: dimensionId("radius") });
    before.sketch.regions.push({
      fill: "currentColor",
      fillRule: "nonzero",
      holeSeedEntityIds: [],
      id: unsafeBrandRegionId("region"),
      outerSeedEntityId: circleId,
    });

    const outcome = applyCopyEntities(
      before,
      { basePoint: { x: 0, y: 0 }, entityIds: [circleId], targetPoint: { x: 20, y: 0 } },
      makeIdSequencer(20),
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.patches.filter((patch) => patch.kind === "constraintAdd")).toHaveLength(1);
    expect(outcome.patches.filter((patch) => patch.kind === "dimensionAdd")).toHaveLength(1);
    expect(outcome.patches.filter((patch) => patch.kind === "regionAdd")).toHaveLength(1);
  });

  it("reports Region intent crossing the selected subgraph boundary", () => {
    const outerId = entityId("outer");
    const holeId = entityId("hole");
    const before = document([
      { center: { x: 0, y: 0 }, construction: false, id: outerId, kind: "circle", radius: 10 },
      { center: { x: 0, y: 0 }, construction: false, id: holeId, kind: "circle", radius: 4 },
    ]);
    before.sketch.regions.push({
      fill: "currentColor",
      fillRule: "evenodd",
      holeSeedEntityIds: [holeId],
      id: unsafeBrandRegionId("ring"),
      outerSeedEntityId: outerId,
    });

    const outcome = applyCopyEntities(
      before,
      { basePoint: { x: 0, y: 0 }, entityIds: [outerId], targetPoint: { x: 20, y: 0 } },
      makeIdSequencer(20),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.patches.some((patch) => patch.kind === "regionAdd")).toBe(false);
    expect(outcome.diagnostics).toContainEqual({
      code: "copy.external-region-omitted",
      message: "Omitted 1 Region intent crossing the selection boundary.",
      severity: "warning",
    });
  });

  it("omits cross-boundary relations and rejects missing, locked, or fixed sources", () => {
    const firstId = entityId("first");
    const secondId = entityId("second");
    const before = document(
      [
        {
          construction: false,
          end: { x: 2, y: 0 },
          id: firstId,
          kind: "line",
          start: { x: 0, y: 0 },
        },
        {
          construction: false,
          end: { x: 2, y: 2 },
          id: secondId,
          kind: "line",
          start: { x: 2, y: 0 },
        },
      ],
      true,
    );
    before.sketch.constraints.push({
      id: constraintId("perpendicular"),
      targets: [
        { entityId: firstId, kind: "entity" },
        { entityId: secondId, kind: "entity" },
      ],
      type: "perpendicular",
    });
    const partial = applyCopyEntities(
      before,
      { basePoint: { x: 0, y: 0 }, entityIds: [firstId], targetPoint: { x: 4, y: 0 } },
      makeIdSequencer(3),
    );
    expect(partial.ok).toBe(true);
    expect(partial.patches.some((patch) => patch.kind === "constraintAdd")).toBe(false);
    expect(partial).toMatchObject({
      diagnostics: [
        {
          code: "copy.external-constraint-omitted",
          message: "Omitted 1 constraint connected to geometry outside the selection.",
          severity: "warning",
        },
      ],
      message: "Copied 1 entity. Omitted 1 constraint connected to geometry outside the selection.",
    });

    expect(
      applyCopyEntities(
        before,
        {
          basePoint: { x: 0, y: 0 },
          entityIds: [entityId("missing")],
          targetPoint: { x: 1, y: 1 },
        },
        makeIdSequencer(3),
      ),
    ).toMatchObject({ ok: false, patches: [] });

    const locked = document([
      {
        construction: false,
        end: { x: 2, y: 0 },
        id: firstId,
        kind: "line",
        locked: true,
        start: { x: 0, y: 0 },
      },
    ]);
    expect(
      applyCopyEntities(
        locked,
        { basePoint: { x: 0, y: 0 }, entityIds: [firstId], targetPoint: { x: 1, y: 1 } },
        makeIdSequencer(3),
      ),
    ).toMatchObject({ message: "Locked or fixed geometry cannot be copied", ok: false });
  });

  it("rejects fixed and point-locked sources atomically", () => {
    const sourceId = entityId("source");
    const source = {
      construction: false,
      end: { x: 2, y: 0 },
      id: sourceId,
      kind: "line" as const,
      start: { x: 0, y: 0 },
    };
    const clone = (before: ReturnType<typeof document>) =>
      applyCopyEntities(
        before,
        { basePoint: { x: 0, y: 0 }, entityIds: [sourceId], targetPoint: { x: 1, y: 1 } },
        makeIdSequencer(3),
      );

    const fixed = document([source]);
    fixed.sketch.constraints.push({
      id: constraintId("fixed"),
      targets: [{ entityId: sourceId, kind: "entity" }],
      type: "fixed",
    });
    const fixedSnapshot = JSON.stringify(fixed);
    expect(clone(fixed)).toMatchObject({
      message: "Locked or fixed geometry cannot be copied",
      ok: false,
      patches: [],
    });
    expect(JSON.stringify(fixed)).toBe(fixedSnapshot);

    const pointLocked = document([source]);
    const line = pointLocked.sketch.entities[0];
    if (!line || line.kind !== "line") throw new Error("Expected source Line");
    const point = pointLocked.sketch.points.find((candidate) => candidate.id === line.startPointId);
    if (!point) throw new Error("Expected source point");
    const pointIndex = pointLocked.sketch.points.indexOf(point);
    pointLocked.sketch.points[pointIndex] = { ...point, locked: true };
    const pointLockedSnapshot = JSON.stringify(pointLocked);
    expect(clone(pointLocked)).toMatchObject({
      message: "Locked or fixed geometry cannot be copied",
      ok: false,
      patches: [],
    });
    expect(JSON.stringify(pointLocked)).toBe(pointLockedSnapshot);
  });
});

describe("copyEntities through executeCoreCommandEffect", () => {
  it.effect("commits exact forward/inverse evidence", () =>
    Effect.gen(function* () {
      const sourceId = entityId("line");
      const before = document([
        {
          construction: false,
          end: { x: 10, y: 0 },
          id: sourceId,
          kind: "line",
          start: { x: 0, y: 0 },
        },
      ]);
      const result = yield* executeCoreCommandEffect(
        before,
        {
          type: "copyEntities",
          payload: {
            basePoint: { x: 0, y: 0 },
            entityIds: [sourceId],
            targetPoint: { x: 50, y: 50 },
          },
        },
        { commandId: "copy-1", idSerialInitial: 3 },
      );
      expect(result.status).toBe("committed");
      if (result.status !== "committed") return;
      expect(result.transaction.patches).toHaveLength(3);
      expect(result.transaction.inversePatches).toHaveLength(3);
      expect(result.after.sketch.entities).toHaveLength(2);
    }),
  );
});

function document(
  entities: Parameters<typeof sketchFixture>[0]["entities"],
  weldByCoordinate = false,
): ShapeDocument & { sketch: ReturnType<typeof sketchFixture> } {
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({ constraints: [], dimensions: [], entities, weldByCoordinate }),
    title: "Copy test",
    version: shapeDocumentVersion,
  };
}
