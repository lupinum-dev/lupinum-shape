import { sketchFixture } from "../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import {
  AddAngleDimensionCommandSchema,
  AddDimensionsCommandSchema,
  AddGeometricConstraintsCommandSchema,
  AddLineDimensionsCommandSchema,
  AddLinearDimensionCommandSchema,
  AddRadialDimensionCommandSchema,
  ApplyCoincidentConstraintCommandSchema,
  ApplyConcentricConstraintCommandSchema,
  ApplyContinuityConstraintCommandSchema,
  ApplyEqualLineConstraintCommandSchema,
  ApplyEqualRadiusConstraintCommandSchema,
  ApplyFixedConstraintCommandSchema,
  ApplyLineAxisConstraintCommandSchema,
  ApplyLineAxisConstraintsCommandSchema,
  ApplyLineRelationConstraintCommandSchema,
  ConstraintSelectionRefSchema,
  CoreCommandSchema,
  CreateArcCommandSchema,
  CreateBezierCommandSchema,
  CreateCircleCommandSchema,
  CreateLineCommandSchema,
  CreateRectangleCommandSchema,
  DeleteSelectionCommandSchema,
  DimensionSelectionRefSchema,
  CopyEntitiesCommandSchema,
  EditDimensionCommandSchema,
  EntitySelectionRefSchema,
  HandleSelectionRefSchema,
  JoinEndpointsCommandSchema,
  MirrorEntitiesCommandSchema,
  MoveSelectionCommandSchema,
  ModifyLineCommandSchema,
  OffsetContourCommandSchema,
  PointSelectionRefSchema,
  RenameDocumentCommandSchema,
  RenameEntityCommandSchema,
  ReplaceDocumentCommandSchema,
  RotateEntitiesCommandSchema,
  ScaleEntitiesCommandSchema,
  SelectionRefSchema,
  SetEntityConstructionCommandSchema,
  SetPointLockedCommandSchema,
  SplitEdgeCommandSchema,
} from "./coreCommand";
import { createShapeDocument } from "../model/shapeDocument";

const selection = [{ kind: "entity" as const, entityId: "line-1" }];

