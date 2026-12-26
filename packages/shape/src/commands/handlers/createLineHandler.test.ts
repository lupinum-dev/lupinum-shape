import { sketchFixture } from "../../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { applyCreateLine, type CreateLinePayload } from "./createLineHandler";
import { executeCoreCommandEffect } from "../../test/executeCommandEffect";
import { makeIdSequencer } from "../idSequencer";
import { applyPatchSet, invertPatchSet } from "../../transactions/patchApplier";
import type { ShapeDocument } from "../../model/shapeDocument";
import { defaultExportSettings, shapeDocumentVersion } from "../../model/shapeDocument";
import { unsafeBrandEntityId, unsafeBrandPointId } from "../../model/ids";
function emptyDocument(): ShapeDocument {
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({ entities: [], constraints: [], dimensions: [] }),
    title: "Test sketch",
    version: shapeDocumentVersion,
  };
}

describe("applyCreateLine (pure handler)", () => {
  it.each([
    [true, true, true],
    [true, false, undefined],
    [false, true, undefined],
  ])(
    "persists infinite only for construction helpers (%s, %s)",
    (construction, infinite, expected) => {
      const outcome = applyCreateLine(
        emptyDocument(),
        {
          start: { kind: "new", point: { x: 0, y: 0 } },
          end: { kind: "new", point: { x: 10, y: 0 } },
          construction,
          infinite,
        },
        makeIdSequencer(1),
      );
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error("Line creation failed");
      expect(outcome.nextDocument.sketch.entities[0]).toHaveProperty("construction", construction);
      const entity = outcome.nextDocument.sketch.entities[0];
      expect(entity?.kind === "line" ? entity.infinite : undefined).toBe(expected);
    },
  );

  it("rejects a line with non-finite coordinates", () => {
    const sequencer = makeIdSequencer(1);
    const payload: CreateLinePayload = {
      start: { kind: "new", point: { x: Number.NaN, y: 0 } },
      end: { kind: "new", point: { x: 1, y: 1 } },
      construction: false,
    };
    const outcome = applyCreateLine(emptyDocument(), payload, sequencer);
    expect(outcome.ok).toBe(false);
    expect(outcome.patches).toEqual([]);
  });

  it("rejects a zero-length line", () => {
    const sequencer = makeIdSequencer(1);
    const payload: CreateLinePayload = {
      start: { kind: "new", point: { x: 1, y: 1 } },
      end: { kind: "new", point: { x: 1, y: 1 } },
      construction: false,
    };
    const outcome = applyCreateLine(emptyDocument(), payload, sequencer);
    expect(outcome.ok).toBe(false);
  });

  it("rejects when previousEntityId does not exist", () => {
    const sequencer = makeIdSequencer(1);
    const payload: CreateLinePayload = {
      start: { kind: "new", point: { x: 0, y: 0 } },
      end: { kind: "new", point: { x: 1, y: 0 } },
      construction: false,
      previousEntityId: "e404" as never,
    };
    const outcome = applyCreateLine(emptyDocument(), payload, sequencer);
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toBe("Line chain target missing");
  });

  it("emits an entityAdd patch for a valid line", () => {
    const sequencer = makeIdSequencer(1);
    const payload: CreateLinePayload = {
      start: { kind: "new", point: { x: 0, y: 0 } },
      end: { kind: "new", point: { x: 10, y: 0 } },
      construction: false,
    };
    const outcome = applyCreateLine(emptyDocument(), payload, sequencer);

    expect(outcome.ok).toBe(true);
    expect(outcome.patches.map((patch) => patch.kind)).toEqual([
      "pointAdd",
      "pointAdd",
      "entityAdd",
    ]);
    const patch = outcome.patches.find((candidate) => candidate.kind === "entityAdd");
    if (!patch || patch.kind !== "entityAdd") throw new Error("Expected entityAdd patch");
    expect(patch.entity.id).toBe("e1");
    expect(patch.entity.kind).toBe("line");
  });

  it("reuses the previous endpoint when chained to a previous line", () => {
    const sequencer = makeIdSequencer(1);
    // First create a base line so the chain target exists.
    const firstOutcome = applyCreateLine(
      emptyDocument(),
      {
        start: { kind: "new", point: { x: 0, y: 0 } },
        end: { kind: "new", point: { x: 1, y: 0 } },
        construction: false,
      },
      sequencer,
    );
    if (!firstOutcome.ok) throw new Error("Setup line failed");

    const second = applyCreateLine(
      firstOutcome.nextDocument,
      {
        start: { kind: "existing", pointId: unsafeBrandPointId("p3") },
        end: { kind: "new", point: { x: 2, y: 0 } },
        construction: false,
        previousEntityId: "e1" as never,
      },
      sequencer,
    );

    expect(second.ok).toBe(true);
    expect(second.patches).toHaveLength(2);
    expect(second.patches.map((patch) => patch.kind)).toEqual(["pointAdd", "entityAdd"]);
  });

  it("persists an inferred axis relation in the same canonical line command", () => {
    const outcome = applyCreateLine(
      emptyDocument(),
      {
        construction: false,
        end: { kind: "new", point: { x: 10, y: 0 } },
        inferredConstraintType: "horizontal",
        start: { kind: "new", point: { x: 0, y: 0 } },
      },
      makeIdSequencer(1),
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.patches).toHaveLength(4);
    expect(outcome.patches[3]).toMatchObject({
      constraint: {
        targets: [{ entityId: "e1", kind: "entity" }],
        type: "horizontal",
      },
      kind: "constraintAdd",
    });
  });

  it("returns the closed-chain selection when requested by the tool payload", () => {
    const sequencer = makeIdSequencer(1);
    const first = applyCreateLine(
      emptyDocument(),
      {
        start: { kind: "new", point: { x: 0, y: 0 } },
        end: { kind: "new", point: { x: 1, y: 0 } },
        construction: false,
      },
      sequencer,
    );
    if (!first.ok) throw new Error("Setup line failed");

    const second = applyCreateLine(
      first.nextDocument,
      {
        start: { kind: "existing", pointId: unsafeBrandPointId("p3") },
        end: { kind: "existing", pointId: unsafeBrandPointId("p2") },
        construction: false,
        closeToEntityId: "e1" as never,
        previousEntityId: "e1" as never,
        selectCreatedWithEntityIds: ["e1" as never],
      },
      sequencer,
    );

    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.selection).toEqual([
      { kind: "entity", entityId: "e1" },
      { kind: "entity", entityId: "e4" },
    ]);
  });

  it("patches round-trip cleanly through applyPatchSet + invertPatchSet", () => {
    const sequencer = makeIdSequencer(1);
    const before = emptyDocument();
    const outcome = applyCreateLine(
      before,
      {
        start: { kind: "new", point: { x: 0, y: 0 } },
        end: { kind: "new", point: { x: 5, y: 5 } },
        construction: false,
      },
      sequencer,
    );
    if (!outcome.ok) throw new Error("Expected success");

    const afterSketch = applyPatchSet(before.sketch, outcome.patches);
    expect(afterSketch.entities).toHaveLength(1);

    const inverse = invertPatchSet(before.sketch, outcome.patches);
    const backSketch = applyPatchSet(afterSketch, inverse);
    expect(backSketch).toEqual(before.sketch);
  });
});

