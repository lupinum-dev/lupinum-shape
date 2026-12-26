import { sketchFixture } from "../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Schema } from "effect";
import {
  executeCoreCommandEffect as executeLiveCoreCommandEffect,
  executeCoreCommandWithHandlerEffect,
  type ExecuteCoreCommandOptions,
} from "../test/executeCommandEffect";
import type { CoreCommand } from "./commandHandler";
import { executeCommand, previewCoreCommand } from "./executeCommand";
import type { CoreCommandApplier } from "./applyCoreCommand";
import { PatchApplyError } from "../transactions/patchApplier";
import { TransactionBuildError } from "../transactions/transactionFactory";
import type { ShapeDocument } from "../model/shapeDocument";
import {
  createDocument,
  defaultExportSettings,
  shapeDocumentVersion,
} from "../model/shapeDocument";
import {
  unsafeBrandConstraintId,
  unsafeBrandDimensionalConstraintId,
  unsafeBrandEntityId,
} from "../model/ids";
import type { LineEntity } from "../model/entity";
import type { DrivingDimensionalSketchConstraint } from "../model/constraint";
import type { SketchConstraint } from "../model/constraint";
function emptyDocument(): ShapeDocument {
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({ entities: [], constraints: [], dimensions: [] }),
    title: "Test",
    version: shapeDocumentVersion,
  };
}

function documentWithLine(): ShapeDocument {
  return {
    ...emptyDocument(),
    sketch: sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: 10, y: 0 },
          id: unsafeBrandEntityId("e1"),
          kind: "line",
          start: { x: 0, y: 0 },
        },
      ],
    }),
  };
}

const applyFakeCommand: CoreCommandApplier = (document, command, sequencer) => {
  if (command.type === "createLine") {
    const entityId = sequencer.nextEntityId();
    const start = { id: sequencer.nextPointId(), x: 0, y: 0 };
    const end = { id: sequencer.nextPointId(), x: 1, y: 0 };
    const entity: LineEntity = {
      id: entityId,
      kind: "line",
      startPointId: start.id,
      endPointId: end.id,
      construction: false,
    };
    const nextEnd =
      command.payload.end.kind === "new" && command.payload.end.point.x === 2
        ? { ...end, x: 2 }
        : end;
    const nextDocument: ShapeDocument = {
      ...document,
      sketch: {
        ...document.sketch,
        entities: [...document.sketch.entities, entity],
        points: [...document.sketch.points, start, nextEnd],
      },
    };
    return {
      patches: [
        { kind: "pointAdd", point: start },
        { kind: "pointAdd", point: end },
        { kind: "entityAdd", entity },
      ],
      nextDocument,
      diagnostics: [],
      ok: true,
      message: "Create line",
    };
  }

  if (command.type === "moveSelection" && command.payload.targetPoint.y === 77) {
    const [start, end] = document.sketch.points;
    if (!start || !end) throw new Error("Expected line points");
    const first: DrivingDimensionalSketchConstraint = {
      id: unsafeBrandDimensionalConstraintId("distance-first"),
      mode: "driving",
      targets: [
        { kind: "point", pointId: start.id },
        { kind: "point", pointId: end.id },
      ],
      type: "distance",
      value: 10,
    };
    const second = {
      ...first,
      id: unsafeBrandDimensionalConstraintId("distance-second"),
      value: 12,
    };
    return {
      patches: [
        { constraint: first, kind: "constraintAdd" },
        { constraint: second, kind: "constraintAdd" },
      ],
      nextDocument: {
        ...document,
        sketch: {
          ...document.sketch,
          constraints: [...document.sketch.constraints, first, second],
        },
      },
      diagnostics: [],
      ok: true,
      message: "Add incompatible dimensions",
    };
  }

  if (command.type === "moveSelection" && command.payload.targetPoint.y === 78) {
    const line = document.sketch.entities[0];
    const end = document.sketch.points[1];
    if (!line || line.kind !== "line" || !end) throw new Error("Expected line fixture");
    const lockedLine = { ...line, locked: true };
    const movedEnd = { ...end, y: 1 };
    const constraint: SketchConstraint = {
      id: unsafeBrandConstraintId("certified-horizontal"),
      targets: [{ entityId: line.id, kind: "entity" }],
      type: "horizontal",
    };
    return {
      patches: [
        { after: lockedLine, before: line, entityId: line.id, kind: "entityReplace" },
        { after: movedEnd, before: end, kind: "pointReplace", pointId: end.id },
        { constraint, kind: "constraintAdd" },
      ],
      nextDocument: {
        ...document,
        sketch: {
          ...document.sketch,
          constraints: [constraint],
          entities: [lockedLine],
          points: document.sketch.points.map((point) => (point.id === end.id ? movedEnd : point)),
        },
      },
      diagnostics: [],
      ok: true,
      message: "Create certified conflict candidate",
    };
  }

  if (command.type === "moveSelection" && command.payload.targetPoint.y === 99) {
    return {
      patches: [],
      nextDocument: { ...document, title: "Changed without patches" },
      diagnostics: [],
      ok: true,
      message: "Move selection (unproven change)",
    };
  }

  if (command.type === "createStroke") {
    const entity = document.sketch.entities[0];
    if (!entity) {
      return {
        patches: [],
        diagnostics: [],
        ok: false,
        message: "Entity missing",
      };
    }
    const nextEntity = { ...entity, appearance: { strokeWidth: 0 } };
    return {
      patches: [
        {
          after: nextEntity,
          before: entity,
          entityId: entity.id,
          kind: "entityReplace",
        },
      ],
      nextDocument: {
        ...document,
        sketch: {
          ...document.sketch,
          entities: [nextEntity],
        },
      },
      diagnostics: [],
      ok: true,
      message: "Set appearance",
    };
  }

  if (command.type === "moveSelection" && command.payload.targetPoint.x === 0) {
    return {
      patches: [],
      nextDocument: document,
      diagnostics: [],
      ok: true,
      message: "Move selection (no change)",
    };
  }

  if (command.type === "moveSelection" && command.payload.targetPoint.x < 0) {
    return {
      patches: [],
      diagnostics: [],
      ok: false,
      message: "Move blocked",
    };
  }

  return {
    patches: [],
    diagnostics: [],
    ok: false,
    message: `Unhandled command ${command.type}`,
  };
};

