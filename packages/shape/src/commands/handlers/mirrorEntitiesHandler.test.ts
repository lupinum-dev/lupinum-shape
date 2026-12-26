import { sketchFixture, type FixtureResolvedSketchEntity } from "../../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { applyMirrorEntities } from "./mirrorEntitiesHandler";
import { executeCoreCommandEffect } from "../../test/executeCommandEffect";
import { makeIdSequencer } from "../idSequencer";
import type { ShapeDocument } from "../../model/shapeDocument";
import { defaultExportSettings, shapeDocumentVersion } from "../../model/shapeDocument";
import {
  unsafeBrandConstraintId,
  unsafeBrandDimensionId,
  unsafeBrandDimensionalConstraintId,
  unsafeBrandEntityId,
  unsafeBrandRegionId,
} from "../../model/ids";
import type { MutableShapeDocument } from "../../test/mutableDocument";
import { createShapeDocument } from "../../model/shapeDocument";
import { splitSquareFixture } from "../../test/splitSquareFixture";
import { classifyPointInRegion, rebuildRegions } from "../../geometry/regions";
import { unsafeBrandPointId } from "../../model/ids";

function documentWithSourceAndAxis(): MutableShapeDocument {
  const source: Extract<FixtureResolvedSketchEntity, { kind: "line" }> = {
    id: unsafeBrandEntityId("e1"),
    kind: "line",
    start: { x: 0, y: 1 },
    end: { x: 5, y: 1 },
    construction: false,
  };
  const axis: Extract<FixtureResolvedSketchEntity, { kind: "line" }> = {
    id: unsafeBrandEntityId("e2"),
    kind: "line",
    start: { x: 0, y: 0 },
    end: { x: 10, y: 0 },
    construction: false,
  };
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({ entities: [source, axis], constraints: [], dimensions: [] }),
    title: "Mirror test",
    version: shapeDocumentVersion,
  };
}

