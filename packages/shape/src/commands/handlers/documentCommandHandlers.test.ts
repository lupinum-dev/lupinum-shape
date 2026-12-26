import { sketchFixture } from "../../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { applyRenameDocument } from "./documentCommandHandlers";
import { executeCoreCommandEffect } from "../../test/executeCommandEffect";
import { applyDocumentPatchSet, invertDocumentPatchSet } from "../../transactions/documentPatch";
import type { ShapeDocument } from "../../model/shapeDocument";
import { defaultExportSettings, shapeDocumentVersion } from "../../model/shapeDocument";
function emptyDocument(title = "Initial"): ShapeDocument {
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({ entities: [], constraints: [], dimensions: [] }),
    title,
    version: shapeDocumentVersion,
  };
}

describe("document command handlers (pure)", () => {
  it("renameDocument rejects an empty title", () => {
    const outcome = applyRenameDocument(emptyDocument(), { title: "   " });
    expect(outcome.ok).toBe(false);
  });

  it("renameDocument returns no-change when title is unchanged", () => {
    const outcome = applyRenameDocument(emptyDocument("Initial"), { title: "Initial" });
    expect(outcome.ok).toBe(true);
    expect(outcome.documentPatches ?? []).toEqual([]);
  });

  it("renameDocument emits a documentTitleSet patch", () => {
    const before = emptyDocument("Initial");
    const outcome = applyRenameDocument(before, { title: "Renamed" });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error("Expected rename to commit");
    expect(outcome.documentPatches).toHaveLength(1);
    expect(outcome.documentPatches?.[0].kind).toBe("documentTitleSet");
    expect(outcome.nextDocument.title).toBe("Renamed");
  });

  it("rename patch round-trips through invert", () => {
    const before = emptyDocument("Initial");
    const outcome = applyRenameDocument(before, { title: "Renamed" });
    if (!outcome.ok || !outcome.documentPatches) throw new Error("Expected success");

    const after = applyDocumentPatchSet(before, outcome.documentPatches);
    const inverse = invertDocumentPatchSet(outcome.documentPatches);
    const back = applyDocumentPatchSet(after, inverse);
    expect(back.title).toBe("Initial");
  });
});

describe("document commands through executeCoreCommandEffect", () => {
  describe("direct command execution", () => {
    it.effect("renameDocument commits with a full transaction that has only document patches", () =>
      Effect.gen(function* () {
        const before = emptyDocument("Initial");
        const result = yield* executeCoreCommandEffect(
          before,
          { type: "renameDocument", payload: { title: "Renamed" } },
          { commandId: "rename-1", idSerialInitial: 1 },
        );
        expect(result.status).toBe("committed");
        if (result.status === "committed") {
          expect(result.transaction.patches).toEqual([]);
          expect(result.transaction.documentPatches).toHaveLength(1);
          expect(result.transaction.inverseDocumentPatches).toHaveLength(1);
          expect(result.after.title).toBe("Renamed");
        }
      }),
    );

    it.effect("renameDocument to the same title is classified as no-op", () =>
      Effect.gen(function* () {
        const result = yield* executeCoreCommandEffect(
          emptyDocument("Same"),
          { type: "renameDocument", payload: { title: "Same" } },
          { commandId: "rename-2", idSerialInitial: 1 },
        );
        expect(result.status).toBe("no-op");
      }),
    );
  });
});
