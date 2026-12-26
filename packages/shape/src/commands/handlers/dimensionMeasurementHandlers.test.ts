import { sketchFixture } from "../../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  applyAddAngleDimension,
  applyAddLinearDimension,
  applyAddLineDimensions,
  applyAddRadialDimension,
  type AddLinearDimensionPayload,
} from "./dimensionMeasurementHandlers";
import { executeCoreCommandEffect } from "../../test/executeCommandEffect";
import { makeIdSequencer } from "../idSequencer";
import type { ShapeDocument } from "../../model/shapeDocument";
import { defaultExportSettings, shapeDocumentVersion } from "../../model/shapeDocument";
import type {
  FixtureResolvedCircleEntity,
  FixtureResolvedLineEntity,
} from "../../test/sketchFixture";
import { unsafeBrandConstraintId, unsafeBrandEntityId } from "../../model/ids";
import { dimensionValue } from "../../model/sketch";
import { getDimensionConstraint } from "../../constraints/dimensions";
import { applyCoreTransaction } from "../../transactions/transactionApplier";
import { parseShapeDocumentEffect } from "../../schema/parseShapeDocumentEffect";
function documentForDimensionTests(): ShapeDocument {
  const lineA: FixtureResolvedLineEntity = {
    id: unsafeBrandEntityId("e1"),
    kind: "line",
    start: { x: 0, y: 0 },
    end: { x: 10, y: 0 },
    construction: false,
  };
  const lineB: FixtureResolvedLineEntity = {
    id: unsafeBrandEntityId("e2"),
    kind: "line",
    start: { x: 0, y: 0 },
    end: { x: 0, y: 10 },
    construction: false,
  };
  const circle: FixtureResolvedCircleEntity = {
    id: unsafeBrandEntityId("e3"),
    kind: "circle",
    center: { x: 5, y: 5 },
    radius: 4,
    construction: false,
  };
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({ entities: [lineA, lineB, circle], constraints: [], dimensions: [] }),
    title: "Dim measurement",
    version: shapeDocumentVersion,
  };
}