describe("CoreCommand schema", () => {
  it.effect("decodes explicit reference intent for every ergonomic dimension command", () =>
    Effect.gen(function* () {
      const commands = [
        {
          type: "addAngleDimension",
          payload: { firstLineId: "l1", role: "reference", secondLineId: "l2" },
        },
        {
          type: "addLineDimensions",
          payload: { dimensions: [{ lineId: "l1", mode: "aligned" }], role: "reference" },
        },
        {
          type: "addLinearDimension",
          payload: {
            first: { kind: "point", pointId: "p1" },
            mode: "aligned",
            role: "reference",
            second: { kind: "point", pointId: "p2" },
          },
        },
        {
          type: "addRadialDimension",
          payload: { entityId: "c1", role: "reference" },
        },
      ];

      for (const command of commands) {
        const decoded = yield* Schema.decodeUnknownEffect(CoreCommandSchema)(command);
        if (
          decoded.type !== "addAngleDimension" &&
          decoded.type !== "addLineDimensions" &&
          decoded.type !== "addLinearDimension" &&
          decoded.type !== "addRadialDimension"
        ) {
          throw new Error("Expected ergonomic dimension command");
        }
        expect(decoded.payload.role).toBe("reference");
      }
    }),
  );

  it.effect("decodes the executor createLine command envelope", () =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(CoreCommandSchema)({
        type: "createLine",
        payload: {
          start: { kind: "new", point: { x: 0, y: 0 } },
          end: { kind: "new", point: { x: 10, y: 0 } },
          construction: false,
        },
      });

      expect(decoded.type).toBe("createLine");
      expect(decoded).toEqual({
        type: "createLine",
        payload: {
          construction: false,
          end: { kind: "new", point: { x: 10, y: 0 } },
          start: { kind: "new", point: { x: 0, y: 0 } },
        },
      });
      if (decoded.type === "createLine") {
        expect(decoded.payload.start).toEqual({ kind: "new", point: { x: 0, y: 0 } });
      }
    }),
  );

  it.effect("decodes selection refs as plain durable values", () =>
    Effect.gen(function* () {
      const cases = [
        {
          schema: EntitySelectionRefSchema,
          input: { kind: "entity", entityId: "line-1" },
        },
        {
          schema: PointSelectionRefSchema,
          input: { kind: "point", pointId: "point-1" },
        },
        {
          schema: HandleSelectionRefSchema,
          input: { kind: "handle", entityId: "line-1", handle: "midpoint" },
        },
        {
          schema: DimensionSelectionRefSchema,
          input: { kind: "dimension", dimensionId: "dimension-1" },
        },
        {
          schema: ConstraintSelectionRefSchema,
          input: { kind: "constraint", constraintId: "constraint-1" },
        },
      ] as const;

      for (const selectionCase of cases) {
        const decoded = yield* Schema.decodeUnknownEffect(SelectionRefSchema)(selectionCase.input);
        const encoded = yield* Schema.encodeUnknownEffect(SelectionRefSchema)(decoded);

        expect(Schema.decodeUnknownOption(selectionCase.schema)(selectionCase.input)._tag).toBe(
          "Some",
        );
        expect(decoded).toEqual(selectionCase.input);
        expect(encoded).toEqual(selectionCase.input);
      }
    }),
  );

  it.effect("decodes an inferred line constraint as explicit command intent", () =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(CoreCommandSchema)({
        type: "createLine",
        payload: {
          construction: false,
          end: { kind: "new", point: { x: 10, y: 0 } },
          inferredConstraintType: "horizontal",
          start: { kind: "new", point: { x: 0, y: 0 } },
        },
      });
      expect(decoded).toMatchObject({
        payload: { inferredConstraintType: "horizontal" },
        type: "createLine",
      });
    }),
  );

  it.effect("decodes createLine without the app-level payload type field", () =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(CreateLineCommandSchema)({
        type: "createLine",
        payload: {
          start: { kind: "new", point: { x: 0, y: 0 } },
          end: { kind: "new", point: { x: 10, y: 0 } },
          construction: false,
        },
      });

      expect(decoded.payload.end).toEqual({ kind: "new", point: { x: 10, y: 0 } });
    }),
  );

  it.effect("decodes splitEdge with an optional explicit weld point", () =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(SplitEdgeCommandSchema)({
        payload: { entityId: "line-1", parameter: 0.375, splitPointId: "point-3" },
        type: "splitEdge",
      });

      expect(decoded).toEqual({
        payload: { entityId: "line-1", parameter: 0.375, splitPointId: "point-3" },
        type: "splitEdge",
      });
    }),
  );

  it.effect("decodes Join only from explicit entity endpoint incidences", () =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(JoinEndpointsCommandSchema)({
        payload: {
          first: { entityId: "line-1", kind: "node", node: "end" },
          second: { entityId: "line-2", kind: "node", node: "start" },
        },
        type: "joinEndpoints",
      });
      expect(decoded.type).toBe("joinEndpoints");
      const wrongTargetKind = yield* Effect.exit(
        Schema.decodeUnknownEffect(CoreCommandSchema)({
          payload: {
            first: { kind: "point", pointId: "point-1" },
            second: { entityId: "line-2", kind: "node", node: "start" },
          },
          type: "joinEndpoints",
        }),
      );
      expect(wrongTargetKind._tag).toBe("Failure");
    }),
  );

  it.effect("rejects malformed splitEdge parameters at the command boundary", () =>
    Effect.gen(function* () {
      for (const parameter of [Number.NaN, Number.POSITIVE_INFINITY, "0.5", null]) {
        const exit = yield* Effect.exit(
          Schema.decodeUnknownEffect(CoreCommandSchema)({
            payload: { entityId: "line-1", parameter },
            type: "splitEdge",
          }),
        );
        expect(exit._tag).toBe("Failure");
      }
      const missing = yield* Effect.exit(
        Schema.decodeUnknownEffect(CoreCommandSchema)({
          payload: { entityId: "line-1" },
          type: "splitEdge",
        }),
      );
      expect(missing._tag).toBe("Failure");
    }),
  );

  it.effect("decodes both canonical Line modification operations", () =>
    Effect.gen(function* () {
      for (const operation of ["trim", "extend"] as const) {
        const decoded = yield* Schema.decodeUnknownEffect(ModifyLineCommandSchema)({
          payload: {
            operation,
            pickParameter: operation === "trim" ? 0.25 : 0.75,
            targetEntityId: "line-1",
          },
          type: "modifyLine",
        });
        expect(decoded.type).toBe("modifyLine");
        expect(decoded.payload.operation).toBe(operation);
      }
    }),
  );

  it.effect("decodes semantic Offset side intent and rejects nonfinite distance", () =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(OffsetContourCommandSchema)({
        payload: { distance: 0.25, seedEntityId: "edge", side: "inward" },
        type: "offsetContour",
      });
      expect(decoded.payload).toEqual({ distance: 0.25, seedEntityId: "edge", side: "inward" });
      const invalid = yield* Effect.exit(
        Schema.decodeUnknownEffect(CoreCommandSchema)({
          payload: { distance: Number.POSITIVE_INFINITY, seedEntityId: "edge", side: "left" },
          type: "offsetContour",
        }),
      );
      expect(invalid._tag).toBe("Failure");
    }),
  );

  it.effect("rejects malformed Line modification input at the command boundary", () =>
    Effect.gen(function* () {
      const invalid = [
        { operation: "cut", pickParameter: 0.25, targetEntityId: "line-1" },
        { operation: "trim", pickParameter: Number.NaN, targetEntityId: "line-1" },
        { operation: "extend", pickParameter: Number.POSITIVE_INFINITY, targetEntityId: "line-1" },
        { operation: "trim", pickParameter: "0.25", targetEntityId: "line-1" },
        { operation: "trim", targetEntityId: "line-1" },
      ];
      for (const payload of invalid) {
        const exit = yield* Effect.exit(
          Schema.decodeUnknownEffect(CoreCommandSchema)({ payload, type: "modifyLine" }),
        );
        expect(exit._tag).toBe("Failure");
      }
    }),
  );

  it.effect("rejects a command with an unhandled runtime type", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        Schema.decodeUnknownEffect(CoreCommandSchema)({
          type: "createSomething",
          payload: {
            start: { kind: "new", point: { x: 0, y: 0 } },
            end: { kind: "new", point: { x: 1, y: 1 } },
            construction: false,
          },
        }),
      );

      expect(exit._tag).toBe("Failure");
    }),
  );

  it.effect("rejects createLine when a coordinate is missing", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        Schema.decodeUnknownEffect(CoreCommandSchema)({
          type: "createLine",
          payload: {
            start: { kind: "new", point: { x: 0 } },
            end: { kind: "new", point: { x: 1, y: 1 } },
            construction: false,
          },
        }),
      );

      expect(exit._tag).toBe("Failure");
    }),
  );

  it.effect("rejects malformed command envelopes at the schema boundary", () =>
    Effect.gen(function* () {
      const invalidCommands: ReadonlyArray<{ readonly input: unknown; readonly name: string }> = [
        {
          name: "payload is not an object",
          input: { type: "createLine", payload: null },
        },
        {
          name: "empty entity id",
          input: {
            type: "moveSelection",
            payload: {
              basePoint: { x: 0, y: 0 },
              selection: [{ kind: "entity", entityId: "" }],
              targetPoint: { x: 0, y: 0 },
            },
          },
        },
        {
          name: "invalid selection handle ref",
          input: {
            type: "moveSelection",
            payload: {
              basePoint: { x: 0, y: 0 },
              selection: [{ kind: "handle", entityId: "line-1", handle: "bogus" }],
              targetPoint: { x: 0, y: 0 },
            },
          },
        },
        {
          name: "non-finite sketch coordinate",
          input: {
            type: "createLine",
            payload: {
              construction: false,
              end: { kind: "new", point: { x: 1, y: 1 } },
              start: { kind: "new", point: { x: Number.NaN, y: 0 } },
            },
          },
        },
        {
          name: "invalid Region hex fill",
          input: {
            type: "createRegion",
            payload: {
              fill: "#12xz89",
              fillRule: "nonzero",
              holeSeedEntityIds: [],
              outerSeedEntityId: "line-1",
            },
          },
        },
        {
          name: "angle dimension missing role",
          input: {
            type: "addAngleDimension",
            payload: { firstLineId: "line-1", secondLineId: "line-2" },
          },
        },
        {
          name: "line dimension batch missing role",
          input: {
            type: "addLineDimensions",
            payload: { dimensions: [{ lineId: "line-1", mode: "aligned" }] },
          },
        },
        {
          name: "linear dimension missing role",
          input: {
            type: "addLinearDimension",
            payload: {
              first: { kind: "point", pointId: "point-1" },
              mode: "aligned",
              second: { kind: "point", pointId: "point-2" },
            },
          },
        },
        {
          name: "radial dimension missing role",
          input: { type: "addRadialDimension", payload: { entityId: "circle-1" } },
        },
        {
          name: "missing required field",
          input: {
            type: "addLinearDimension",
            payload: {
              first: { kind: "point", pointId: "point-1" },
              mode: "horizontal",
            },
          },
        },
        {
          name: "generic batch cannot invent mirror target ordering",
          input: {
            type: "addGeometricConstraints",
            payload: {
              additions: [
                {
                  targets: [
                    { entityId: "left", kind: "entity" },
                    { entityId: "right", kind: "entity" },
                    { entityId: "axis", kind: "entity" },
                  ],
                  type: "mirror",
                },
              ],
            },
          },
        },
        {
          name: "malformed replacement document",
          input: {
            type: "replaceDocument",
            payload: {
              document: {
                version: 1,
                title: "Broken import",
                sketch: {
                  entities: [],
                  points: [],
                  constraints: [],
                  dimensions: "not dimensions",
                },
              },
            },
          },
        },
      ];

      for (const commandCase of invalidCommands) {
        const exit = yield* Effect.exit(
          Schema.decodeUnknownEffect(CoreCommandSchema)(commandCase.input),
        );

        expect(exit._tag, commandCase.name).toBe("Failure");
      }
    }),
  );

  it.effect("decodes moveSelection with typed selection refs", () =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(MoveSelectionCommandSchema)({
        type: "moveSelection",
        payload: {
          basePoint: { x: 0, y: 0 },
          selection,
          targetPoint: { x: 1, y: 1 },
        },
      });

      expect(decoded.payload.selection).toEqual(selection);
    }),
  );

  it.effect("decodes document replacement with ShapeDocumentSchema", () =>
    Effect.gen(function* () {
      const document = JSON.parse(
        JSON.stringify(
          createShapeDocument(sketchFixture({ constraints: [], dimensions: [], entities: [] })),
        ),
      );
      const decoded = yield* Schema.decodeUnknownEffect(CoreCommandSchema)({
        type: "replaceDocument",
        payload: {
          document,
          label: "Imported",
          message: "Loaded project",
          selection,
        },
      });

      expect(decoded.type).toBe("replaceDocument");
    }),
  );

  it.effect("decodes representative commands from every Effect-native family", () =>
    Effect.gen(function* () {
      const commandCases = [
        {
          schema: CreateArcCommandSchema,
          input: {
            type: "createArc",
            payload: {
              center: { kind: "new", point: { x: 0, y: 0 } },
              construction: false,
              end: { kind: "new", point: { x: 0, y: 5 } },
              start: { kind: "new", point: { x: 5, y: 0 } },
              sweepDirection: "positive",
            },
          },
        },
        {
          schema: CreateBezierCommandSchema,
          input: {
            type: "createBezier",
            payload: {
              construction: false,
              control1: { kind: "new", point: { x: 1, y: 0 } },
              control2: { kind: "new", point: { x: 2, y: 1 } },
              end: { kind: "new", point: { x: 3, y: 0 } },
              start: { kind: "new", point: { x: 0, y: 0 } },
            },
          },
        },
        {
          schema: CreateCircleCommandSchema,
          input: {
            type: "createCircle",
            payload: {
              center: { kind: "new", point: { x: 0, y: 0 } },
              construction: false,
              radius: 5,
            },
          },
        },
        {
          schema: CreateRectangleCommandSchema,
          input: {
            type: "createRectangle",
            payload: {
              construction: false,
              first: { kind: "new", point: { x: 0, y: 0 } },
              second: { kind: "new", point: { x: 5, y: 3 } },
            },
          },
        },
        {
          schema: AddAngleDimensionCommandSchema,
          input: {
            type: "addAngleDimension",
            payload: { firstLineId: "l1", role: "driving", secondLineId: "l2" },
          },
        },
        {
          schema: AddDimensionsCommandSchema,
          input: {
            type: "addDimensions",
            payload: {
              additions: [
                {
                  constraint: {
                    id: "c1",
                    mode: "driving",
                    type: "distance",
                    targets: [
                      { kind: "point", pointId: "p1" },
                      { kind: "point", pointId: "p2" },
                    ],
                    value: 5,
                  },
                  dimensionId: "d1",
                },
              ],
            },
          },
        },
        {
          schema: AddLineDimensionsCommandSchema,
          input: {
            type: "addLineDimensions",
            payload: { dimensions: [{ lineId: "l1", mode: "aligned" }], role: "driving" },
          },
        },
        {
          schema: AddGeometricConstraintsCommandSchema,
          input: {
            type: "addGeometricConstraints",
            payload: {
              additions: [
                {
                  type: "fixed",
                  targets: [{ kind: "entity", entityId: "l1" }],
                },
              ],
            },
          },
        },
        {
          schema: ApplyFixedConstraintCommandSchema,
          input: { type: "applyFixedConstraint", payload: { entityIds: ["l1"] } },
        },
        {
          schema: AddLinearDimensionCommandSchema,
          input: {
            type: "addLinearDimension",
            payload: {
              first: { kind: "point", pointId: "p1" },
              mode: "horizontal",
              role: "driving",
              second: { kind: "point", pointId: "p2" },
            },
          },
        },
        {
          schema: AddRadialDimensionCommandSchema,
          input: {
            type: "addRadialDimension",
            payload: { entityId: "c1", role: "driving" },
          },
        },
        {
          schema: ApplyCoincidentConstraintCommandSchema,
          input: {
            type: "applyCoincidentConstraint",
            payload: {
              first: { kind: "point", pointId: "p1" },
              second: { kind: "point", pointId: "p2" },
            },
          },
        },
        {
          schema: ApplyConcentricConstraintCommandSchema,
          input: { type: "applyConcentricConstraint", payload: { entityIds: ["c1", "c2"] } },
        },
        {
          schema: ApplyContinuityConstraintCommandSchema,
          input: {
            type: "applyContinuityConstraint",
            payload: {
              continuity: "smooth",
              first: { kind: "node", entityId: "b1", node: "end" },
              second: { kind: "node", entityId: "b2", node: "start" },
            },
          },
        },
        {
          schema: ApplyEqualLineConstraintCommandSchema,
          input: {
            type: "applyEqualLineConstraint",
            payload: { firstLineId: "l1", secondLineId: "l2" },
          },
        },
        {
          schema: ApplyEqualRadiusConstraintCommandSchema,
          input: {
            type: "applyEqualRadiusConstraint",
            payload: { firstEntityId: "c1", secondEntityId: "c2" },
          },
        },
        {
          schema: ApplyLineAxisConstraintCommandSchema,
          input: {
            type: "applyLineAxisConstraint",
            payload: { axis: "horizontal", entityIds: ["l1"] },
          },
        },
        {
          schema: ApplyLineAxisConstraintsCommandSchema,
          input: {
            type: "applyLineAxisConstraints",
            payload: { constraints: [{ axis: "vertical", entityId: "l1" }] },
          },
        },
        {
          schema: ApplyLineRelationConstraintCommandSchema,
          input: {
            type: "applyLineRelationConstraint",
            payload: { firstLineId: "l1", relation: "parallel", secondLineId: "l2" },
          },
        },
        {
          schema: DeleteSelectionCommandSchema,
          input: { type: "deleteSelection", payload: { selection } },
        },
        {
          schema: CopyEntitiesCommandSchema,
          input: {
            type: "copyEntities",
            payload: {
              basePoint: { x: 0, y: 0 },
              entityIds: ["l1"],
              targetPoint: { x: 2, y: 2 },
            },
          },
        },
        {
          schema: EditDimensionCommandSchema,
          input: {
            type: "editDimension",
            payload: { dimensionId: "d1", value: 2 },
          },
        },
        {
          schema: MirrorEntitiesCommandSchema,
          input: {
            type: "mirrorEntities",
            payload: { axisEntityId: "l1", sourceEntityIds: ["l2"] },
          },
        },
        {
          schema: MoveSelectionCommandSchema,
          input: {
            type: "moveSelection",
            payload: {
              basePoint: { x: 0, y: 0 },
              selection,
              targetPoint: { x: 1, y: 1 },
            },
          },
        },
        {
          schema: RotateEntitiesCommandSchema,
          input: {
            type: "rotateEntities",
            payload: {
              angleRadians: Math.PI / 2,
              basePoint: { x: 0, y: 0 },
              entityIds: ["l1"],
            },
          },
        },
        {
          schema: ScaleEntitiesCommandSchema,
          input: {
            type: "scaleEntities",
            payload: { basePoint: { x: 0, y: 0 }, entityIds: ["l1"], factor: 2 },
          },
        },
        {
          schema: RenameEntityCommandSchema,
          input: { type: "renameEntity", payload: { entityId: "l1", label: "Primary" } },
        },
        {
          schema: SetEntityConstructionCommandSchema,
          input: {
            type: "setEntityConstruction",
            payload: { construction: true, entityIds: ["l1"] },
          },
        },
        {
          schema: SetPointLockedCommandSchema,
          input: {
            type: "setPointLocked",
            payload: {
              locked: true,
              pointIds: ["point-1"],
            },
          },
        },
        {
          schema: RenameDocumentCommandSchema,
          input: { type: "renameDocument", payload: { title: "Next" } },
        },
        {
          schema: ReplaceDocumentCommandSchema,
          input: {
            type: "replaceDocument",
            payload: {
              document: JSON.parse(
                JSON.stringify(
                  createShapeDocument(
                    sketchFixture({ constraints: [], dimensions: [], entities: [] }),
                  ),
                ),
              ),
            },
          },
        },
      ];

      for (const commandCase of commandCases) {
        const decoded = yield* Schema.decodeUnknownEffect(CoreCommandSchema)(commandCase.input);
        const encoded = yield* Schema.encodeUnknownEffect(CoreCommandSchema)(decoded);

        expect(decoded.type).toBe(commandCase.input.type);
        expect(Schema.decodeUnknownOption(commandCase.schema)(commandCase.input)._tag).toBe("Some");
        expect(encoded).toEqual(commandCase.input);
      }
    }),
  );
});
