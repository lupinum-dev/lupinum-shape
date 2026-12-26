import { sketchFixture } from "../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { parseShapeDocumentEffect } from "./parseShapeDocumentEffect";
import {
  createShapeDocument,
  cloneShapeDocument,
  serializeShapeDocument,
  shapeDocumentVersion,
} from "../model/shapeDocument";
import { DocumentDecodeError } from "../commands/coreErrors";
import {
  constraintId,
  dimensionId,
  dimensionalConstraintId,
  entityId,
  pointId,
} from "../test/idHelpers";
import type { MutableSketchState } from "../model/mutableSketch";
import { mutableShapeDocument } from "../test/mutableDocument";
import { validateSketchState } from "../constraints/validate";
import { resolveEntities } from "../model/resolveEntity";

const GeneratedLineDocumentSchema = Schema.Struct({
  endX: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(1000),
  ),
  serial: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(1000),
  ),
});

const GeneratedMalformedImportSchema = Schema.Struct({
  serial: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(1000),
  ),
});

function documentState(): MutableSketchState {
  return sketchFixture({
    constraints: [
      {
        id: constraintId("c1"),
        type: "coincident",
        targets: [
          { kind: "point", pointId: pointId("l1:0:end") },
          { kind: "point", pointId: pointId("b1:1:start") },
        ],
      },
      {
        id: constraintId("dc1"),
        mode: "driving",
        type: "distance",
        targets: [
          { kind: "point", pointId: pointId("l1:0:start") },
          { kind: "point", pointId: pointId("l1:0:end") },
        ],
        value: 10,
      },
    ],
    dimensions: [{ id: dimensionId("d1"), constraintId: dimensionalConstraintId("dc1") }],
    entities: [
      {
        id: entityId("l1"),
        kind: "line",
        start: { x: 0, y: 0 },
        end: { x: 10, y: 0 },
        construction: true,
      },
      {
        id: entityId("b1"),
        kind: "bezier",
        start: { x: 10, y: 0 },
        control1: { x: 13, y: 0 },
        control2: { x: 18, y: 4 },
        end: { x: 20, y: 0 },
        construction: false,
        appearance: { stroke: "none" },
        exportRole: "source",
      },
    ],
  });
}

function mutableDocumentState() {
  return mutableShapeDocument(createShapeDocument(documentState()));
}

