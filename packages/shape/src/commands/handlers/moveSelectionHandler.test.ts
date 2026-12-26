import { resolvedFixtureEntity, sketchFixture } from "../../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { executeCoreCommandEffect } from "../../test/executeCommandEffect";
import { ShapeDocumentSchema } from "../../schema/shapeDocument";
import type { ShapeDocument } from "../../model/shapeDocument";
import { defaultExportSettings, shapeDocumentVersion } from "../../model/shapeDocument";
import type { FixtureResolvedLineEntity } from "../../test/sketchFixture";
import { unsafeBrandEntityId } from "../../model/ids";
function documentWithLine(): ShapeDocument {
  const entity: FixtureResolvedLineEntity = {
    id: unsafeBrandEntityId("e1"),
    kind: "line",
    start: { x: 0, y: 0 },
    end: { x: 10, y: 0 },
    construction: false,
  };
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({ entities: [entity], constraints: [], dimensions: [] }),
    title: "Move test",
    version: shapeDocumentVersion,
  };
}

describe("moveSelection through executeCoreCommandEffect (solver-maintained)", () => {
  describe("direct command execution", () => {
    it.effect(
      "a moveSelection of a free line commits with point patches from the solver diff",
      () =>
        Effect.gen(function* () {
          const before = documentWithLine();
          const result = yield* executeCoreCommandEffect(
            before,
            {
              type: "moveSelection",
              payload: {
                basePoint: { x: 0, y: 0 },
                selection: [{ kind: "entity", entityId: unsafeBrandEntityId("e1") }],
                targetPoint: { x: 5, y: 0 },
              },
            },
            { commandId: "move-1", idSerialInitial: 2 },
          );

          expect(result.status).toBe("committed");
          if (result.status === "committed") {
            // Geometry moves through the two durable endpoint point records.
            expect(result.transaction.patches).toHaveLength(2);
            expect(result.transaction.patches.every((patch) => patch.kind === "pointReplace")).toBe(
              true,
            );
            expect(result.transaction.inversePatches).toHaveLength(2);

            const moved = resolvedFixtureEntity(
              result.after.sketch,
              unsafeBrandEntityId("e1"),
              "line",
            );
            expect(moved.start).toEqual({ x: 5, y: 0 });
            expect(moved.end).toEqual({ x: 15, y: 0 });
            expect("appearance" in moved).toBe(false);
            yield* Schema.decodeUnknownEffect(ShapeDocumentSchema)(result.after);
          }
        }),
    );

    it.effect("a moveSelection with zero delta is classified as no-op", () =>
      Effect.gen(function* () {
        const result = yield* executeCoreCommandEffect(
          documentWithLine(),
          {
            type: "moveSelection",
            payload: {
              basePoint: { x: 0, y: 0 },
              selection: [{ kind: "entity", entityId: unsafeBrandEntityId("e1") }],
              targetPoint: { x: 0, y: 0 },
            },
          },
          { commandId: "move-2", idSerialInitial: 2 },
        );
        expect(result.status).toBe("no-op");
      }),
    );
  });
});
