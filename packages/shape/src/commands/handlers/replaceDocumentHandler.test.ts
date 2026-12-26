import { sketchFixture } from "../../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { applyReplaceDocument } from "./documentCommandHandlers";
import { executeCoreCommandEffect } from "../../test/executeCommandEffect";
import { applyDocumentPatchSet, invertDocumentPatchSet } from "../../transactions/documentPatch";
import type { ShapeDocument } from "../../model/shapeDocument";
import { defaultExportSettings, shapeDocumentVersion } from "../../model/shapeDocument";
import type { FixtureResolvedLineEntity } from "../../test/sketchFixture";
import { unsafeBrandEntityId } from "../../model/ids";
function documentWithEntity(title: string, entityX: number): ShapeDocument {
  const entity: FixtureResolvedLineEntity = {
    id: unsafeBrandEntityId("e1"),
    kind: "line",
    start: { x: 0, y: 0 },
    end: { x: entityX, y: 0 },
    construction: false,
  };
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({ entities: [entity], constraints: [], dimensions: [] }),
    title,
    version: shapeDocumentVersion,
  };
}

describe("replaceDocument (pure handler)", () => {
  it("returns no-change when the documents are structurally identical", () => {
    const document = documentWithEntity("Same", 10);
    const replacement = documentWithEntity("Same", 10);
    const outcome = applyReplaceDocument(document, { document: replacement });
    expect(outcome.ok).toBe(true);
    expect(outcome.documentPatches ?? []).toEqual([]);
  });

  it("emits a documentReplace patch when documents differ", () => {
    const before = documentWithEntity("Old", 10);
    const after = documentWithEntity("New", 20);
    const outcome = applyReplaceDocument(before, { document: after });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error("Expected replaceDocument to commit");
    expect(outcome.documentPatches).toHaveLength(1);
    expect(outcome.documentPatches?.[0].kind).toBe("documentReplace");
    expect(outcome.nextDocument.title).toBe("New");
  });

  it("documentReplace round-trips through invert", () => {
    const before = documentWithEntity("Old", 10);
    const after = documentWithEntity("New", 20);
    const outcome = applyReplaceDocument(before, { document: after });
    if (!outcome.documentPatches?.length) throw new Error("Expected patches");

    const applied = applyDocumentPatchSet(before, outcome.documentPatches);
    expect(applied.title).toBe("New");

    const inverse = invertDocumentPatchSet(outcome.documentPatches);
    const back = applyDocumentPatchSet(applied, inverse);
    expect(back.title).toBe("Old");
  });

  it("supports a custom history label", () => {
    const before = documentWithEntity("Old", 10);
    const after = documentWithEntity("New", 20);
    const outcome = applyReplaceDocument(before, { document: after, label: "Imported project" });
    expect(outcome.message).toBe("Imported project");
  });

  it("prefers the user-facing completion message when provided", () => {
    const before = documentWithEntity("Old", 10);
    const after = documentWithEntity("New", 20);
    const outcome = applyReplaceDocument(before, {
      document: after,
      label: "Load project",
      message: "Loaded project (1 entities)",
    });
    expect(outcome.message).toBe("Loaded project (1 entities)");
  });
});

describe("replaceDocument through executeCoreCommandEffect", () => {
  describe("direct command execution", () => {
    it.effect("commits a real replacement with documentReplace in the transaction", () =>
      Effect.gen(function* () {
        const before = documentWithEntity("Original", 10);
        const after = documentWithEntity("Imported", 50);
        const result = yield* executeCoreCommandEffect(
          before,
          {
            type: "replaceDocument",
            payload: {
              document: after,
              label: "Imported",
              message: "Loaded project (1 entities)",
            },
          },
          { commandId: "replace-1", idSerialInitial: 1 },
        );
        expect(result.status).toBe("committed");
        if (result.status === "committed") {
          expect(result.transaction.documentPatches).toHaveLength(1);
          expect(result.transaction.inverseDocumentPatches).toHaveLength(1);
          expect(result.transaction.changedEntityIds).toEqual([unsafeBrandEntityId("e1")]);
          expect(result.transaction.changedPointIds).toEqual(
            before.sketch.points.map((point) => point.id).sort(),
          );
          expect(result.transaction.label).toBe("Loaded project (1 entities)");
          expect(result.after.title).toBe("Imported");
        }
      }),
    );

    it.effect("a redundant replace is no-op", () =>
      Effect.gen(function* () {
        const document = documentWithEntity("Same", 10);
        const result = yield* executeCoreCommandEffect(
          document,
          { type: "replaceDocument", payload: { document: documentWithEntity("Same", 10) } },
          { commandId: "replace-2", idSerialInitial: 1 },
        );
        expect(result.status).toBe("no-op");
      }),
    );
  });
});