describe("parseShapeDocumentEffect", () => {
  it.effect("decodes a serialized document round-trip", () =>
    Effect.gen(function* () {
      const original = createShapeDocument(
        sketchFixture({ entities: [], constraints: [], dimensions: [] }),
        {},
        "Round trip",
      );
      const json = serializeShapeDocument(original);

      const decoded = yield* parseShapeDocumentEffect(json);

      expect(decoded.version).toBe(shapeDocumentVersion);
      expect(decoded.title).toBe("Round trip");
      expect(decoded.sketch.entities).toEqual([]);
    }),
  );

  it.effect("decodes a document with sketch and export settings", () =>
    Effect.gen(function* () {
      const json = serializeShapeDocument(
        createShapeDocument(documentState(), {}, "Imported Mark"),
      );

      const decoded = yield* parseShapeDocumentEffect(json);

      expect(decoded.version).toBe(shapeDocumentVersion);
      expect(decoded.title).toBe("Imported Mark");
      expect(decoded.sketch.entities).toHaveLength(2);
    }),
  );

  it.effect.prop(
    "decodes generated valid line documents",
    [GeneratedLineDocumentSchema],
    ([input]) =>
      Effect.gen(function* () {
        const id = entityId(`generated-${input.serial}`);
        const json = serializeShapeDocument(
          createShapeDocument(
            sketchFixture({
              constraints: [],
              dimensions: [],
              entities: [
                {
                  construction: false,
                  end: { x: input.endX, y: 0 },
                  id,
                  kind: "line",
                  start: { x: 0, y: 0 },
                },
              ],
            }),
            {},
            `Generated ${input.serial}`,
          ),
        );

        const decoded = yield* parseShapeDocumentEffect(json);

        expect(decoded.title).toBe(`Generated ${input.serial}`);
        expect(resolveEntities(decoded.sketch)).toEqual([
          expect.objectContaining({
            construction: false,
            end: { x: input.endX, y: 0 },
            id,
            kind: "line",
            start: { x: 0, y: 0 },
          }),
        ]);
      }),
    { arbitrary: { runs: 25 } },
  );

  it.effect("surfaces DocumentDecodeError when the JSON is invalid", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(parseShapeDocumentEffect("{not json"));

      expect(exit._tag).toBe("Failure");
      if (exit._tag === "Failure") {
        const error = exit.cause;
        // The error should be a DocumentDecodeError, surfaced through the typed channel.
        expect(String(error)).toContain("DocumentDecodeError");
      }
    }),
  );

  it.effect("surfaces DocumentDecodeError when the project is malformed", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        parseShapeDocumentEffect(JSON.stringify({ not: "a project" })),
      );

      expect(exit._tag).toBe("Failure");
    }),
  );

  it.effect.prop(
    "rejects generated malformed project imports",
    [GeneratedMalformedImportSchema],
    ([input]) =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          parseShapeDocumentEffect(
            JSON.stringify({
              sketch: { entities: [{ id: `bad-${input.serial}` }] },
              version: shapeDocumentVersion,
            }),
          ),
        );

        expect(exit._tag).toBe("Failure");
      }),
    { arbitrary: { runs: 25 } },
  );

  it.effect("the decode error is a tagged DocumentDecodeError instance", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(parseShapeDocumentEffect("{}"));
      if (exit._tag === "Success") {
        throw new Error("Expected parse to fail");
      }
      const reason = exit.cause.reasons.find((r) => r._tag === "Fail");
      if (!reason || reason._tag !== "Fail") {
        throw new Error("Expected a Fail reason in the cause");
      }
      expect(reason.error).toBeInstanceOf(DocumentDecodeError);
      expect((reason.error as DocumentDecodeError)._tag).toBe("DocumentDecodeError");
    }),
  );

  it.effect("rejects malformed or unsupported project documents", () =>
    Effect.gen(function* () {
      yield* expectDecodeFailure("{", "Project JSON is invalid");
      yield* expectDecodeFailure(JSON.stringify({ version: 999 }), "Unsupported project version");
      yield* expectDecodeFailure(
        JSON.stringify({ version: 1, sketch: {} }),
        "Unsupported project version",
      );

      const unsupportedMetadata = mutableDocumentState();
      yield* expectDecodeFailure(
        JSON.stringify({
          ...unsupportedMetadata,
          variables: [{ id: "v-gap", name: "gap", unit: "unit", value: 8 }],
          variants: [{ id: "icon", name: "Icon", visibleEntityIds: ["l1"] }],
        }),
        "Unsupported project fields: variables, variants. This version can only open v6 sketch geometry; remove those fields or re-export from a compatible version.",
      );

      const unsupportedExportSetting = mutableDocumentState();
      yield* expectDecodeFailure(
        JSON.stringify({
          ...unsupportedExportSetting,
          exportSettings: {
            ...unsupportedExportSetting.exportSettings,
            theme: "dark",
          },
        }),
        "Project export settings are invalid",
      );

      const unsupportedEntityField = mutableDocumentState();
      yield* expectDecodeFailure(
        JSON.stringify({
          ...unsupportedEntityField,
          sketch: {
            ...unsupportedEntityField.sketch,
            entities: [
              {
                ...unsupportedEntityField.sketch.entities[0],
                html: "<script>",
              },
            ],
          },
        }),
        "Project sketch is invalid",
      );

      const vagueGenerationProvenance = mutableDocumentState();
      Reflect.set(vagueGenerationProvenance.sketch.entities[0]!, "generatedBy", "legacy-source");
      yield* expectDecodeFailure(
        JSON.stringify(vagueGenerationProvenance),
        "Project sketch is invalid",
      );

      const missingTitle = mutableDocumentState();
      delete (missingTitle as Partial<typeof missingTitle>).title;
      yield* expectDecodeFailure(JSON.stringify(missingTitle), "Project title is invalid");
    }),
  );

  it.effect("rejects project JSON that would create impossible sketch states", () =>
    Effect.gen(function* () {
      const unknownConstraint = mutableDocumentState();
      Reflect.set(unknownConstraint.sketch.constraints[0], "type", "banana");
      yield* expectDecodeFailure(JSON.stringify(unknownConstraint), "Project sketch is invalid");

      const badNode = mutableDocumentState();
      const firstConstraint = badNode.sketch.constraints[0];
      if (firstConstraint.type !== "coincident") throw new Error("Expected coincident constraint");
      const target = firstConstraint.targets[0];
      if (target.kind !== "point") throw new Error("Expected point target");
      Reflect.set(target, "pointId", "missing-point");
      yield* expectDecodeFailure(
        JSON.stringify(badNode),
        "Project sketch constraints are invalid: coincident constraint target is missing",
      );

      const missingDimensionValue = mutableDocumentState();
      Reflect.apply(Array.prototype.push, missingDimensionValue.sketch.constraints, [
        {
          id: constraintId("dc-missing-value"),
          mode: "driving",
          targets: [{ kind: "node", entityId: entityId("l1"), node: "radius" }],
          type: "radius",
        },
      ]);
      yield* expectDecodeFailure(
        JSON.stringify(missingDimensionValue),
        "Project sketch is invalid",
      );

      const badExportRole = mutableDocumentState();
      Reflect.set(badExportRole.sketch.entities[1], "exportRole", "archive");
      yield* expectDecodeFailure(JSON.stringify(badExportRole), "Project sketch is invalid");

      const badAppearance = mutableDocumentState();
      Reflect.set(badAppearance.sketch.entities[1], "appearance", { fill: "url(#x)" });
      yield* expectDecodeFailure(JSON.stringify(badAppearance), "Project sketch is invalid");

      const badRadius = mutableDocumentState();
      const badRadiusCenterId = badRadius.sketch.points[0]?.id;
      if (!badRadiusCenterId) throw new Error("Expected fixture point");
      badRadius.sketch.entities.push({
        id: entityId("c1"),
        kind: "circle",
        centerPointId: badRadiusCenterId,
        radius: 0,
        construction: false,
      });
      yield* expectDecodeFailure(JSON.stringify(badRadius), "Project sketch is invalid");
    }),
  );

  it.effect("rejects project JSON with dangling sketch references before runtime state", () =>
    Effect.gen(function* () {
      const missingConstraintTarget = mutableDocumentState();
      Reflect.set(missingConstraintTarget.sketch.constraints[0], "targets", [
        { kind: "point", pointId: pointId("missing") },
        { kind: "point", pointId: pointId("also-missing") },
      ]);
      yield* expectDecodeFailure(
        JSON.stringify(missingConstraintTarget),
        "Project sketch constraints are invalid: coincident constraint target is missing",
      );

      const missingDimensionConstraint = mutableDocumentState();
      (
        missingDimensionConstraint.sketch.dimensions[0] as unknown as { constraintId: string }
      ).constraintId = "missing-dc";
      yield* expectDecodeFailure(
        JSON.stringify(missingDimensionConstraint),
        "Project sketch constraints are invalid: Dimension constraint is missing",
      );

      const duplicateEntityId = mutableDocumentState();
      const duplicateLine = duplicateEntityId.sketch.entities[0];
      if (!duplicateLine || duplicateLine.kind !== "line") throw new Error("Expected line");
      duplicateEntityId.sketch.entities.push({ ...duplicateLine });
      yield* expectDecodeFailure(
        JSON.stringify(duplicateEntityId),
        'Project sketch constraints are invalid: Entity id "l1" is duplicated',
      );

      const duplicateConstraintId = mutableDocumentState();
      duplicateConstraintId.sketch.constraints.push({
        id: constraintId("c1"),
        type: "horizontal",
        targets: [{ kind: "entity", entityId: entityId("l1") }],
      });
      yield* expectDecodeFailure(
        JSON.stringify(duplicateConstraintId),
        'Project sketch constraints are invalid: Constraint id "c1" is duplicated',
      );

      const duplicateDimensionId = mutableDocumentState();
      duplicateDimensionId.sketch.dimensions.push({
        id: dimensionId("d1"),
        constraintId: dimensionalConstraintId("dc1"),
      });
      yield* expectDecodeFailure(
        JSON.stringify(duplicateDimensionId),
        'Project sketch constraints are invalid: Dimension id "d1" is duplicated',
      );

      const invalidRelationTargets = mutableDocumentState();
      invalidRelationTargets.sketch.constraints.push({
        id: constraintId("bad-parallel"),
        type: "parallel",
        targets: [
          { kind: "entity", entityId: entityId("l1") },
          { kind: "entity", entityId: entityId("b1") },
        ],
      });
      yield* expectDecodeFailure(
        JSON.stringify(invalidRelationTargets),
        "Project sketch constraints are invalid: parallel constraint targets must be line entities",
      );

      const duplicateAndInvalidRelation = mutableDocumentState();
      const secondDuplicateLine = duplicateAndInvalidRelation.sketch.entities[0];
      if (!secondDuplicateLine || secondDuplicateLine.kind !== "line") {
        throw new Error("Expected line");
      }
      duplicateAndInvalidRelation.sketch.entities.push({ ...secondDuplicateLine });
      duplicateAndInvalidRelation.sketch.constraints.push({
        id: constraintId("bad-perpendicular"),
        type: "perpendicular",
        targets: [
          { kind: "entity", entityId: entityId("l1") },
          { kind: "entity", entityId: entityId("b1") },
        ],
      });
      expect(validateSketchState(duplicateAndInvalidRelation.sketch)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: "duplicate-entity-id",
            entityId: entityId("l1"),
          }),
          expect.objectContaining({
            code: "invalid-constraint-target",
            constraintId: constraintId("bad-perpendicular"),
            message: "perpendicular constraint targets must be line entities",
          }),
        ]),
      );
      yield* expectDecodeFailure(
        JSON.stringify(duplicateAndInvalidRelation),
        'Project sketch constraints are invalid: Entity id "l1" is duplicated',
      );
    }),
  );

  it.effect("rejects invalid export settings", () =>
    Effect.gen(function* () {
      const badExportSettings = mutableDocumentState();
      badExportSettings.exportSettings.precision = 13;
      yield* expectDecodeFailure(
        JSON.stringify(badExportSettings),
        "Project export settings are invalid",
      );
    }),
  );
});

