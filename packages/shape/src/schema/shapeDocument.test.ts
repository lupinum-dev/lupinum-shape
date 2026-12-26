import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { shapeDocumentVersion } from "../model/shapeDocument";
import { strictDecodeOptions } from "./decodeOptions";
import {
  ArcEntitySchema,
  BezierEntitySchema,
  CircleEntitySchema,
  DimensionalSketchConstraintSchema,
  EllipseEntitySchema,
  EntityConstraintTargetSchema,
  GeometricSketchConstraintSchema,
  LineEntitySchema,
  PointConstraintTargetSchema,
  ShapeDocumentSchema,
  SketchConstraintSchema,
  SketchEntitySchema,
} from "./shapeDocument";

const entityCases = [
  {
    expectedClass: LineEntitySchema,
    input: {
      construction: false,
      endPointId: "point-2",
      id: "line-1",
      kind: "line",
      startPointId: "point-1",
    },
  },
  {
    expectedClass: CircleEntitySchema,
    input: {
      centerPointId: "point-1",
      construction: false,
      id: "circle-1",
      kind: "circle",
      radius: 5,
    },
  },
  {
    expectedClass: EllipseEntitySchema,
    input: {
      centerPointId: "point-1",
      construction: false,
      id: "ellipse-1",
      kind: "ellipse",
      radiusX: 8,
      radiusY: 4,
    },
  },
  {
    expectedClass: ArcEntitySchema,
    input: {
      centerPointId: "point-1",
      construction: false,
      endPointId: "point-3",
      id: "arc-1",
      kind: "arc",
      startPointId: "point-2",
      sweepDirection: "positive",
    },
  },
  {
    expectedClass: BezierEntitySchema,
    input: {
      construction: false,
      control1PointId: "point-2",
      control2PointId: "point-3",
      endPointId: "point-4",
      id: "bezier-1",
      kind: "bezier",
      startPointId: "point-1",
    },
  },
] as const;

const constraintCases = [
  {
    expectedClass: GeometricSketchConstraintSchema,
    expectedTargetClass: EntityConstraintTargetSchema,
    input: {
      id: "constraint-1",
      targets: [{ entityId: "line-1", kind: "entity" }],
      type: "fixed",
    },
  },
  {
    expectedClass: DimensionalSketchConstraintSchema,
    expectedTargetClass: PointConstraintTargetSchema,
    input: {
      id: "constraint-2",
      targets: [
        { kind: "point", pointId: "point-1" },
        { kind: "point", pointId: "point-2" },
      ],
      mode: "driving",
      type: "distance",
      value: 12,
    },
  },
  {
    expectedClass: DimensionalSketchConstraintSchema,
    expectedTargetClass: EntityConstraintTargetSchema,
    input: {
      id: "constraint-reference",
      mode: "reference",
      targets: [{ entityId: "circle-1", kind: "entity" }],
      type: "diameter",
    },
  },
] as const;

