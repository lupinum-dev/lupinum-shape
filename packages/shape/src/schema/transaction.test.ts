import { sketchFixture } from "../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import {
  ConstraintAddPatchSchema,
  ConstraintRemovePatchSchema,
  ConstraintReplacePatchSchema,
  CoreTransactionSchema,
  DimensionAddPatchSchema,
  DimensionRemovePatchSchema,
  DimensionReplacePatchSchema,
  DomainPatchSchema,
  DocumentPatchSchema,
  EntityAddPatchSchema,
  EntityRemovePatchSchema,
  EntityReplacePatchSchema,
  PointAddPatchSchema,
  PointRemovePatchSchema,
  PointReplacePatchSchema,
} from "./transaction";
import { createShapeDocument, defaultExportSettings } from "../model/shapeDocument";

const emptySketch = sketchFixture({ constraints: [], dimensions: [], entities: [] });
const document = createShapeDocument(emptySketch);
const line = {
  id: "l1",
  kind: "line" as const,
  startPointId: "p1",
  endPointId: "p2",
  construction: false,
};
const movedLine = {
  ...line,
  label: "Moved line",
};
const point = { id: "p1", x: 0, y: 0 };
const movedPoint = { ...point, x: 12 };
const horizontalConstraint = {
  id: "c1",
  type: "horizontal" as const,
  targets: [{ entityId: "l1", kind: "entity" as const }],
};
const verticalConstraint = {
  ...horizontalConstraint,
  type: "vertical" as const,
};
const dimension = { constraintId: "c1", id: "d1" };
const movedDimension = { constraintId: "c1", id: "d2" };

const domainPatchCases = [
  {
    expectedClass: PointAddPatchSchema,
    input: { kind: "pointAdd", point, position: 0 },
  },
  {
    expectedClass: PointRemovePatchSchema,
    input: { before: point, kind: "pointRemove", pointId: "p1" },
  },
  {
    expectedClass: PointReplacePatchSchema,
    input: { after: movedPoint, before: point, kind: "pointReplace", pointId: "p1" },
  },
  {
    expectedClass: EntityAddPatchSchema,
    input: { entity: line, kind: "entityAdd", position: 0 },
  },
  {
    expectedClass: EntityRemovePatchSchema,
    input: { before: line, entityId: "l1", kind: "entityRemove" },
  },
  {
    expectedClass: EntityReplacePatchSchema,
    input: { after: movedLine, before: line, entityId: "l1", kind: "entityReplace" },
  },
  {
    expectedClass: ConstraintAddPatchSchema,
    input: { constraint: horizontalConstraint, kind: "constraintAdd", position: 0 },
  },
  {
    expectedClass: ConstraintRemovePatchSchema,
    input: { before: horizontalConstraint, constraintId: "c1", kind: "constraintRemove" },
  },
  {
    expectedClass: ConstraintReplacePatchSchema,
    input: {
      after: verticalConstraint,
      before: horizontalConstraint,
      constraintId: "c1",
      kind: "constraintReplace",
    },
  },
  {
    expectedClass: DimensionAddPatchSchema,
    input: { dimension, kind: "dimensionAdd", position: 0 },
  },
  {
    expectedClass: DimensionRemovePatchSchema,
    input: { before: dimension, dimensionId: "d1", kind: "dimensionRemove" },
  },
  {
    expectedClass: DimensionReplacePatchSchema,
    input: {
      after: movedDimension,
      before: dimension,
      dimensionId: "d1",
      kind: "dimensionReplace",
    },
  },
] as const;