function expectDecodeFailure(json: string, message: string) {
  return Effect.gen(function* () {
    const exit = yield* Effect.exit(parseShapeDocumentEffect(json));
    if (exit._tag === "Success") {
      throw new Error("Expected parse to fail");
    }
    const reason = exit.cause.reasons.find((r) => r._tag === "Fail");
    if (!reason || reason._tag !== "Fail") {
      throw new Error("Expected a Fail reason in the cause");
    }
    expect(reason.error).toBeInstanceOf(DocumentDecodeError);
    expect((reason.error as DocumentDecodeError).message).toBe(message);
  });
}

it.effect("round-trips a rotational relation through project save and parse", () =>
  Effect.gen(function* () {
    const document = createShapeDocument({
      points: [
        { id: pointId("a"), x: 1, y: 0 },
        { id: pointId("b"), x: 0, y: 1 },
        { id: pointId("center"), x: 0, y: 0 },
      ],
      entities: [],
      dimensions: [],
      regions: [],
      constraints: [
        {
          id: constraintId("rotation"),
          type: "rotational",
          points: [pointId("a"), pointId("b")],
          center: pointId("center"),
          angle: Math.PI / 2,
        },
      ],
    });
    const decoded = yield* parseShapeDocumentEffect(serializeShapeDocument(document));
    expect(decoded).toEqual(document);
    expect(cloneShapeDocument(decoded)).toEqual(document);
  }),
);
