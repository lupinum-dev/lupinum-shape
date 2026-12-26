import { sketchFixture } from "../../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { applyCreateRectangle, type CreateRectanglePayload } from "./createRectangleHandler";
import { executeCoreCommandEffect } from "../../test/executeCommandEffect";
import { makeIdSequencer } from "../idSequencer";
import { applyPatchSet, invertPatchSet } from "../../transactions/patchApplier";
import type { ShapeDocument } from "../../model/shapeDocument";
import { defaultExportSettings, shapeDocumentVersion } from "../../model/shapeDocument";
import { unsafeBrandPointId } from "../../model/ids";
function emptyDocument(): ShapeDocument {
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({ entities: [], constraints: [], dimensions: [] }),
    title: "Rect test",
    version: shapeDocumentVersion,
  };
}

describe("applyCreateRectangle (pure handler)", () => {
  it("rejects a zero-width rectangle", () => {
    const sequencer = makeIdSequencer(1);
    const outcome = applyCreateRectangle(
      emptyDocument(),
      {
        first: { kind: "new", point: { x: 0, y: 0 } },
        second: { kind: "new", point: { x: 0, y: 10 } },
        construction: false,
      },
      sequencer,
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toBe("Rectangle size too small");
  });

  it("rejects a rectangle with a non-finite corner", () => {
    const sequencer = makeIdSequencer(1);
    const outcome = applyCreateRectangle(
      emptyDocument(),
      {
        first: { kind: "new", point: { x: Number.NaN, y: 0 } },
        second: { kind: "new", point: { x: 5, y: 5 } },
        construction: false,
      },
      sequencer,
    );
    expect(outcome.ok).toBe(false);
  });

  it("emits four welded points, four edges, and four axis constraints", () => {
    const sequencer = makeIdSequencer(1);
    const outcome = applyCreateRectangle(
      emptyDocument(),
      {
        first: { kind: "new", point: { x: 0, y: 0 } },
        second: { kind: "new", point: { x: 10, y: 5 } },
        construction: false,
      },
      sequencer,
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.patches).toHaveLength(12);
    const entityPatches = outcome.patches.filter((p) => p.kind === "entityAdd");
    const pointPatches = outcome.patches.filter((p) => p.kind === "pointAdd");
    const constraintPatches = outcome.patches.filter((p) => p.kind === "constraintAdd");
    expect(pointPatches).toHaveLength(4);
    expect(entityPatches).toHaveLength(4);
    expect(constraintPatches).toHaveLength(4);
  });

  it("maps acquired diagonal identities by quadrant without coordinate matching", () => {
    const cases = [
      { first: { x: 0, y: 0 }, firstCorner: "topLeft", second: { x: 10, y: 5 } },
      { first: { x: 10, y: 0 }, firstCorner: "topRight", second: { x: 0, y: 5 } },
      { first: { x: 0, y: 5 }, firstCorner: "bottomLeft", second: { x: 10, y: 0 } },
      { first: { x: 10, y: 5 }, firstCorner: "bottomRight", second: { x: 0, y: 0 } },
    ] as const;

    for (const fixture of cases) {
      const firstId = unsafeBrandPointId(`first-${fixture.firstCorner}`);
      const secondId = unsafeBrandPointId(`second-${fixture.firstCorner}`);
      const before: ShapeDocument = {
        ...emptyDocument(),
        sketch: {
          constraints: [],
          dimensions: [],
          regions: [],
          entities: [],
          points: [
            { id: firstId, ...fixture.first },
            { id: secondId, ...fixture.second },
          ],
        },
      };
      const outcome = applyCreateRectangle(
        before,
        {
          construction: false,
          first: { kind: "existing", pointId: firstId },
          second: { kind: "existing", pointId: secondId },
        },
        makeIdSequencer(100),
      );
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) continue;
      const lines = outcome.nextDocument.sketch.entities.filter((entity) => entity.kind === "line");
      const [top, right, bottom, left] = lines;
      const cornerIds = {
        bottomLeft: left?.startPointId,
        bottomRight: bottom?.startPointId,
        topLeft: top?.startPointId,
        topRight: right?.startPointId,
      };
      expect(cornerIds[fixture.firstCorner]).toBe(firstId);
      expect(new Set(Object.values(cornerIds))).toEqual(
        new Set(outcome.nextDocument.sketch.points.map((point) => point.id)),
      );
      expect(outcome.patches.filter((patch) => patch.kind === "pointAdd")).toHaveLength(2);
    }
  });

  it("rectangle patches round-trip cleanly", () => {
    const sequencer = makeIdSequencer(1);
    const before = emptyDocument();
    const outcome = applyCreateRectangle(
      before,
      {
        first: { kind: "new", point: { x: 0, y: 0 } },
        second: { kind: "new", point: { x: 10, y: 5 } },
        construction: false,
      },
      sequencer,
    );
    if (!outcome.ok) throw new Error("Expected success");

    const afterSketch = applyPatchSet(before.sketch, outcome.patches);
    const inverse = invertPatchSet(before.sketch, outcome.patches);
    const backSketch = applyPatchSet(afterSketch, inverse);
    expect(backSketch).toEqual(before.sketch);
  });
});

describe("createRectangle through executeCoreCommandEffect (end-to-end)", () => {
  describe("direct command execution", () => {
    it.effect("a real createRectangle command produces welded edges and axis constraints", () =>
      Effect.gen(function* () {
        const before = emptyDocument();
        const result = yield* executeCoreCommandEffect(
          before,
          {
            type: "createRectangle",
            payload: {
              first: { kind: "new", point: { x: 0, y: 0 } },
              second: { kind: "new", point: { x: 10, y: 5 } },
              construction: false,
            } satisfies CreateRectanglePayload,
          },
          { commandId: "rect-1", idSerialInitial: 1 },
        );

        expect(result.status).toBe("committed");
        if (result.status !== "committed") return;
        expect(result.after.sketch.entities).toHaveLength(4);
        expect(result.after.sketch.points).toHaveLength(4);
        expect(result.after.sketch.constraints).toHaveLength(4);
        expect(result.transaction.patches).toHaveLength(12);
        expect(result.transaction.inversePatches).toHaveLength(12);
      }),
    );
  });
});
