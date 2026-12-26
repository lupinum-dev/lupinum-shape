import { sketchFixture } from "../../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { applyDeleteSelection } from "./deleteSelectionHandler";
import { executeCoreCommandEffect } from "../../test/executeCommandEffect";
import { applyPatchSet, invertPatchSet } from "../../transactions/patchApplier";
import type { ShapeDocument } from "../../model/shapeDocument";
import { defaultExportSettings, shapeDocumentVersion } from "../../model/shapeDocument";
import type { FixtureResolvedLineEntity } from "../../test/sketchFixture";
import type { SketchConstraint } from "../../model/constraint";
import {
  unsafeBrandConstraintId,
  unsafeBrandDimensionalConstraintId,
  unsafeBrandDimensionId,
  unsafeBrandEntityId,
  unsafeBrandPointId,
} from "../../model/ids";
function documentWithTwoLinesAndConstraint(): ShapeDocument {
  const a: FixtureResolvedLineEntity = {
    id: unsafeBrandEntityId("e1"),
    kind: "line",
    start: { x: 0, y: 0 },
    end: { x: 10, y: 0 },
    construction: false,
  };
  const b: FixtureResolvedLineEntity = {
    id: unsafeBrandEntityId("e2"),
    kind: "line",
    start: { x: 10, y: 0 },
    end: { x: 20, y: 0 },
    construction: false,
  };
  const constraint: SketchConstraint = {
    id: unsafeBrandConstraintId("c1"),
    type: "coincident",
    targets: [
      { kind: "point", pointId: unsafeBrandPointId("e1:0:end") },
      { kind: "point", pointId: unsafeBrandPointId("e2:1:start") },
    ],
  };
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({ entities: [a, b], constraints: [constraint], dimensions: [] }),
    title: "Delete test",
    version: shapeDocumentVersion,
  };
}

function documentWithLineDimension(): ShapeDocument {
  const line: FixtureResolvedLineEntity = {
    id: unsafeBrandEntityId("e1"),
    kind: "line",
    start: { x: 0, y: 0 },
    end: { x: 10, y: 0 },
    construction: false,
  };
  const constraint: SketchConstraint = {
    id: unsafeBrandConstraintId("dc1"),
    mode: "driving",
    type: "distance",
    targets: [
      { kind: "point", pointId: unsafeBrandPointId("e1:0:start") },
      { kind: "point", pointId: unsafeBrandPointId("e1:0:end") },
    ],
    value: 10,
  };

  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({
      entities: [line],
      constraints: [constraint],
      dimensions: [
        {
          id: unsafeBrandDimensionId("d1"),
          constraintId: unsafeBrandDimensionalConstraintId("dc1"),
        },
      ],
    }),
    title: "Delete dimension test",
    version: shapeDocumentVersion,
  };
}

function documentWithPersistentMirror(): ShapeDocument {
  const first: FixtureResolvedLineEntity = {
    construction: false,
    end: { x: -1, y: 2 },
    id: unsafeBrandEntityId("mirror-first"),
    kind: "line",
    start: { x: -2, y: 0 },
  };
  const second: FixtureResolvedLineEntity = {
    construction: false,
    end: { x: 1, y: 2 },
    id: unsafeBrandEntityId("mirror-second"),
    kind: "line",
    start: { x: 2, y: 0 },
  };
  const axis: FixtureResolvedLineEntity = {
    construction: true,
    end: { x: 0, y: 3 },
    id: unsafeBrandEntityId("mirror-axis"),
    kind: "line",
    start: { x: 0, y: -1 },
  };
  const mirror: SketchConstraint = {
    axis: { entityId: axis.id, kind: "entity" },
    counterparts: [
      { entityId: first.id, kind: "entity" },
      { entityId: second.id, kind: "entity" },
    ],
    id: unsafeBrandConstraintId("mirror-relation"),
    type: "mirror",
  };
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({
      constraints: [mirror],
      dimensions: [],
      entities: [first, second, axis],
    }),
    title: "Persistent mirror delete",
    version: shapeDocumentVersion,
  };
}