describe("dimension measurement handlers (pure)", () => {
  it("addLinearDimension rejects identical endpoints", () => {
    const sequencer = makeIdSequencer(4);
    const document = documentForDimensionTests();
    const line = document.sketch.entities.find((entity) => entity.id === "e1");
    if (!line || line.kind !== "line") throw new Error("Expected line fixture");
    const outcome = applyAddLinearDimension(
      document,
      {
        first: { kind: "point", pointId: line.startPointId },
        second: { kind: "point", pointId: line.startPointId },
        mode: "horizontal",
        role: "driving",
      },
      sequencer,
    );
    expect(outcome.ok).toBe(false);
  });

  it("addLinearDimension measures horizontal distance from endpoints", () => {
    const sequencer = makeIdSequencer(4);
    const document = documentForDimensionTests();
    const line = document.sketch.entities.find((entity) => entity.id === "e1");
    if (!line || line.kind !== "line") throw new Error("Expected line fixture");
    const outcome = applyAddLinearDimension(
      document,
      {
        first: { kind: "point", pointId: line.startPointId },
        second: { kind: "point", pointId: line.endPointId },
        mode: "horizontal",
        role: "driving",
      },
      sequencer,
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.patches).toHaveLength(2);
    expect(outcome.patches[0].kind).toBe("constraintAdd");
    if (outcome.patches[0].kind === "constraintAdd") {
      const constraint = outcome.patches[0].constraint;
      if ("value" in constraint) {
        expect(constraint.value).toBe(10);
      } else {
        throw new Error("Expected dimensional constraint");
      }
    }
  });

  it("addAngleDimension requires two lines", () => {
    const sequencer = makeIdSequencer(4);
    const outcome = applyAddAngleDimension(
      documentForDimensionTests(),
      {
        firstLineId: unsafeBrandEntityId("e1"),
        role: "driving",
        secondLineId: unsafeBrandEntityId("e3"), // circle, not a line
      },
      sequencer,
    );
    expect(outcome.ok).toBe(false);
  });

  it("addAngleDimension measures the included angle between two lines", () => {
    const sequencer = makeIdSequencer(4);
    const outcome = applyAddAngleDimension(
      documentForDimensionTests(),
      {
        firstLineId: unsafeBrandEntityId("e1"),
        role: "driving",
        secondLineId: unsafeBrandEntityId("e2"),
      },
      sequencer,
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.patches).toHaveLength(2);
  });

  it("addRadialDimension rejects non-round entities", () => {
    const sequencer = makeIdSequencer(4);
    const outcome = applyAddRadialDimension(
      documentForDimensionTests(),
      { entityId: unsafeBrandEntityId("e1"), role: "driving" }, // line
      sequencer,
    );
    expect(outcome.ok).toBe(false);
  });

  it("does not persist ambiguous Ellipse radial dimensions", () => {
    const base = documentForDimensionTests();
    const line = base.sketch.entities[0];
    if (!line || line.kind !== "line") throw new Error("Expected line fixture");
    const ellipse = {
      centerPointId: line.startPointId,
      construction: false,
      id: line.id,
      kind: "ellipse" as const,
      radiusX: 8,
      radiusY: 4,
    };
    const document: ShapeDocument = {
      ...base,
      sketch: { ...base.sketch, entities: [ellipse, ...base.sketch.entities.slice(1)] },
    };

    const outcome = applyAddRadialDimension(
      document,
      { entityId: line.id, role: "driving" },
      makeIdSequencer(4),
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.message).toBe("Radius dimensions support Circle and Arc geometry");
  });

  it("addRadialDimension measures a circle diameter", () => {
    const sequencer = makeIdSequencer(4);
    const outcome = applyAddRadialDimension(
      documentForDimensionTests(),
      { entityId: unsafeBrandEntityId("e3"), role: "driving" },
      sequencer,
    );
    expect(outcome.ok).toBe(true);
    if (outcome.patches[0].kind === "constraintAdd") {
      const constraint = outcome.patches[0].constraint;
      if ("value" in constraint) {
        expect(constraint.value).toBe(8); // diameter = 2 * radius
      }
    }
  });

  it("creates reference dimensions without storing duplicate values", () => {
    const document = documentForDimensionTests();
    const line = document.sketch.entities.find((entity) => entity.id === "e1");
    if (!line || line.kind !== "line") throw new Error("Expected line fixture");
    const linear = applyAddLinearDimension(
      document,
      {
        first: { kind: "point", pointId: line.startPointId },
        mode: "aligned",
        role: "reference",
        second: { kind: "point", pointId: line.endPointId },
      },
      makeIdSequencer(4),
    );
    const angle = applyAddAngleDimension(
      document,
      {
        firstLineId: unsafeBrandEntityId("e1"),
        role: "reference",
        secondLineId: unsafeBrandEntityId("e2"),
      },
      makeIdSequencer(4),
    );
    const radial = applyAddRadialDimension(
      document,
      { entityId: unsafeBrandEntityId("e3"), role: "reference" },
      makeIdSequencer(4),
    );
    const batch = applyAddLineDimensions(
      document,
      {
        dimensions: [{ lineId: unsafeBrandEntityId("e1"), mode: "aligned" }],
        role: "reference",
      },
      makeIdSequencer(4),
    );

    for (const outcome of [linear, angle, radial, batch]) {
      expect(outcome.ok).toBe(true);
      const patch = outcome.patches[0];
      if (!patch || patch.kind !== "constraintAdd") throw new Error("Expected constraint patch");
      expect(patch.constraint).toMatchObject({ mode: "reference" });
      expect(patch.constraint).not.toHaveProperty("value");
    }
  });
});