describe("createLine through executeCoreCommandEffect (end-to-end)", () => {
  describe("direct command execution", () => {
    it.effect(
      "a real createLine command produces a committed CoreResult with full transaction",
      () =>
        Effect.gen(function* () {
          const before = emptyDocument();
          const result = yield* executeCoreCommandEffect(
            before,
            {
              type: "createLine",
              payload: {
                start: { kind: "new", point: { x: 0, y: 0 } },
                end: { kind: "new", point: { x: 10, y: 0 } },
                construction: false,
              } satisfies CreateLinePayload,
            },
            { commandId: "cmd-1", idSerialInitial: 1 },
          );

          expect(result.status).toBe("committed");
          if (result.status !== "committed") return;

          // Patches are present (full transaction)
          expect(result.transaction.patches).toHaveLength(3);
          expect(result.transaction.inversePatches).toHaveLength(3);
          expect(result.transaction.beforeSketchIdSignature).toBeTypeOf("string");
          expect(result.transaction.changedEntityIds).toEqual(["e1"]);

          // Document is value-different
          expect(result.after.sketch.entities).toHaveLength(1);

          // Input immutability
          expect(before.sketch.entities).toEqual([]);
        }),
    );

    it.effect("a malformed createLine payload is classified as rejected, not a defect", () =>
      Effect.gen(function* () {
        const before = emptyDocument();
        const result = yield* executeCoreCommandEffect(
          before,
          {
            type: "createLine",
            payload: {
              start: { kind: "new", point: { x: Number.NaN, y: 0 } },
              end: { kind: "new", point: { x: 1, y: 0 } },
              construction: false,
            } satisfies CreateLinePayload,
          },
          { commandId: "cmd-2", idSerialInitial: 1 },
        );

        expect(result.status).toBe("rejected");
        expect(result.after).toBe(before);
      }),
    );

    it.effect("a closed line chain selects the created chain entities", () =>
      Effect.gen(function* () {
        const before = emptyDocument();
        const first = yield* executeCoreCommandEffect(
          before,
          {
            type: "createLine",
            payload: {
              start: { kind: "new", point: { x: 0, y: 0 } },
              end: { kind: "new", point: { x: 10, y: 0 } },
              construction: false,
            },
          },
          { commandId: "cmd-chain-1", idSerialInitial: 1 },
        );
        if (first.status !== "committed") throw new Error("Expected first line");

        const second = yield* executeCoreCommandEffect(
          first.after,
          {
            type: "createLine",
            payload: {
              start: { kind: "existing", pointId: unsafeBrandPointId("p3") },
              end: { kind: "existing", pointId: unsafeBrandPointId("p2") },
              construction: false,
              closeToEntityId: unsafeBrandEntityId("e1"),
              previousEntityId: unsafeBrandEntityId("e1"),
              selectCreatedWithEntityIds: [unsafeBrandEntityId("e1")],
            },
          },
          { commandId: "cmd-chain-2", idSerialInitial: 4 },
        );

        expect(second.status).toBe("committed");
        if (second.status !== "committed") return;
        expect(second.selection).toEqual([
          { kind: "entity", entityId: unsafeBrandEntityId("e1") },
          { kind: "entity", entityId: unsafeBrandEntityId("e4") },
        ]);
      }),
    );

    it.effect("undo via inverse patches restores the original sketch", () =>
      Effect.gen(function* () {
        const before = emptyDocument();
        const result = yield* executeCoreCommandEffect(
          before,
          {
            type: "createLine",
            payload: {
              start: { kind: "new", point: { x: 0, y: 0 } },
              end: { kind: "new", point: { x: 7, y: 0 } },
              construction: false,
            } satisfies CreateLinePayload,
          },
          { commandId: "cmd-3", idSerialInitial: 1 },
        );

        if (result.status !== "committed") throw new Error("Expected committed");
        const inverse = result.transaction.inversePatches;
        const restoredSketch = applyPatchSet(result.after.sketch, inverse);
        expect(restoredSketch).toEqual(before.sketch);
      }),
    );
  });
});
