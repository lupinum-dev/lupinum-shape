import { sketchFixture } from "../../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { executeCoreCommandEffect } from "../../test/executeCommandEffect";
import type { ShapeDocument } from "../../model/shapeDocument";
import { defaultExportSettings, shapeDocumentVersion } from "../../model/shapeDocument";
import type { FixtureResolvedLineEntity } from "../../test/sketchFixture";
import type { DimensionalSketchConstraint } from "../../model/constraint";
import type { SketchDimension } from "../../model/dimension";
import {
  unsafeBrandConstraintId,
  unsafeBrandDimensionId,
  unsafeBrandDimensionalConstraintId,
  unsafeBrandEntityId,
  unsafeBrandPointId,
} from "../../model/ids";
function documentWithDimensionedLine(): ShapeDocument {
  const line: FixtureResolvedLineEntity = {
    id: unsafeBrandEntityId("e1"),
    kind: "line",
    start: { x: 0, y: 0 },
    end: { x: 10, y: 0 },
    construction: false,
  };
  const constraint: DimensionalSketchConstraint = {
    id: unsafeBrandConstraintId("c1"),
    mode: "driving",
    type: "horizontalDistance",
    targets: [
      { kind: "point", pointId: unsafeBrandPointId("e1:0:start") },
      { kind: "point", pointId: unsafeBrandPointId("e1:0:end") },
    ],
    value: 10,
  };
  const dimension: SketchDimension = {
    id: unsafeBrandDimensionId("d1"),
    constraintId: unsafeBrandDimensionalConstraintId("c1"),
  };
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({
      entities: [line],
      constraints: [constraint],
      dimensions: [dimension],
    }),
    title: "Edit dim test",
    version: shapeDocumentVersion,
  };
}

function documentWithReferenceDimension(): ShapeDocument {
  const document = documentWithDimensionedLine();
  const constraint = document.sketch.constraints[0];
  if (!constraint || !("mode" in constraint)) throw new Error("Expected dimension constraint");
  const reference: DimensionalSketchConstraint = {
    id: constraint.id,
    mode: "reference",
    targets: [
      { kind: "point", pointId: unsafeBrandPointId("e1:0:start") },
      { kind: "point", pointId: unsafeBrandPointId("e1:0:end") },
    ],
    type: "horizontalDistance",
  };
  return { ...document, sketch: { ...document.sketch, constraints: [reference] } };
}

function documentWithEqualDimensionedLines(): ShapeDocument {
  const firstId = unsafeBrandEntityId("equal-first");
  const secondId = unsafeBrandEntityId("equal-second");
  const firstConstraintId = unsafeBrandDimensionalConstraintId("equal-first-length");
  const secondConstraintId = unsafeBrandDimensionalConstraintId("equal-second-length");
  const equalId = unsafeBrandConstraintId("equal-lines");
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({
      constraints: [
        {
          id: firstConstraintId,
          mode: "driving",
          targets: [
            { kind: "point", pointId: unsafeBrandPointId("equal-first:0:start") },
            { kind: "point", pointId: unsafeBrandPointId("equal-first:0:end") },
          ],
          type: "distance",
          value: 4,
        },
        {
          id: secondConstraintId,
          mode: "driving",
          targets: [
            { kind: "point", pointId: unsafeBrandPointId("equal-second:1:start") },
            { kind: "point", pointId: unsafeBrandPointId("equal-second:1:end") },
          ],
          type: "distance",
          value: 4,
        },
        {
          id: equalId,
          targets: [
            { entityId: firstId, kind: "entity" },
            { entityId: secondId, kind: "entity" },
          ],
          type: "equal",
        },
      ],
      dimensions: [
        { constraintId: firstConstraintId, id: unsafeBrandDimensionId("equal-first-dimension") },
        {
          constraintId: secondConstraintId,
          id: unsafeBrandDimensionId("equal-second-dimension"),
        },
      ],
      entities: [
        {
          construction: false,
          end: { x: 4, y: 0 },
          id: firstId,
          kind: "line",
          start: { x: 0, y: 0 },
        },
        {
          construction: false,
          end: { x: 4, y: 3 },
          id: secondId,
          kind: "line",
          start: { x: 0, y: 3 },
        },
      ],
    }),
    title: "Equal dimension conflict",
    version: shapeDocumentVersion,
  };
}

describe("editDimension through executeCoreCommandEffect (solver-maintained)", () => {
  describe("direct command execution", () => {
    it.effect(
      "a real editDimension command solves the new value through the canonical solver",
      () =>
        Effect.gen(function* () {
          const result = yield* executeCoreCommandEffect(
            documentWithDimensionedLine(),
            {
              type: "editDimension",
              payload: {
                dimensionId: unsafeBrandDimensionId("d1"),
                value: 25,
              },
            },
            { commandId: "edit-1", idSerialInitial: 2 },
          );

          expect(result.status).toBe("committed");
          if (result.status === "committed") {
            const constraint = result.after.sketch.constraints[0];
            if ("value" in constraint) {
              expect(constraint.value).toBe(25);
            }
            // The constraint value change + the line length change produce patches.
            expect(result.transaction.patches.length).toBeGreaterThan(0);
          }
        }),
    );

    it.effect("rejects editing a reference measurement without mutating geometry", () =>
      Effect.gen(function* () {
        const before = documentWithReferenceDimension();
        const result = yield* executeCoreCommandEffect(
          before,
          {
            type: "editDimension",
            payload: { dimensionId: unsafeBrandDimensionId("d1"), value: 25 },
          },
          { commandId: "edit-reference", idSerialInitial: 2 },
        );

        expect(result.status).toBe("rejected");
        if (result.status !== "rejected") throw new Error("Expected rejected edit");
        expect(result.message).toBe("Reference dimensions cannot drive geometry");
        expect(result.after).toBe(before);
        expect(result.transaction).toBeNull();
      }),
    );

    it.effect("rejects unequal driving lengths joined by Equal with exact conflict evidence", () =>
      Effect.gen(function* () {
        const before = documentWithEqualDimensionedLines();
        const result = yield* executeCoreCommandEffect(
          before,
          {
            type: "editDimension",
            payload: {
              dimensionId: unsafeBrandDimensionId("equal-first-dimension"),
              value: 6,
            },
          },
          { commandId: "edit-equal-conflict", idSerialInitial: 3 },
        );

        expect(result.status).toBe("rejected");
        expect(result.after).toBe(before);
        expect(result.diagnostics).toHaveLength(3);
        expect(
          result.diagnostics.every((diagnostic) => diagnostic.code === "constraint-conflict"),
        ).toBe(true);
        expect(result.solverRecords?.[0]?.conflictAnalysis).toMatchObject({
          minimal: true,
          sources: [
            { constraintId: unsafeBrandConstraintId("equal-first-length"), kind: "constraint" },
            { constraintId: unsafeBrandConstraintId("equal-lines"), kind: "constraint" },
            { constraintId: unsafeBrandConstraintId("equal-second-length"), kind: "constraint" },
          ].sort((first, second) => first.constraintId.localeCompare(second.constraintId)),
          status: "certified",
        });
      }),
    );
  });
});