describe("dimension measurement handlers through executeCoreCommandEffect", () => {
  describe("direct command execution", () => {
    it.effect("addAngleDimension end-to-end", () =>
      Effect.gen(function* () {
        const result = yield* executeCoreCommandEffect(
          documentForDimensionTests(),
          {
            type: "addAngleDimension",
            payload: {
              firstLineId: unsafeBrandEntityId("e1"),
              role: "driving",
              secondLineId: unsafeBrandEntityId("e2"),
            },
          },
          { commandId: "angle-1", idSerialInitial: 4 },
        );
        expect(result.status).toBe("committed");
        if (result.status === "committed") {
          expect(result.transaction.patches).toHaveLength(2);
          expect(result.after.sketch.dimensions).toHaveLength(1);
          expect(result.after.sketch.constraints).toHaveLength(1);
        }
      }),
    );

    it.effect(
      "rejects a redundant driving dimension and accepts the same measurement as reference",
      () =>
        Effect.gen(function* () {
          const document = documentForDimensionTests();
          const line = document.sketch.entities.find((entity) => entity.id === "e1");
          if (!line || line.kind !== "line") throw new Error("Expected line fixture");
          const fixedDocument: ShapeDocument = {
            ...document,
            sketch: {
              ...document.sketch,
              points: document.sketch.points.map((point) =>
                point.id === line.startPointId || point.id === line.endPointId
                  ? { ...point, locked: true }
                  : point,
              ),
            },
          };
          const payload = {
            first: { kind: "point" as const, pointId: line.startPointId },
            mode: "aligned" as const,
            second: { kind: "point" as const, pointId: line.endPointId },
          };
          const rejected = yield* executeCoreCommandEffect(
            fixedDocument,
            { type: "addLinearDimension", payload: { ...payload, role: "driving" } },
            { commandId: "redundant-driving", idSerialInitial: 4 },
          );
          expect(rejected.status).toBe("rejected");
          expect(rejected.after).toBe(fixedDocument);
          expect(rejected.diagnostics).toMatchObject([
            { code: "dimension-redundant", severity: "error" },
          ]);

          const accepted = yield* executeCoreCommandEffect(
            fixedDocument,
            { type: "addLinearDimension", payload: { ...payload, role: "reference" } },
            { commandId: "reference", idSerialInitial: 4 },
          );
          expect(accepted.status).toBe("committed");
          expect(accepted.after.sketch.constraints).toMatchObject([{ mode: "reference" }]);
        }),
    );

    it.effect(
      "keeps independent batch dimensions driving when only one needs reference fallback",
      () =>
        Effect.gen(function* () {
          const document = documentForDimensionTests();
          const mixedDocument: ShapeDocument = {
            ...document,
            sketch: {
              ...document.sketch,
              entities: document.sketch.entities.map((entity) =>
                entity.id === "e1" ? { ...entity, locked: true } : entity,
              ),
            },
          };
          const dimensions = [
            { lineId: unsafeBrandEntityId("e1"), mode: "horizontal" as const },
            { lineId: unsafeBrandEntityId("e2"), mode: "vertical" as const },
          ];
          const rejected = yield* executeCoreCommandEffect(
            mixedDocument,
            { type: "addLineDimensions", payload: { dimensions, role: "driving" } },
            { commandId: "mixed-driving", idSerialInitial: 4 },
          );
          expect(rejected.status).toBe("rejected");
          expect(rejected.after).toBe(mixedDocument);

          const accepted = yield* executeCoreCommandEffect(
            mixedDocument,
            {
              type: "addLineDimensions",
              payload: { dimensions, role: "reference-if-redundant" },
            },
            { commandId: "mixed-fallback", idSerialInitial: 4 },
          );
          expect(accepted.status).toBe("committed");
          expect(accepted.after.sketch.constraints).toMatchObject([
            { mode: "reference", type: "horizontalDistance" },
            { mode: "driving", type: "verticalDistance" },
          ]);
        }),
    );

    it.effect(
      "recomputes after each fallback so an equal-length batch retains one absolute driver",
      () =>
        Effect.gen(function* () {
          const document = documentForDimensionTests();
          const equalDocument: ShapeDocument = {
            ...document,
            sketch: {
              ...document.sketch,
              constraints: [
                {
                  id: unsafeBrandConstraintId("equal-lines"),
                  targets: [
                    { entityId: unsafeBrandEntityId("e1"), kind: "entity" },
                    { entityId: unsafeBrandEntityId("e2"), kind: "entity" },
                  ],
                  type: "equal",
                },
              ],
            },
          };
          const result = yield* executeCoreCommandEffect(
            equalDocument,
            {
              type: "addLineDimensions",
              payload: {
                dimensions: [
                  { lineId: unsafeBrandEntityId("e1"), mode: "aligned" },
                  { lineId: unsafeBrandEntityId("e2"), mode: "aligned" },
                ],
                role: "reference-if-redundant",
              },
            },
            { commandId: "equal-fallback", idSerialInitial: 4 },
          );

          expect(result.status).toBe("committed");
          expect(result.after.sketch.constraints.slice(1)).toMatchObject([
            { mode: "reference", type: "distance" },
            { mode: "driving", type: "distance" },
          ]);
          expect(result.solverRecords?.[0]?.degreesOfFreedom).toBe(9);
        }),
    );

    it.effect(
      "tracks a canonical driving edit through a value-less reference, history, and project decode",
      () =>
        Effect.gen(function* () {
          const before = documentForDimensionTests();
          const line = before.sketch.entities.find((entity) => entity.id === "e1");
          if (!line || line.kind !== "line") throw new Error("Expected line fixture");
          const targets: Pick<AddLinearDimensionPayload, "first" | "second"> = {
            first: { kind: "point", pointId: line.startPointId },
            second: { kind: "point", pointId: line.endPointId },
          };
          const driving = yield* executeCoreCommandEffect(
            before,
            {
              type: "addLinearDimension",
              payload: { ...targets, mode: "aligned", role: "driving" },
            },
            { commandId: "tracking-driver", idSerialInitial: 4 },
          );
          if (driving.status !== "committed") throw new Error("Expected driving dimension");
          const reference = yield* executeCoreCommandEffect(
            driving.after,
            {
              type: "addLinearDimension",
              payload: { ...targets, mode: "horizontal", role: "reference" },
            },
            { commandId: "tracking-reference", idSerialInitial: 5 },
          );
          if (reference.status !== "committed") throw new Error("Expected reference dimension");
          const [drivingDimension, referenceDimension] = reference.after.sketch.dimensions;
          if (!drivingDimension || !referenceDimension) throw new Error("Expected two dimensions");

          const edited = yield* executeCoreCommandEffect(
            reference.after,
            {
              type: "editDimension",
              payload: { dimensionId: drivingDimension.id, value: 16 },
            },
            { commandId: "tracking-edit", idSerialInitial: 6 },
          );
          if (edited.status !== "committed") throw new Error("Expected driving edit");
          expect(dimensionValue(edited.after.sketch, referenceDimension)).toBeCloseTo(16, 9);
          expect(
            getDimensionConstraint(edited.after.sketch, referenceDimension),
          ).not.toHaveProperty("value");

          const undone = applyCoreTransaction(edited.after, edited.transaction, "undo");
          expect(dimensionValue(undone.sketch, referenceDimension)).toBeCloseTo(10, 9);
          const redone = applyCoreTransaction(undone, edited.transaction, "redo");
          expect(dimensionValue(redone.sketch, referenceDimension)).toBeCloseTo(16, 9);

          const decoded = yield* parseShapeDocumentEffect(JSON.stringify(redone));
          expect(dimensionValue(decoded.sketch, referenceDimension)).toBeCloseTo(16, 9);
          expect(getDimensionConstraint(decoded.sketch, referenceDimension)).not.toHaveProperty(
            "value",
          );
        }),
    );
  });
});