describe("transaction schemas", () => {
  it.effect("decodes domain patches by id instead of array index", () =>
    Effect.gen(function* () {
      const patch = yield* Schema.decodeUnknownEffect(DomainPatchSchema)({
        kind: "entityAdd",
        entity: line,
        position: 0,
      });

      expect(patch.kind).toBe("entityAdd");
    }),
  );

  it.effect("decodes durable domain patch variants to plain values", () =>
    Effect.gen(function* () {
      for (const patchCase of domainPatchCases) {
        const patch = yield* Schema.decodeUnknownEffect(DomainPatchSchema)(patchCase.input);
        const encoded = yield* Schema.encodeUnknownEffect(DomainPatchSchema)(patch);

        expect(Schema.decodeUnknownOption(patchCase.expectedClass)(patchCase.input)._tag).toBe(
          "Some",
        );
        expect(patch).toEqual(patchCase.input);
        expect(encoded).toEqual(patchCase.input);
      }
    }),
  );

  it.effect("rejects malformed domain patches", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        Schema.decodeUnknownEffect(DomainPatchSchema)({
          kind: "entityRemove",
          path: ["entities", 0],
        }),
      );

      expect(exit._tag).toBe("Failure");
    }),
  );

  it.effect("decodes document patches", () =>
    Effect.gen(function* () {
      const patch = yield* Schema.decodeUnknownEffect(DocumentPatchSchema)({
        kind: "documentExportSettingsSet",
        before: { ...defaultExportSettings },
        after: { ...defaultExportSettings, padding: 8 },
      });

      expect(patch.kind).toBe("documentExportSettingsSet");
    }),
  );

  it.effect("decodes durable document patch variants to named classes", () =>
    Effect.gen(function* () {
      const titlePatch = yield* Schema.decodeUnknownEffect(DocumentPatchSchema)({
        after: "After",
        before: "Before",
        kind: "documentTitleSet",
      });
      const exportSettingsPatch = yield* Schema.decodeUnknownEffect(DocumentPatchSchema)({
        after: { ...defaultExportSettings, padding: 8 },
        before: { ...defaultExportSettings },
        kind: "documentExportSettingsSet",
      });
      const replacePatch = yield* Schema.decodeUnknownEffect(DocumentPatchSchema)({
        after: { ...document, title: "After" },
        before: document,
        kind: "documentReplace",
      });
      const encodedTitlePatch = yield* Schema.encodeUnknownEffect(DocumentPatchSchema)(titlePatch);
      const encodedExportSettingsPatch =
        yield* Schema.encodeUnknownEffect(DocumentPatchSchema)(exportSettingsPatch);
      const encodedReplacePatch =
        yield* Schema.encodeUnknownEffect(DocumentPatchSchema)(replacePatch);

      expect(titlePatch.kind).toBe("documentTitleSet");
      expect(exportSettingsPatch.kind).toBe("documentExportSettingsSet");
      expect(replacePatch.kind).toBe("documentReplace");
      expect(encodedTitlePatch).toEqual({
        after: "After",
        before: "Before",
        kind: "documentTitleSet",
      });
      expect(encodedExportSettingsPatch).toEqual({
        after: { ...defaultExportSettings, padding: 8 },
        before: { ...defaultExportSettings },
        kind: "documentExportSettingsSet",
      });
      expect(encodedReplacePatch.kind).toBe("documentReplace");
    }),
  );

  it.effect("decodes full core transactions", () =>
    Effect.gen(function* () {
      const transaction = yield* Schema.decodeUnknownEffect(CoreTransactionSchema)({
        commandId: "cmd-1",
        commandType: "createLine",
        label: "Line created",
        patches: [{ kind: "entityAdd", entity: line }],
        inversePatches: [{ kind: "entityRemove", entityId: "l1", before: line }],
        documentPatches: [],
        inverseDocumentPatches: [],
        beforeSketchIdSignature: "before",
        afterSketchIdSignature: "after",
        changedEntityIds: ["l1"],
        changedConstraintIds: [],
        changedDimensionIds: [],
        changedPointIds: [],
        changedRegionIds: [],
      });

      expect(transaction.commandType).toBe("createLine");
      expect(transaction.patches[0]?.kind).toBe("entityAdd");
    }),
  );
});