describe("ShapeDocument durable schemas", () => {
  it.effect("decode named durable project models as schema classes and encode stable JSON", () =>
    Effect.gen(function* () {
      const rawDocument = {
        exportSettings: {
          includeConstruction: false,
          includeSource: true,
          padding: 12,
          precision: 3,
        },
        sketch: {
          points: [
            { id: "p1", x: 0, y: 0 },
            { id: "p2", x: 10, y: 0 },
          ],
          constraints: [
            {
              id: "c1",
              targets: [{ kind: "entity", entityId: "e1" }],
              type: "fixed",
            },
          ],
          dimensions: [{ constraintId: "c2", id: "d1" }],
          entities: [
            {
              construction: false,
              endPointId: "p2",
              id: "e1",
              kind: "line",
              startPointId: "p1",
            },
          ],
          regions: [],
        },
        title: "Plain schema document",
        version: shapeDocumentVersion,
      };

      const decoded = yield* Schema.decodeUnknownEffect(ShapeDocumentSchema)(rawDocument);
      const encoded = yield* Schema.encodeUnknownEffect(ShapeDocumentSchema)(decoded);

      expect(decoded).toEqual(rawDocument);
      expect(encoded).toEqual(rawDocument);
    }),
  );

  it.effect("decodes entity and constraint variants as plain durable values", () =>
    Effect.gen(function* () {
      for (const entityCase of entityCases) {
        const entity = yield* Schema.decodeUnknownEffect(SketchEntitySchema)(entityCase.input);
        const encoded = yield* Schema.encodeUnknownEffect(SketchEntitySchema)(entity);

        expect(Schema.decodeUnknownOption(entityCase.expectedClass)(entityCase.input)._tag).toBe(
          "Some",
        );
        expect(entity).toEqual(entityCase.input);
        expect(encoded).toEqual(entityCase.input);
      }

      for (const constraintCase of constraintCases) {
        const constraint = yield* Schema.decodeUnknownEffect(SketchConstraintSchema)(
          constraintCase.input,
        );
        const encoded = yield* Schema.encodeUnknownEffect(SketchConstraintSchema)(constraint);

        expect(
          Schema.decodeUnknownOption(constraintCase.expectedClass)(constraintCase.input)._tag,
        ).toBe("Some");
        expect(
          Schema.decodeUnknownOption(constraintCase.expectedTargetClass)(
            constraintCase.input.targets[0],
          )._tag,
        ).toBe("Some");
        expect(constraint).toEqual(constraintCase.input);
        expect(encoded).toEqual(constraintCase.input);
      }
    }),
  );

  it("rejects stale or incomplete dimensional-mode payloads", () => {
    const base = {
      id: "constraint-1",
      targets: [{ entityId: "circle-1", kind: "entity" }],
      type: "diameter",
    };

    expect(
      Schema.decodeUnknownOption(DimensionalSketchConstraintSchema)(
        { ...base, mode: "driving" },
        strictDecodeOptions,
      )._tag,
    ).toBe("None");
    expect(
      Schema.decodeUnknownOption(DimensionalSketchConstraintSchema)(
        { ...base, mode: "reference", value: 8 },
        strictDecodeOptions,
      )._tag,
    ).toBe("None");
  });

  it("rejects constraint target kinds and cardinalities outside the canonical grammar", () => {
    const malformedConstraints = [
      { id: "c1", targets: [], type: "horizontal" },
      {
        id: "c2",
        targets: [
          { entityId: "e1", kind: "entity" },
          { entityId: "e2", kind: "entity" },
        ],
        type: "vertical",
      },
      {
        id: "c3",
        targets: [
          { entityId: "e1", kind: "node", node: "start" },
          { entityId: "e2", kind: "node", node: "end" },
        ],
        type: "coincident",
      },
      {
        id: "c4",
        mode: "driving",
        targets: [{ entityId: "e1", kind: "entity" }],
        type: "distance",
        value: 10,
      },
      {
        id: "c5",
        mode: "driving",
        targets: [{ entityId: "e1", kind: "node", node: "radius" }],
        type: "radius",
        value: 10,
      },
    ];

    for (const constraint of malformedConstraints) {
      expect(
        Schema.decodeUnknownOption(SketchConstraintSchema)(constraint, strictDecodeOptions)._tag,
      ).toBe("None");
    }
  });

  it("stores mirror counterparts separately from the explicit axis", () => {
    const mirrorConstraint = {
      axis: { entityId: "axis", kind: "entity" },
      counterparts: [
        { entityId: "left", kind: "entity" },
        { entityId: "right", kind: "entity" },
      ],
      id: "mirror-1",
      type: "mirror",
    };
    const legacyOrderedTargets = {
      id: "mirror-legacy",
      targets: [
        { entityId: "left", kind: "entity" },
        { entityId: "right", kind: "entity" },
        { entityId: "axis", kind: "entity" },
      ],
      type: "mirror",
    };

    expect(
      Schema.decodeUnknownOption(SketchConstraintSchema)(mirrorConstraint, strictDecodeOptions)
        ._tag,
    ).toBe("Some");
    expect(
      Schema.decodeUnknownOption(SketchConstraintSchema)(legacyOrderedTargets, strictDecodeOptions)
        ._tag,
    ).toBe("None");
  });
});