function executeCoreCommandEffect(
  document: ShapeDocument,
  command: CoreCommand,
  options: ExecuteCoreCommandOptions,
) {
  return executeCoreCommandWithHandlerEffect(document, command, options, applyFakeCommand);
}

const InvalidCircleRadiusSchema = Schema.Struct({
  radius: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(-1000), Schema.isLessThanOrEqualTo(0)),
});

const validCreateLineCommand = {
  type: "createLine",
  payload: {
    construction: false,
    end: { kind: "new", point: { x: 1, y: 0 } },
    start: { kind: "new", point: { x: 0, y: 0 } },
  },
} satisfies CoreCommand;

const noOpMoveSelectionCommand = {
  type: "moveSelection",
  payload: {
    basePoint: { x: 0, y: 0 },
    selection: [],
    targetPoint: { x: 0, y: 0 },
  },
} satisfies CoreCommand;

const rejectedMoveSelectionCommand = {
  type: "moveSelection",
  payload: {
    basePoint: { x: 0, y: 0 },
    selection: [],
    targetPoint: { x: -1, y: 0 },
  },
} satisfies CoreCommand;

describe("executeCommand", () => {
  describe("transaction verification", () => {
    it.effect("createLine produces a committed CoreResult", () => {
      const before = emptyDocument();
      const command = validCreateLineCommand;

      return Effect.gen(function* () {
        const result = yield* executeCoreCommandEffect(before, command, {
          commandId: "cmd-1",
          idSerialInitial: 1,
        });

        expect(result.status).toBe("committed");
        expect(result.ok).toBe(true);
        if (result.status === "committed") {
          expect(result.transaction.changedEntityIds).toEqual([unsafeBrandEntityId("e1")]);
          expect(result.after.sketch.entities.length).toBe(1);
        }
        // Input document immutability
        expect(before.sketch.entities).toEqual([]);
      });
    });

    it.effect("a no-op move returns status='no-op' with after value-equal to before", () => {
      const before = emptyDocument();
      const command = noOpMoveSelectionCommand;

      return Effect.gen(function* () {
        const result = yield* executeCoreCommandEffect(before, command, {
          commandId: "cmd-2",
          idSerialInitial: 1,
        });

        expect(result.status).toBe("no-op");
        expect(result.ok).toBe(true);
        expect(result.after).toBe(before);
        expect(result.transaction).toBeNull();
      });
    });

    it.effect(
      "projects a certified lock/relation core through command diagnostics and evidence",
      () =>
        Effect.gen(function* () {
          const before = documentWithLine();
          const line = before.sketch.entities[0];
          if (!line || line.kind !== "line") throw new Error("Expected line fixture");
          const horizontalId = unsafeBrandConstraintId("certified-horizontal");
          const result = yield* executeCoreCommandEffect(
            before,
            {
              type: "moveSelection",
              payload: {
                basePoint: { x: 0, y: 0 },
                selection: [],
                targetPoint: { x: 0, y: 78 },
              },
            },
            { commandId: "certified-conflict", idSerialInitial: 1 },
          );

          expect(result.status).toBe("rejected");
          expect(result.after).toBe(before);
          expect(result.diagnostics).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                code: "constraint-conflict",
                constraintId: horizontalId,
              }),
              expect.objectContaining({ code: "constraint-conflict", entityId: line.id }),
            ]),
          );
          expect(result.solverRecords?.[0]?.conflictConstraintIds).toEqual([horizontalId]);
          expect(result.solverRecords?.[0]?.conflictAnalysis).toMatchObject({
            minimal: true,
            sources: [
              { constraintId: horizontalId, kind: "constraint" },
              { entityId: line.id, kind: "entityLock" },
            ],
            status: "certified",
          });
        }),
    );

    it.effect("a rejected move returns status='rejected' with after equal to before", () => {
      const before = emptyDocument();
      const command = rejectedMoveSelectionCommand;

      return Effect.gen(function* () {
        const result = yield* executeCoreCommandEffect(before, command, {
          commandId: "cmd-3",
          idSerialInitial: 1,
        });

        expect(result.status).toBe("rejected");
        expect(result.ok).toBe(false);
        expect(result.after).toBe(before);
        expect(result.transaction).toBeNull();
        expect(result.diagnostics).toEqual([
          {
            code: "command.rejected",
            commandType: "moveSelection",
            message: "Move blocked",
            severity: "warning",
          },
        ]);
      });
    });

    it.effect("uses actionable copy and exact evidence for incompatible driving dimensions", () =>
      Effect.gen(function* () {
        const result = yield* executeCoreCommandEffect(
          documentWithLine(),
          {
            type: "moveSelection",
            payload: {
              basePoint: { x: 0, y: 0 },
              selection: [],
              targetPoint: { x: 0, y: 77 },
            },
          },
          { commandId: "dimension-conflict", idSerialInitial: 1 },
        );

        expect(result.status).toBe("rejected");
        if (result.status !== "rejected") return;
        expect(result.message).toBe(
          "Two driving dimensions require different values for the same measurement. Remove one dimension or convert it to reference.",
        );
        expect(result.message).not.toContain("incompatible-driving-measurements");
        expect(result.solverRecords?.[0]?.conflictConstraintIds).toEqual([
          unsafeBrandDimensionalConstraintId("distance-first"),
          unsafeBrandDimensionalConstraintId("distance-second"),
        ]);
      }),
    );

    it.effect("deterministic ids: identical idSerialInitial produces identical ids", () => {
      const before = emptyDocument();
      const command = validCreateLineCommand;

      return Effect.gen(function* () {
        const first = yield* executeCoreCommandEffect(before, command, {
          commandId: "cmd-a",
          idSerialInitial: 5,
        });
        const second = yield* executeCoreCommandEffect(before, command, {
          commandId: "cmd-b",
          idSerialInitial: 5,
        });

        if (first.status === "committed" && second.status === "committed") {
          expect(first.transaction.changedEntityIds).toEqual(second.transaction.changedEntityIds);
          expect(first.transaction.changedEntityIds).toEqual([unsafeBrandEntityId("e5")]);
        }
      });
    });

    it.effect("fails when committed handler state does not match transaction evidence", () => {
      const before = emptyDocument();
      const command = {
        type: "createLine",
        payload: {
          construction: false,
          end: { kind: "new", point: { x: 2, y: 0 } },
          start: { kind: "new", point: { x: 0, y: 0 } },
        },
      } satisfies CoreCommand;

      return Effect.gen(function* () {
        const exit = yield* Effect.exit(
          executeCoreCommandEffect(before, command, {
            commandId: "cmd-mismatch",
            idSerialInitial: 1,
          }),
        );

        expect(exit._tag).toBe("Failure");
        if (exit._tag === "Failure") {
          expect(Cause.hasDies(exit.cause)).toBe(true);
          const defect = Cause.squash(exit.cause);
          expect(defect).toBeInstanceOf(TransactionBuildError);
          if (defect instanceof TransactionBuildError) {
            expect(defect.reason).toBe("afterSketch does not match transaction patch evidence");
          }
        }
      });
    });

    it.effect("fails when a handler changes the document without patches", () => {
      const before = emptyDocument();
      const command = {
        type: "moveSelection",
        payload: {
          basePoint: { x: 0, y: 0 },
          selection: [],
          targetPoint: { x: 0, y: 99 },
        },
      } satisfies CoreCommand;

      return Effect.gen(function* () {
        const exit = yield* Effect.exit(
          executeCoreCommandEffect(before, command, {
            commandId: "cmd-unpatched",
            idSerialInitial: 1,
          }),
        );

        expect(exit._tag).toBe("Failure");
        if (exit._tag === "Failure") {
          expect(Cause.hasDies(exit.cause)).toBe(true);
          const defect = Cause.squash(exit.cause);
          expect(defect).toBeInstanceOf(PatchApplyError);
          if (defect instanceof PatchApplyError) {
            expect(defect.reason).toBe(
              "command handler changed document without transaction patches",
            );
          }
        }
      });
    });

    it("refuses values the command cannot take, in a preview as in a commit", () => {
      const before = documentWithLine();
      const command = {
        type: "createStroke",
        payload: { seedEntityId: unsafeBrandEntityId("e1"), width: 0 },
      } satisfies CoreCommand;
      const said = "createStroke.width: Expected a value greater than 0, got 0";
      expect(executeCommand(before, command)).toMatchObject({ message: said, status: "rejected" });
      expect(previewCoreCommand(before, command)).toMatchObject({
        message: said,
        status: "rejected",
      });
    });

    it("numbers new ids after those of the document, and repeating a value is no change", () => {
      let document = createDocument();
      const commit = (command: CoreCommand) => {
        const result = executeCommand(document, command);
        if (result.status !== "committed") throw new Error(`${result.status}: ${result.message}`);
        document = result.after;
      };
      commit(validCreateLineCommand);
      commit(validCreateLineCommand);
      const [line] = document.sketch.entities;
      if (line?.kind !== "line") throw new Error("Expected a line");
      commit({
        payload: { expression: "3", seedEntityId: line.id, width: 3 },
        type: "createStroke",
      });
      commit({ payload: { expression: "3", pointIds: [line.startPointId] }, type: "setCorners" });
      const strokeId = document.sketch.strokes![0]!.id;
      for (const same of [
        { payload: { cap: document.sketch.strokes![0]!.cap, strokeId }, type: "setStroke" },
        { payload: { expression: "3", pointIds: [line.startPointId] }, type: "setCorners" },
      ] satisfies CoreCommand[])
        expect(executeCommand(document, same).status).toBe("no-op");
    });

    it("sets a length that the width allows only in another direction", () => {
      const run = (document: ShapeDocument, command: CoreCommand) => {
        const result = executeCommand(document, command);
        if (result.status !== "committed") throw new Error(`${result.status}: ${result.message}`);
        return result.after;
      };
      let document = run(createDocument(), {
        payload: {
          construction: false,
          end: { kind: "new", point: { x: 60, y: 80 } },
          start: { kind: "new", point: { x: 0, y: 0 } },
        },
        type: "createLine",
      });
      const lineId = document.sketch.entities[0]!.id;
      for (const mode of ["horizontal", "aligned"] as const)
        document = run(document, {
          payload: { dimensions: [{ lineId, mode }], role: "driving" },
          type: "addLineDimensions",
        });
      document = run(document, {
        payload: { dimensionId: document.sketch.dimensions[1]!.id, value: 120 },
        type: "editDimension",
      });
      const [a, b] = document.sketch.points;
      expect(Math.abs(b!.x - a!.x)).toBeCloseTo(60, 6);
      expect(Math.hypot(b!.x - a!.x, b!.y - a!.y)).toBeCloseTo(120, 6);
    });
  });

  describe("defect classification", () => {
    it.effect("keeps unexpected handler failures in the defect channel", () =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          executeCoreCommandWithHandlerEffect(
            emptyDocument(),
            validCreateLineCommand,
            { commandId: "cmd-defect", idSerialInitial: 1 },
            () => {
              throw new Error("handler defect");
            },
          ),
        );

        expect(exit._tag).toBe("Failure");
        if (exit._tag === "Failure") {
          expect(Cause.hasDies(exit.cause)).toBe(true);
          expect(Cause.hasFails(exit.cause)).toBe(false);
        }
      }),
    );
  });

  describe("live command engine", () => {
    it.effect("replaceDocument rejects dangling imported document references", () =>
      Effect.gen(function* () {
        const before = emptyDocument();
        const danglingDocument: ShapeDocument = {
          ...emptyDocument(),
          sketch: sketchFixture({
            entities: [],
            constraints: [
              {
                id: unsafeBrandConstraintId("c1"),
                targets: [{ kind: "entity", entityId: unsafeBrandEntityId("missing") }],
                type: "fixed",
              },
            ],
            dimensions: [],
          }),
          title: "Dangling import",
        };

        const exit = yield* Effect.exit(
          executeLiveCoreCommandEffect(
            before,
            {
              type: "replaceDocument",
              payload: { document: danglingDocument, label: "Imported project" },
            },
            { commandId: "cmd-dangling-import", idSerialInitial: 1 },
          ),
        );

        expect(exit._tag).toBe("Success");
        if (exit._tag === "Success") {
          expect(exit.value.status).toBe("rejected");
          expect(exit.value.after).toBe(before);
          expect(exit.value.diagnostics).toEqual([
            expect.objectContaining({
              code: "command.rejected",
              message: "Project sketch constraints are invalid: fixed constraint target is missing",
            }),
          ]);
          expect(before.sketch).toEqual(
            sketchFixture({ constraints: [], dimensions: [], entities: [] }),
          );
        }
      }),
    );

    it.effect.prop(
      "rejected live commands leave the input document value-equal to output",
      [InvalidCircleRadiusSchema],
      ([input]) => {
        const before = emptyDocument();

        return Effect.gen(function* () {
          const result = yield* executeLiveCoreCommandEffect(
            before,
            {
              type: "createCircle",
              payload: {
                center: { kind: "new", point: { x: 0, y: 0 } },
                construction: false,
                radius: input.radius,
              },
            },
            { commandId: "cmd-invalid-circle", idSerialInitial: 1 },
          );

          expect(result.status).toBe("rejected");
          expect(result.before).toBe(before);
          expect(result.after).toBe(before);
          expect(before.sketch.entities).toEqual([]);
          expect(result.diagnostics).toEqual([
            {
              code: "command.rejected",
              commandType: "createCircle",
              message: "Circle radius too small",
              severity: "warning",
            },
          ]);
        });
      },
      { arbitrary: { runs: 25 } },
    );
  });
});
