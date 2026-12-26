import { sketchFixture } from "../../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { applyCreateCircle, type CreateCirclePayload } from "./createCircleHandler";
import { executeCoreCommandEffect } from "../../test/executeCommandEffect";
import { makeIdSequencer } from "../idSequencer";
import { applyPatchSet, invertPatchSet } from "../../transactions/patchApplier";
import type { ShapeDocument } from "../../model/shapeDocument";
import { defaultExportSettings, shapeDocumentVersion } from "../../model/shapeDocument";
import { resolveEntity } from "../../model/resolveEntity";
function emptyDocument(): ShapeDocument {
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({ entities: [], constraints: [], dimensions: [] }),
    title: "Circle test",
    version: shapeDocumentVersion,
  };
}

describe("applyCreateCircle (pure handler)", () => {
  it("rejects a circle with a non-finite center", () => {
    const sequencer = makeIdSequencer(1);
    const outcome = applyCreateCircle(
      emptyDocument(),
      { center: { kind: "new", point: { x: Number.NaN, y: 0 } }, radius: 5, construction: false },
      sequencer,
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toBe("Circle center is invalid");
  });

  it("rejects a circle with a non-positive radius", () => {
    const sequencer = makeIdSequencer(1);
    const outcome = applyCreateCircle(
      emptyDocument(),
      { center: { kind: "new", point: { x: 0, y: 0 } }, radius: 0, construction: false },
      sequencer,
    );
    expect(outcome.ok).toBe(false);
  });

  it("emits an entityAdd patch for a valid circle", () => {
    const sequencer = makeIdSequencer(1);
    const outcome = applyCreateCircle(
      emptyDocument(),
      { center: { kind: "new", point: { x: 1, y: 2 } }, radius: 4, construction: false },
      sequencer,
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error("Expected committed circle");
    expect(outcome.patches).toHaveLength(2);
    const patch = outcome.patches.find((candidate) => candidate.kind === "entityAdd");
    if (!patch) throw new Error("Expected entityAdd patch");
    if (patch.kind !== "entityAdd") throw new Error("Expected entityAdd patch");
    expect(patch.entity.kind).toBe("circle");
    if (patch.entity.kind === "circle") {
      expect(patch.entity.radius).toBe(4);
      const resolved = resolveEntity(outcome.nextDocument.sketch, patch.entity);
      if (resolved.kind !== "circle") throw new Error("Expected circle");
      expect(resolved.center).toEqual({ x: 1, y: 2 });
    }
  });

  it("patches round-trip cleanly", () => {
    const sequencer = makeIdSequencer(1);
    const before = emptyDocument();
    const outcome = applyCreateCircle(
      before,
      { center: { kind: "new", point: { x: 5, y: 5 } }, radius: 10, construction: false },
      sequencer,
    );
    if (!outcome.ok) throw new Error("Expected success");

    const afterSketch = applyPatchSet(before.sketch, outcome.patches);
    const inverse = invertPatchSet(before.sketch, outcome.patches);
    const backSketch = applyPatchSet(afterSketch, inverse);
    expect(backSketch).toEqual(before.sketch);
  });
});

describe("createCircle through executeCoreCommandEffect (end-to-end)", () => {
  describe("direct command execution", () => {
    it.effect("real createCircle command produces a committed result with full transaction", () =>
      Effect.gen(function* () {
        const before = emptyDocument();
        const result = yield* executeCoreCommandEffect(
          before,
          {
            type: "createCircle",
            payload: {
              center: { kind: "new", point: { x: 0, y: 0 } },
              radius: 3,
              construction: false,
            } satisfies CreateCirclePayload,
          },
          { commandId: "circle-1", idSerialInitial: 1 },
        );

        expect(result.status).toBe("committed");
        if (result.status !== "committed") return;
        expect(result.transaction.patches).toHaveLength(2);
        expect(result.transaction.inversePatches).toHaveLength(2);
        expect(result.after.sketch.entities).toHaveLength(1);
      }),
    );

    it.effect("malformed radius is classified as rejected", () =>
      Effect.gen(function* () {
        const before = emptyDocument();
        const result = yield* executeCoreCommandEffect(
          before,
          {
            type: "createCircle",
            payload: {
              center: { kind: "new", point: { x: 0, y: 0 } },
              radius: -1,
              construction: false,
            } satisfies CreateCirclePayload,
          },
          { commandId: "circle-2", idSerialInitial: 1 },
        );

        expect(result.status).toBe("rejected");
        expect(result.after).toBe(before);
      }),
    );
  });
});