describe("applyDeleteSelection (pure handler)", () => {
  it("rejects an empty selection", () => {
    const outcome = applyDeleteSelection(documentWithTwoLinesAndConstraint(), { selection: [] });
    expect(outcome.ok).toBe(false);
  });

  it("rejects when only points are selected", () => {
    const document = documentWithTwoLinesAndConstraint();
    const line = document.sketch.entities.find((entity) => entity.id === "e1");
    if (!line || line.kind !== "line") throw new Error("Expected line fixture");
    const outcome = applyDeleteSelection(document, {
      selection: [{ kind: "point", pointId: line.endPointId }],
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain("Points and handles");
  });

  it("deleting an entity cascades to constraints referencing it", () => {
    const outcome = applyDeleteSelection(documentWithTwoLinesAndConstraint(), {
      selection: [{ kind: "entity", entityId: unsafeBrandEntityId("e1") }],
    });
    expect(outcome.ok).toBe(true);
    // Two orphaned points, one entity, and one cascading constraint are removed.
    expect(outcome.patches).toHaveLength(4);
    expect(outcome.patches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entityId: unsafeBrandEntityId("e1"), kind: "entityRemove" }),
        expect.objectContaining({
          constraintId: unsafeBrandConstraintId("c1"),
          kind: "constraintRemove",
        }),
      ]),
    );
  });

  it("deleting an entity cascades to dimensions whose constraint references it", () => {
    const outcome = applyDeleteSelection(documentWithLineDimension(), {
      selection: [{ kind: "entity", entityId: unsafeBrandEntityId("e1") }],
    });

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.nextDocument.sketch.entities).toHaveLength(0);
      expect(outcome.nextDocument.sketch.constraints).toHaveLength(0);
      expect(outcome.nextDocument.sketch.dimensions).toHaveLength(0);
      expect(outcome.patches).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            dimensionId: unsafeBrandDimensionId("d1"),
            kind: "dimensionRemove",
          }),
          expect.objectContaining({
            constraintId: unsafeBrandConstraintId("dc1"),
            kind: "constraintRemove",
          }),
          expect.objectContaining({ entityId: unsafeBrandEntityId("e1"), kind: "entityRemove" }),
        ]),
      );
    }
  });

  it("deleting a dimensional constraint cascades to its annotation", () => {
    const outcome = applyDeleteSelection(documentWithLineDimension(), {
      selection: [{ kind: "constraint", constraintId: unsafeBrandConstraintId("dc1") }],
    });

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.nextDocument.sketch.entities).toHaveLength(1);
      expect(outcome.nextDocument.sketch.constraints).toHaveLength(0);
      expect(outcome.nextDocument.sketch.dimensions).toHaveLength(0);
      expect(outcome.patches).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            dimensionId: unsafeBrandDimensionId("d1"),
            kind: "dimensionRemove",
          }),
          expect.objectContaining({
            constraintId: unsafeBrandConstraintId("dc1"),
            kind: "constraintRemove",
          }),
        ]),
      );
    }
  });

  it("requires explicit mirror-relation resolution before deleting its construction axis", () => {
    const document = documentWithPersistentMirror();
    const rejected = applyDeleteSelection(document, {
      selection: [{ entityId: unsafeBrandEntityId("mirror-axis"), kind: "entity" }],
    });
    expect(rejected).toMatchObject({
      message:
        "Mirror axis mirror-axis drives Mirror mirror-relation; delete every Mirror relation first",
      ok: false,
      patches: [],
    });

    const resolved = applyDeleteSelection(document, {
      selection: [
        { constraintId: unsafeBrandConstraintId("mirror-relation"), kind: "constraint" },
        { entityId: unsafeBrandEntityId("mirror-axis"), kind: "entity" },
      ],
    });
    expect(resolved.ok).toBe(true);
    expect(resolved.patches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ constraintId: "mirror-relation", kind: "constraintRemove" }),
        expect.objectContaining({ entityId: "mirror-axis", kind: "entityRemove" }),
      ]),
    );

    const solidAxis = {
      ...document,
      sketch: {
        ...document.sketch,
        entities: document.sketch.entities.map((entity) =>
          entity.id === "mirror-axis" ? { ...entity, construction: false } : entity,
        ),
      },
    };
    expect(
      applyDeleteSelection(solidAxis, {
        selection: [{ entityId: unsafeBrandEntityId("mirror-axis"), kind: "entity" }],
      }).ok,
    ).toBe(false);

    const mirror = document.sketch.constraints[0];
    if (!mirror || mirror.type !== "mirror") throw new Error("Expected Mirror relation");
    const multiple = {
      ...document,
      sketch: {
        ...document.sketch,
        constraints: [mirror, { ...mirror, id: unsafeBrandConstraintId("second-mirror-relation") }],
      },
    };
    expect(
      applyDeleteSelection(multiple, {
        selection: [
          { constraintId: mirror.id, kind: "constraint" },
          { entityId: unsafeBrandEntityId("mirror-axis"), kind: "entity" },
        ],
      }),
    ).toMatchObject({
      message:
        "Mirror axis mirror-axis drives Mirror second-mirror-relation; delete every Mirror relation first",
      ok: false,
    });
  });

  it("requires explicit dimension resolution before deleting a measured construction axis", () => {
    const base = documentWithLineDimension();
    const document = {
      ...base,
      sketch: {
        ...base.sketch,
        entities: base.sketch.entities.map((entity) => ({ ...entity, construction: true })),
      },
    };
    expect(
      applyDeleteSelection(document, {
        selection: [{ entityId: unsafeBrandEntityId("e1"), kind: "entity" }],
      }),
    ).toMatchObject({
      message: "Sketch axis e1 is measured by Dimension d1; delete the Dimension first",
      ok: false,
      patches: [],
    });
  });

  it("deleting a dimension annotation also removes its driving constraint", () => {
    const outcome = applyDeleteSelection(documentWithLineDimension(), {
      selection: [{ kind: "dimension", dimensionId: unsafeBrandDimensionId("d1") }],
    });

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.nextDocument.sketch.entities).toHaveLength(1);
      expect(outcome.nextDocument.sketch.constraints).toHaveLength(0);
      expect(outcome.nextDocument.sketch.dimensions).toHaveLength(0);
      expect(outcome.patches).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            dimensionId: unsafeBrandDimensionId("d1"),
            kind: "dimensionRemove",
          }),
          expect.objectContaining({
            constraintId: unsafeBrandConstraintId("dc1"),
            kind: "constraintRemove",
          }),
        ]),
      );
    }
  });

  it("delete patches round-trip cleanly", () => {
    const before = documentWithTwoLinesAndConstraint();
    const outcome = applyDeleteSelection(before, {
      selection: [{ kind: "entity", entityId: unsafeBrandEntityId("e1") }],
    });
    if (!outcome.ok) throw new Error("Expected success");

    const afterSketch = applyPatchSet(before.sketch, outcome.patches);
    expect(afterSketch.entities).toHaveLength(1);
    expect(afterSketch.constraints).toHaveLength(0);

    const inverse = invertPatchSet(before.sketch, outcome.patches);
    const backSketch = applyPatchSet(afterSketch, inverse);
    expect(backSketch).toEqual(before.sketch);
  });
});

describe("deleteSelection through executeCoreCommandEffect", () => {
  describe("direct command execution", () => {
    it.effect("commits a real entity delete with cascade", () =>
      Effect.gen(function* () {
        const result = yield* executeCoreCommandEffect(
          documentWithTwoLinesAndConstraint(),
          {
            type: "deleteSelection",
            payload: {
              selection: [{ kind: "entity", entityId: unsafeBrandEntityId("e1") }],
            },
          },
          { commandId: "del-1", idSerialInitial: 1 },
        );
        expect(result.status).toBe("committed");
        if (result.status === "committed") {
          expect(result.transaction.patches).toHaveLength(4);
          expect(result.transaction.inversePatches).toHaveLength(4);
          expect(result.after.sketch.entities).toHaveLength(1);
          expect(result.after.sketch.constraints).toHaveLength(0);
        }
      }),
    );
  });
});
