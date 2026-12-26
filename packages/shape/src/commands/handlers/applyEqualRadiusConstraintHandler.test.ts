import { sketchFixture } from "../../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { applyEqualRadiusConstraint } from "./applyEqualRadiusConstraintHandler";
import { executeCoreCommandEffect } from "../../test/executeCommandEffect";
import { makeIdSequencer } from "../idSequencer";
import type { ShapeDocument } from "../../model/shapeDocument";
import { defaultExportSettings, shapeDocumentVersion } from "../../model/shapeDocument";
import type {
  FixtureResolvedCircleEntity,
  FixtureResolvedLineEntity,
} from "../../test/sketchFixture";
import { unsafeBrandEntityId } from "../../model/ids";
function documentWithTwoCircles(): ShapeDocument {
  const a: FixtureResolvedCircleEntity = {
    id: unsafeBrandEntityId("e1"),
    kind: "circle",
    center: { x: 0, y: 0 },
    radius: 5,
    construction: false,
  };
  const b: FixtureResolvedCircleEntity = {
    id: unsafeBrandEntityId("e2"),
    kind: "circle",
    center: { x: 10, y: 0 },
    radius: 8,
    construction: false,
  };
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({ entities: [a, b], constraints: [], dimensions: [] }),
    title: "Equal radius",
    version: shapeDocumentVersion,
  };
}

describe("applyEqualRadiusConstraint (pure)", () => {
  it("rejects when an entity is not a circle/arc", () => {
    const sequencer = makeIdSequencer(1);
    const line: FixtureResolvedLineEntity = {
      id: unsafeBrandEntityId("e2"),
      kind: "line",
      start: { x: 0, y: 0 },
      end: { x: 1, y: 0 },
      construction: false,
    };
    const document: ShapeDocument = {
      ...documentWithTwoCircles(),
      sketch: sketchFixture({
        constraints: [],
        dimensions: [],
        entities: [
          {
            id: unsafeBrandEntityId("e1"),
            kind: "circle",
            center: { x: 0, y: 0 },
            radius: 5,
            construction: false,
          },
          line,
        ],
      }),
    };
    const outcome = applyEqualRadiusConstraint(
      document,
      {
        firstEntityId: unsafeBrandEntityId("e1"),
        secondEntityId: unsafeBrandEntityId("e2"),
      },
      sequencer,
    );
    expect(outcome.ok).toBe(false);
  });

  it("rejects when the two entities are the same", () => {
    const sequencer = makeIdSequencer(1);
    const outcome = applyEqualRadiusConstraint(
      documentWithTwoCircles(),
      {
        firstEntityId: unsafeBrandEntityId("e1"),
        secondEntityId: unsafeBrandEntityId("e1"),
      },
      sequencer,
    );
    expect(outcome.ok).toBe(false);
  });

  it("emits one structural constraint and one solver goal when radii differ", () => {
    const sequencer = makeIdSequencer(1);
    const outcome = applyEqualRadiusConstraint(
      documentWithTwoCircles(),
      {
        firstEntityId: unsafeBrandEntityId("e1"),
        secondEntityId: unsafeBrandEntityId("e2"),
      },
      sequencer,
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.patches).toHaveLength(1);
    expect(outcome.patches[0].kind).toBe("constraintAdd");
    expect(outcome.solverGoals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ parameterId: "entity:e2:radius", target: 5 }),
      ]),
    );
  });
});

describe("applyEqualRadiusConstraint through executeCoreCommandEffect", () => {
  describe("direct command execution", () => {
    it.effect("commits the equal-radius adjustment with inverse patches", () =>
      Effect.gen(function* () {
        const result = yield* executeCoreCommandEffect(
          documentWithTwoCircles(),
          {
            type: "applyEqualRadiusConstraint",
            payload: {
              firstEntityId: unsafeBrandEntityId("e1"),
              secondEntityId: unsafeBrandEntityId("e2"),
            },
          },
          { commandId: "er-1", idSerialInitial: 3 },
        );
        expect(result.status).toBe("committed");
        if (result.status === "committed") {
          expect(result.transaction.patches).toHaveLength(2);
          const second = result.after.sketch.entities.find(
            (entity) => entity.id === unsafeBrandEntityId("e2"),
          );
          if (second?.kind === "circle") {
            expect(second.radius).toBe(5);
          }
        }
      }),
    );
  });
});
