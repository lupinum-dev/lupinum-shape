import { sketchFixture } from "../test/sketchFixture";
import {
  constraintId,
  dimensionId,
  dimensionalConstraintId,
  entityId,
  pointId,
} from "../test/idHelpers";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { DocumentDecodeError, DocumentEncodeError } from "../commands/coreErrors";
import { mutableShapeDocument } from "../test/mutableDocument";
import {
  createShapeDocument,
  createShapeDocumentEffect,
  nextSketchSerial,
  serializeShapeDocument,
  serializeShapeDocumentEffect,
} from "./shapeDocument";
import type { MutableSketchState } from "./mutableSketch";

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

describe("shape document serialization", () => {
  it("wraps the canonical sketch in a versioned editable document", () => {
    const state = documentState();
    const document = createShapeDocument(state, { includeSource: true, precision: 2 }, "Mark A");

    expect(document).toMatchObject({
      exportSettings: {
        includeConstruction: false,
        includeSource: true,
        padding: 0,
        precision: 2,
      },
      sketch: state,
      title: "Mark A",
      version: 6,
    });
  });

  it("serializes a stable JSON snapshot without retaining mutable references", () => {
    const state = documentState();
    const document = createShapeDocument(state);

    state.entities[0] = { ...state.entities[0], hidden: true };

    expect(document.sketch.entities[0]).not.toHaveProperty("hidden");
    expect(JSON.parse(serializeShapeDocument(createShapeDocument(documentState())))).toMatchObject({
      sketch: {
        constraints: [{ id: constraintId("c1") }, { id: constraintId("dc1") }],
        dimensions: [{ id: dimensionId("d1") }],
        entities: [
          { id: entityId("l1") },
          {
            id: entityId("b1"),
            appearance: { stroke: "none" },
            exportRole: "source",
          },
        ],
      },
      title: "Untitled sketch",
      version: 6,
    });
  });

  it.effect("rejects non-finite geometry through the typed construction boundary", () =>
    Effect.gen(function* () {
      const state = documentState();
      const point = state.points[0];
      if (!point) return yield* Effect.die("Expected a fixture point");
      state.points[0] = { ...point, x: Number.NaN };

      const error = yield* Effect.flip(createShapeDocumentEffect(state));

      expect(error).toBeInstanceOf(DocumentDecodeError);
      expect(error.message).toContain("Document input is invalid");
      expect(() => createShapeDocument(state)).toThrow(DocumentDecodeError);
    }),
  );

  it.effect("rejects invalid cross-references instead of manufacturing a document", () =>
    Effect.gen(function* () {
      const state = documentState();
      state.points.splice(0, 1);

      const error = yield* Effect.flip(createShapeDocumentEffect(state));

      expect(error).toBeInstanceOf(DocumentDecodeError);
      expect(error.message).toMatch(/missing point/i);
    }),
  );

  it.effect("rejects non-finite documents before JSON can coerce them to null", () =>
    Effect.gen(function* () {
      const document = mutableShapeDocument(createShapeDocument(documentState()));
      const point = document.sketch.points[0];
      if (!point) return yield* Effect.die("Expected a fixture point");
      document.sketch.points[0] = { ...point, x: Number.NaN };

      const error = yield* Effect.flip(serializeShapeDocumentEffect(document));

      expect(error).toBeInstanceOf(DocumentEncodeError);
      expect(error.message).toContain("cannot be encoded");
      expect(() => serializeShapeDocument(document)).toThrow(DocumentEncodeError);
    }),
  );

  it("derives the next sketch id serial from every loaded id", () => {
    expect(
      nextSketchSerial(
        sketchFixture({
          constraints: [
            {
              id: constraintId("c21"),
              type: "fixed",
              targets: [{ kind: "entity", entityId: entityId("e4") }],
            },
          ],
          dimensions: [{ id: dimensionId("d7"), constraintId: dimensionalConstraintId("c21") }],
          entities: [
            {
              id: entityId("e4"),
              kind: "line",
              start: { x: 0, y: 0 },
              end: { x: 1, y: 0 },
              construction: false,
            },
          ],
        }),
      ),
    ).toBe(22);
  });
});