describe("applyMirrorEntities", () => {
  it.each([true, false])(
    "mirrors face sides and keeps each fill on the reflected original face (linked: %s)",
    (linked) => {
      const state = splitSquareFixture();
      const sourceEntityIds = state.entities.map((entity) => entity.id);
      state.points.push(
        { id: unsafeBrandPointId("axis-top"), x: 20, y: 0 },
        { id: unsafeBrandPointId("axis-bottom"), x: 20, y: 10 },
      );
      state.entities.push({
        id: unsafeBrandEntityId("axis"),
        kind: "line",
        startPointId: unsafeBrandPointId("axis-top"),
        endPointId: unsafeBrandPointId("axis-bottom"),
        construction: true,
      });
      state.regions.push(
        {
          id: unsafeBrandRegionId("left"),
          outerSeedEntityId: unsafeBrandEntityId("middle"),
          outerSeedDirection: "reverse",
          holeSeedEntityIds: [],
          fillRule: "evenodd",
          fill: "#ff0000",
        },
        {
          id: unsafeBrandRegionId("right"),
          outerSeedEntityId: unsafeBrandEntityId("middle"),
          outerSeedDirection: "forward",
          holeSeedEntityIds: [],
          fillRule: "evenodd",
          fill: "#0000ff",
        },
      );
      const result = applyMirrorEntities(
        createShapeDocument(state),
        { sourceEntityIds, axisEntityId: unsafeBrandEntityId("axis"), linked },
        makeIdSequencer(100),
      );
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.message);
      const copies = result.nextDocument.sketch.regions.filter(
        (region) => region.id !== "left" && region.id !== "right",
      );
      expect(copies.map(({ fill, outerSeedDirection }) => ({ fill, outerSeedDirection }))).toEqual([
        { fill: "#ff0000", outerSeedDirection: "forward" },
        { fill: "#0000ff", outerSeedDirection: "reverse" },
      ]);
      expect(rebuildRegions(result.nextDocument.sketch).diagnostics).toEqual([]);
      expect(
        classifyPointInRegion(result.nextDocument.sketch, copies[0]!.id, { x: 38, y: 5 })
          .membership,
      ).toBe("inside");
      expect(
        classifyPointInRegion(result.nextDocument.sketch, copies[1]!.id, { x: 38, y: 5 })
          .membership,
      ).toBe("outside");
    },
  );

  it("rejects when the axis is not a line", () => {
    const sequencer = makeIdSequencer(3);
    const document: ShapeDocument = {
      ...documentWithSourceAndAxis(),
      sketch: sketchFixture({
        entities: [
          {
            id: unsafeBrandEntityId("e1"),
            kind: "circle",
            center: { x: 0, y: 0 },
            radius: 5,
            construction: false,
          },
        ],
        constraints: [],
        dimensions: [],
      }),
    };
    const outcome = applyMirrorEntities(
      document,
      {
        sourceEntityIds: [],
        axisEntityId: unsafeBrandEntityId("e1"),
      },
      sequencer,
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain("axis");
  });

  it("rejects when the axis is also in the source list", () => {
    const sequencer = makeIdSequencer(3);
    const outcome = applyMirrorEntities(
      documentWithSourceAndAxis(),
      {
        sourceEntityIds: [unsafeBrandEntityId("e2")],
        axisEntityId: unsafeBrandEntityId("e2"),
      },
      sequencer,
    );
    expect(outcome.ok).toBe(false);
  });

  it("rejects when no valid source entities exist", () => {
    const sequencer = makeIdSequencer(3);
    const outcome = applyMirrorEntities(
      documentWithSourceAndAxis(),
      {
        sourceEntityIds: [unsafeBrandEntityId("e404")],
        axisEntityId: unsafeBrandEntityId("e2"),
      },
      sequencer,
    );
    expect(outcome.ok).toBe(false);
  });

  it("normalizes source order and duplicates before allocating identities", () => {
    const before = documentWithSourceAndAxis();
    const sourceId = unsafeBrandEntityId("e1");
    const axisEntityId = unsafeBrandEntityId("e2");
    const first = applyMirrorEntities(
      before,
      { axisEntityId, sourceEntityIds: [sourceId] },
      makeIdSequencer(3),
    );
    const second = applyMirrorEntities(
      before,
      { axisEntityId, sourceEntityIds: [sourceId, sourceId] },
      makeIdSequencer(3),
    );

    expect(first).toEqual(second);
  });

  it("rejects Ellipse sources until rotated ellipses are representable", () => {
    const document = documentWithSourceAndAxis();
    const source = document.sketch.entities[0];
    if (!source || source.kind !== "line") throw new Error("Expected line source");
    document.sketch.entities[0] = {
      centerPointId: source.startPointId,
      construction: false,
      id: source.id,
      kind: "ellipse",
      radiusX: 8,
      radiusY: 4,
    };

    const outcome = applyMirrorEntities(
      document,
      { axisEntityId: unsafeBrandEntityId("e2"), sourceEntityIds: [source.id] },
      makeIdSequencer(3),
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.message).toBe("Ellipse mirror needs rotated-ellipse support");
  });

  it("emits mirrored entityAdd + mirror constraintAdd + axis construction flip", () => {
    const sequencer = makeIdSequencer(3);
    const outcome = applyMirrorEntities(
      documentWithSourceAndAxis(),
      {
        sourceEntityIds: [unsafeBrandEntityId("e1")],
        axisEntityId: unsafeBrandEntityId("e2"),
      },
      sequencer,
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.patches.filter((patch) => patch.kind === "pointAdd")).toHaveLength(2);
    expect(outcome.patches.some((patch) => patch.kind === "entityReplace")).toBe(true);
    expect(outcome.patches.some((patch) => patch.kind === "entityAdd")).toBe(true);
    const constraintPatch = outcome.patches.find((patch) => patch.kind === "constraintAdd");
    if (!constraintPatch || constraintPatch.kind !== "constraintAdd") {
      throw new Error("Expected mirror constraint patch");
    }
    expect(constraintPatch.constraint).toMatchObject({
      axis: { entityId: unsafeBrandEntityId("e2"), kind: "entity" },
      counterparts: [
        { entityId: unsafeBrandEntityId("e1"), kind: "entity" },
        { entityId: unsafeBrandEntityId("e5"), kind: "entity" },
      ],
      type: "mirror",
    });
    expect(constraintPatch.constraint).not.toHaveProperty("targets");
    expect(outcome.message).toContain("axis marked guide");
  });

  it("skips the axis flip when the axis is already construction", () => {
    const sequencer = makeIdSequencer(3);
    const base = documentWithSourceAndAxis();
    const constructionAxis = base.sketch.entities[1];
    if (constructionAxis.kind !== "line") throw new Error("Expected line axis");
    base.sketch.entities[1] = { ...constructionAxis, construction: true };

    const outcome = applyMirrorEntities(
      base,
      {
        sourceEntityIds: [unsafeBrandEntityId("e1")],
        axisEntityId: unsafeBrandEntityId("e2"),
      },
      sequencer,
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.patches.filter((patch) => patch.kind === "pointAdd")).toHaveLength(2);
    expect(outcome.patches.some((patch) => patch.kind === "entityReplace")).toBe(false);
    expect(outcome.message).toBe("Mirror created");
  });

  it("preserves durable appearance and metadata without copying lock state", () => {
    const document = documentWithSourceAndAxis();
    const original = document.sketch.entities[0];
    if (original.kind !== "line") throw new Error("Expected line source");
    const source = {
      ...original,
      appearance: { stroke: "none", strokeWidth: 2 } as const,
      exportRole: "source" as const,
      hidden: true,
      label: "Wing",
    };
    document.sketch.entities[0] = source;

    const outcome = applyMirrorEntities(
      document,
      {
        sourceEntityIds: [source.id],
        axisEntityId: unsafeBrandEntityId("e2"),
      },
      makeIdSequencer(3),
    );

    expect(outcome.ok).toBe(true);
    const added = outcome.patches.find((patch) => patch.kind === "entityAdd");
    if (!added || added.kind !== "entityAdd") throw new Error("Expected mirrored entityAdd");
    expect(added.entity.exportRole).toBe("source");
    expect(added.entity.appearance).toEqual({ stroke: "none", strokeWidth: 2 });
    expect(added.entity.hidden).toBe(true);
    expect(added.entity.label).toBe("Wing");
    expect(added.entity.locked).toBeUndefined();
    expect(
      outcome.patches.every(
        (patch) => patch.kind !== "pointAdd" || patch.point.locked === undefined,
      ),
    ).toBe(true);
  });

  it("copies fully-contained Region intent and reports deliberately omitted relations", () => {
    const axisEntityId = unsafeBrandEntityId("axis");
    const circleId = unsafeBrandEntityId("circle");
    const radiusConstraintId = unsafeBrandDimensionalConstraintId("radius");
    const document: MutableShapeDocument = {
      exportSettings: { ...defaultExportSettings },
      sketch: sketchFixture({
        constraints: [
          {
            id: radiusConstraintId,
            mode: "driving",
            targets: [{ entityId: circleId, kind: "entity" }],
            type: "radius",
            value: 5,
          },
          {
            id: unsafeBrandConstraintId("external"),
            targets: [
              { entityId: circleId, kind: "entity" },
              { entityId: axisEntityId, kind: "entity" },
            ],
            type: "perpendicular",
          },
        ],
        dimensions: [
          { constraintId: radiusConstraintId, id: unsafeBrandDimensionId("radius-label") },
        ],
        entities: [
          {
            center: { x: 0, y: 5 },
            construction: false,
            id: circleId,
            kind: "circle",
            radius: 5,
          },
          {
            construction: true,
            end: { x: 10, y: 0 },
            id: axisEntityId,
            kind: "line",
            start: { x: -10, y: 0 },
          },
        ],
      }),
      title: "Mirror Region test",
      version: shapeDocumentVersion,
    };
    document.sketch.regions.push({
      fill: "currentColor",
      fillRule: "nonzero",
      holeSeedEntityIds: [],
      id: unsafeBrandRegionId("disk"),
      outerSeedEntityId: circleId,
    });

    const outcome = applyMirrorEntities(
      document,
      { axisEntityId, sourceEntityIds: [circleId] },
      makeIdSequencer(20),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.patches.filter((patch) => patch.kind === "regionAdd")).toHaveLength(1);
    expect(outcome.diagnostics).toEqual([
      expect.objectContaining({
        code: "mirror.constraint-omitted",
        message:
          "1 selected-source constraint is represented by the persistent mirror relation instead of duplicated; 1 source dimension annotation was not duplicated; 1 constraint connected to geometry outside the selection was omitted.",
        severity: "warning",
      }),
    ]);
  });

  it("rejects locked source geometry atomically", () => {
    const document = documentWithSourceAndAxis();
    const source = document.sketch.entities[0];
    if (!source) throw new Error("Expected source");
    document.sketch.entities[0] = { ...source, locked: true };

    expect(
      applyMirrorEntities(
        document,
        { axisEntityId: unsafeBrandEntityId("e2"), sourceEntityIds: [source.id] },
        makeIdSequencer(3),
      ),
    ).toMatchObject({
      message: "Locked or fixed geometry cannot be mirrored",
      ok: false,
      patches: [],
    });
  });

  it("rejects fixed and point-locked source geometry atomically", () => {
    const sourceId = unsafeBrandEntityId("e1");
    const axisEntityId = unsafeBrandEntityId("e2");
    const mirror = (before: MutableShapeDocument) =>
      applyMirrorEntities(
        before,
        { axisEntityId, sourceEntityIds: [sourceId] },
        makeIdSequencer(3),
      );

    const fixed = documentWithSourceAndAxis();
    fixed.sketch.constraints.push({
      id: unsafeBrandConstraintId("fixed"),
      targets: [{ entityId: sourceId, kind: "entity" }],
      type: "fixed",
    });
    const fixedSnapshot = JSON.stringify(fixed);
    expect(mirror(fixed)).toMatchObject({
      message: "Locked or fixed geometry cannot be mirrored",
      ok: false,
      patches: [],
    });
    expect(JSON.stringify(fixed)).toBe(fixedSnapshot);

    const pointLocked = documentWithSourceAndAxis();
    const source = pointLocked.sketch.entities.find((entity) => entity.id === sourceId);
    if (!source || source.kind !== "line") throw new Error("Expected source Line");
    const point = pointLocked.sketch.points.find(
      (candidate) => candidate.id === source.startPointId,
    );
    if (!point) throw new Error("Expected source point");
    const pointIndex = pointLocked.sketch.points.indexOf(point);
    pointLocked.sketch.points[pointIndex] = { ...point, locked: true };
    const pointLockedSnapshot = JSON.stringify(pointLocked);
    expect(mirror(pointLocked)).toMatchObject({
      message: "Locked or fixed geometry cannot be mirrored",
      ok: false,
      patches: [],
    });
    expect(JSON.stringify(pointLocked)).toBe(pointLockedSnapshot);
  });
});

describe("mirrorEntities through executeCoreCommandEffect", () => {
  describe("direct command execution", () => {
    it.effect("commits a real mirror with a full transaction", () =>
      Effect.gen(function* () {
        const result = yield* executeCoreCommandEffect(
          documentWithSourceAndAxis(),
          {
            type: "mirrorEntities",
            payload: {
              sourceEntityIds: [unsafeBrandEntityId("e1")],
              axisEntityId: unsafeBrandEntityId("e2"),
            },
          },
          { commandId: "mir-1", idSerialInitial: 3 },
        );
        expect(result.status).toBe("committed");
        if (result.status === "committed") {
          expect(result.transaction.patches).toHaveLength(5);
          expect(result.transaction.inversePatches).toHaveLength(5);
          expect(result.after.sketch.entities).toHaveLength(3);
          expect(result.after.sketch.constraints).toHaveLength(1);
        }
      }),
    );
  });
});
