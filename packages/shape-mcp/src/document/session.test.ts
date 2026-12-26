import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { type CoreCommand } from "@lupinum/shape/commands";
import { createDocument } from "@lupinum/shape/model";
import { agentResourceLimits } from "./resourceLimits";
import { createDrawingSession, type DrawingSession } from "./session";

describe("drawing agent session", () => {
  it("rejects an oversized initial document before creating session state", () => {
    assert.throws(
      () =>
        createDrawingSession({
          ...createDocument(),
          title: "x".repeat(agentResourceLimits.maximumDocumentBytes),
        }),
      /encoded bytes/,
    );
  });

  it.effect("previews without mutation, commits by revision, and replays undo and redo", () =>
    Effect.gen(function* () {
      const session = createDrawingSession(createDocument({ title: "Agent test" }), {
        previewSecret: new Uint8Array(32).fill(7),
      });
      const initial = session.inspect();
      const preview = yield* session.preview({
        command: {
          type: "createLine",
          payload: {
            construction: false,
            end: { kind: "new", point: { x: 20, y: 0 } },
            start: { kind: "new", point: { x: 0, y: 0 } },
          },
        },
        expectedGeneration: initial.sessionGeneration,
        expectedRevision: initial.revision,
      });
      if (preview.status !== "committed-preview") {
        return assert.fail(`Expected committed preview, received ${preview.status}`);
      }

      assert.strictEqual(session.inspect().revision, initial.revision);
      assert.strictEqual(session.inspect().counts.entities, 0);
      assert.deepStrictEqual(preview.changes.entities.created, ["e1"]);

      const committed = yield* session.commit({
        expectedGeneration: preview.baseGeneration,
        expectedRevision: initial.revision,
        previewToken: preview.previewToken,
      });
      assert.strictEqual(committed.revision, preview.predictedRevision);
      assert.strictEqual(committed.evidenceDigest, preview.evidenceDigest);
      assert.strictEqual(session.inspect().counts.entities, 1);
      assert.isTrue(session.inspect().history.canUndo);

      const undone = yield* session.undo({
        expectedGeneration: committed.sessionGeneration,
        expectedRevision: committed.revision,
      });
      assert.strictEqual(undone.status, "committed");
      assert.strictEqual(session.inspect().counts.entities, 0);
      assert.isTrue(session.inspect().history.canRedo);

      const redone = yield* session.redo({
        expectedGeneration: undone.sessionGeneration,
        expectedRevision: session.inspect().revision,
      });
      assert.strictEqual(redone.status, "committed");
      assert.strictEqual(session.inspect().revision, committed.revision);
      assert.strictEqual(session.inspect().counts.entities, 1);
    }),
  );

  it.effect("rejects stale commits after another preview is committed", () =>
    Effect.gen(function* () {
      const session = createDrawingSession(createDocument(), {
        previewSecret: new Uint8Array(32).fill(8),
      });
      const initial = session.inspect();
      const first = yield* session.preview({
        command: { type: "renameDocument", payload: { title: "First" } },
        expectedGeneration: initial.sessionGeneration,
        expectedRevision: initial.revision,
      });
      const second = yield* session.preview({
        command: { type: "renameDocument", payload: { title: "Second" } },
        expectedGeneration: initial.sessionGeneration,
        expectedRevision: initial.revision,
      });
      if (first.status !== "committed-preview" || second.status !== "committed-preview") {
        return assert.fail("Expected both rename commands to preview");
      }

      yield* session.commit({
        expectedGeneration: second.baseGeneration,
        expectedRevision: initial.revision,
        previewToken: second.previewToken,
      });
      const error = yield* Effect.flip(
        session.commit({
          expectedGeneration: first.baseGeneration,
          expectedRevision: initial.revision,
          previewToken: first.previewToken,
        }),
      );
      assert.strictEqual(error._tag, "AgentStaleGenerationError");
      assert.strictEqual(session.currentDocument().title, "Second");
    }),
  );

  it.effect("returns exact moved-point and scalar-parameter feedback", () =>
    Effect.gen(function* () {
      const session = createDrawingSession(createDocument(), {
        previewSecret: new Uint8Array(32).fill(20),
      });
      yield* commitCommand(session, {
        type: "createCircle",
        payload: {
          center: { kind: "new", point: { x: 0, y: 0 } },
          construction: false,
          radius: 5,
        },
      });
      const circle = session.currentDocument().sketch.entities[0];
      if (!circle || circle.kind !== "circle") return assert.fail("Expected Circle");

      const moved = yield* commitCommand(session, {
        type: "moveSelection",
        payload: {
          basePoint: { x: 0, y: 0 },
          selection: [{ kind: "point", pointId: circle.centerPointId }],
          targetPoint: { x: 4, y: 3 },
        },
      });
      assert.deepStrictEqual(moved.movedPoints, [
        {
          after: { x: 4, y: 3 },
          before: { x: 0, y: 0 },
          delta: { x: 4, y: 3 },
          pointId: circle.centerPointId,
        },
      ]);

      const state = session.inspect();
      const scaled = yield* session.preview({
        command: {
          type: "scaleEntities",
          payload: {
            basePoint: { x: 4, y: 3 },
            entityIds: [circle.id],
            factor: 2,
          },
        },
        expectedGeneration: state.sessionGeneration,
        expectedRevision: state.revision,
      });
      if (scaled.status !== "committed-preview") {
        return assert.fail("Expected scale preview");
      }
      assert.deepStrictEqual(scaled.changedParameters, [
        {
          after: 10,
          before: 5,
          delta: 5,
          entityId: circle.id,
          parameter: "radius",
          parameterId: `entity:${circle.id}:radius`,
        },
      ]);
      assert.deepStrictEqual(scaled.recovery, []);
    }),
  );

  it.effect("rejects tampered and expired preview tokens", () =>
    Effect.gen(function* () {
      let now = 1_000;
      const session = createDrawingSession(createDocument(), {
        now: () => now,
        previewSecret: new Uint8Array(32).fill(9),
        previewTtlMs: 10,
      });
      const initial = session.inspect();
      const preview = yield* session.preview({
        command: { type: "renameDocument", payload: { title: "Token" } },
        expectedGeneration: initial.sessionGeneration,
        expectedRevision: initial.revision,
      });
      if (preview.status !== "committed-preview") {
        return assert.fail("Expected rename preview");
      }

      const replacement = preview.previewToken.endsWith("a") ? "b" : "a";
      const tampered = `${preview.previewToken.slice(0, -1)}${replacement}`;
      const tamperedError = yield* Effect.flip(
        session.commit({
          expectedGeneration: preview.baseGeneration,
          expectedRevision: initial.revision,
          previewToken: tampered,
        }),
      );
      assert.strictEqual(tamperedError._tag, "AgentPreviewTokenError");

      now = 1_011;
      const expiredError = yield* Effect.flip(
        session.commit({
          expectedGeneration: preview.baseGeneration,
          expectedRevision: initial.revision,
          previewToken: preview.previewToken,
        }),
      );
      assert.strictEqual(expiredError._tag, "AgentPreviewExpiredError");
    }),
  );

  it.effect("keeps document replacement outside the canonical mutation tool", () =>
    Effect.gen(function* () {
      const session = createDrawingSession(createDocument(), {
        previewSecret: new Uint8Array(32).fill(10),
      });
      const initial = session.inspect();
      const error = yield* Effect.flip(
        session.preview({
          command: {
            type: "replaceDocument",
            payload: {
              document: createDocument({ title: "Injected" }),
            },
          },
          expectedGeneration: initial.sessionGeneration,
          expectedRevision: initial.revision,
        }),
      );
      assert.strictEqual(error._tag, "AgentInputError");
      assert.strictEqual(session.inspect().revision, initial.revision);
    }),
  );

  it.effect("binds pagination cursors to the inspected revision", () =>
    Effect.gen(function* () {
      const session = createDrawingSession(createDocument(), {
        previewSecret: new Uint8Array(32).fill(11),
      });
      yield* commitCommand(session, {
        type: "createLine",
        payload: {
          construction: false,
          end: { kind: "new", point: { x: 10, y: 0 } },
          start: { kind: "new", point: { x: 0, y: 0 } },
        },
      });
      yield* commitCommand(session, {
        type: "createLine",
        payload: {
          construction: false,
          end: { kind: "new", point: { x: 10, y: 10 } },
          start: { kind: "new", point: { x: 0, y: 10 } },
        },
      });

      const firstPage = yield* session.inspectObjects({ limit: 1 });
      assert.isNotNull(firstPage.nextCursor);
      yield* commitCommand(session, { type: "renameDocument", payload: { title: "New revision" } });

      const error = yield* Effect.flip(
        session.inspectObjects({
          cursor: firstPage.nextCursor ?? undefined,
          limit: 1,
        }),
      );
      assert.strictEqual(error._tag, "AgentStaleRevisionError");
    }),
  );

  it.effect(
    "renders framed and visually distinct construction geometry in the inspection view",
    () =>
      Effect.gen(function* () {
        const session = createDrawingSession(createDocument(), {
          previewSecret: new Uint8Array(32).fill(12),
        });
        yield* commitCommand(session, {
          type: "createLine",
          payload: {
            construction: true,
            end: { kind: "new", point: { x: 10, y: 0 } },
            start: { kind: "new", point: { x: 0, y: 0 } },
          },
        });

        const render = yield* session.render({ width: 320 });
        assert.strictEqual(render.width, 320);
        assert.include(render.svg, "<line");
        assert.include(render.svg, 'data-layer="construction"');
        assert.include(render.svg, 'color="#64748b"');
        assert.match(render.svg, /stroke-dasharray="[0-9.]+ [0-9.]+"/);
        assert.deepStrictEqual(render.visibleEntityIds.map(String), ["e1"]);
        assert.isBelow(render.bounds.minX, 0);
        assert.isAbove(render.bounds.maxX, 10);
        assert.isAbove(render.pngBase64.length, 100);
      }),
  );

  it.effect("renders selection and preview changes as separate evidence layers", () =>
    Effect.gen(function* () {
      const session = createDrawingSession(createDocument(), {
        previewSecret: new Uint8Array(32).fill(13),
      });
      const initial = session.inspect();
      const preview = yield* session.preview({
        command: {
          type: "createLine",
          payload: {
            construction: false,
            end: { kind: "new", point: { x: 10, y: 0 } },
            start: { kind: "new", point: { x: 0, y: 0 } },
          },
        },
        expectedGeneration: initial.sessionGeneration,
        expectedRevision: initial.revision,
      });
      if (preview.status !== "committed-preview") {
        return assert.fail("Expected line preview");
      }

      const previewRender = yield* session.render({
        previewToken: preview.previewToken,
        width: 320,
      });
      assert.include(previewRender.svg, 'data-layer="preview-after"');
      assert.deepStrictEqual(previewRender.preview?.changedEntityIds.map(String), ["e1"]);

      const committed = yield* session.commit({
        expectedGeneration: preview.baseGeneration,
        expectedRevision: initial.revision,
        previewToken: preview.previewToken,
      });
      yield* session.setSelection({
        expectedGeneration: committed.sessionGeneration,
        expectedRevision: committed.revision,
        selection: [{ entityId: "e1", kind: "entity" }],
      });
      const selectedRender = yield* session.render({ width: 320 });
      assert.include(selectedRender.svg, 'data-layer="selection"');
      assert.deepStrictEqual(selectedRender.selectedEntityIds.map(String), ["e1"]);
    }),
  );

  it.effect("rejects ABA preview replay after commit and undo restore the same document hash", () =>
    Effect.gen(function* () {
      const session = createDrawingSession(createDocument({ title: "A" }), {
        previewSecret: new Uint8Array(32).fill(14),
      });
      const initial = session.inspect();
      const oldPreview = yield* session.preview({
        command: { type: "renameDocument", payload: { title: "Old preview" } },
        expectedGeneration: initial.sessionGeneration,
        expectedRevision: initial.revision,
      });
      if (oldPreview.status !== "committed-preview") {
        return assert.fail("Expected old rename preview");
      }

      const committed = yield* commitCommand(session, {
        type: "renameDocument",
        payload: { title: "B" },
      });
      const undone = yield* session.undo({
        expectedGeneration: committed.sessionGeneration,
        expectedRevision: committed.revision,
      });
      assert.strictEqual(session.inspect().revision, initial.revision);
      assert.isTrue(session.inspect().history.canRedo);

      const error = yield* Effect.flip(
        session.commit({
          expectedGeneration: oldPreview.baseGeneration,
          expectedRevision: oldPreview.baseRevision,
          previewToken: oldPreview.previewToken,
        }),
      );
      assert.strictEqual(error._tag, "AgentStaleGenerationError");
      assert.strictEqual(session.inspect().sessionGeneration, undone.sessionGeneration);
      assert.isTrue(session.inspect().history.canRedo);
    }),
  );

  it.effect("strictly rejects unexpected command and payload fields", () =>
    Effect.gen(function* () {
      const session = createDrawingSession(createDocument(), {
        previewSecret: new Uint8Array(32).fill(15),
      });
      const state = session.inspect();
      const error = yield* Effect.flip(
        session.preview({
          command: {
            payload: {
              construction: false,
              end: { kind: "new", point: { x: 10, y: 0 } },
              ignoredPayloadField: true,
              start: { kind: "new", point: { x: 0, y: 0 } },
            },
            type: "createLine",
            unexpectedCommandField: true,
          },
          expectedGeneration: state.sessionGeneration,
          expectedRevision: state.revision,
          unexpectedTopLevelField: true,
        }),
      );
      assert.strictEqual(error._tag, "AgentInputError");
      assert.strictEqual(session.inspect().revision, state.revision);
    }),
  );

  it.effect("rejects invalid handles and duplicate selection references", () =>
    Effect.gen(function* () {
      const session = createDrawingSession(createDocument(), {
        previewSecret: new Uint8Array(32).fill(16),
      });
      const committed = yield* commitCommand(session, {
        type: "createLine",
        payload: {
          construction: false,
          end: { kind: "new", point: { x: 10, y: 0 } },
          start: { kind: "new", point: { x: 0, y: 0 } },
        },
      });
      const invalidHandle = yield* Effect.flip(
        session.setSelection({
          expectedGeneration: committed.sessionGeneration,
          expectedRevision: committed.revision,
          selection: [{ entityId: "e1", handle: "radius", kind: "handle" }],
        }),
      );
      assert.strictEqual(invalidHandle._tag, "AgentInputError");

      const duplicate = yield* Effect.flip(
        session.setSelection({
          expectedGeneration: committed.sessionGeneration,
          expectedRevision: committed.revision,
          selection: [
            { entityId: "e1", kind: "entity" },
            { entityId: "e1", kind: "entity" },
          ],
        }),
      );
      assert.strictEqual(duplicate._tag, "AgentInputError");
      assert.deepStrictEqual(session.inspect().selection, []);
    }),
  );

  it.effect("preserves the explanatory message for no-op previews", () =>
    Effect.gen(function* () {
      const session = createDrawingSession(createDocument({ title: "Same" }), {
        previewSecret: new Uint8Array(32).fill(17),
      });
      const state = session.inspect();
      const preview = yield* session.preview({
        command: { type: "renameDocument", payload: { title: "Same" } },
        expectedGeneration: state.sessionGeneration,
        expectedRevision: state.revision,
      });
      assert.strictEqual(preview.status, "no-op");
      assert.isAbove(preview.message.length, 0);
      assert.strictEqual(preview.predictedGeneration, state.sessionGeneration);
    }),
  );

  it.effect("marks the exact saved snapshot while preserving later edits as dirty", () =>
    Effect.gen(function* () {
      const session = createDrawingSession(createDocument({ title: "Before save" }), {
        previewSecret: new Uint8Array(32).fill(18),
      });
      yield* commitCommand(session, {
        type: "renameDocument",
        payload: { title: "Snapshot being saved" },
      });
      const initial = session.inspect();
      const captured = yield* session.captureState({
        expectedGeneration: initial.sessionGeneration,
        expectedRevision: initial.revision,
      });
      const committed = yield* commitCommand(session, {
        type: "renameDocument",
        payload: { title: "Edited while saving" },
      });

      const overview = yield* session.markSavedRevision(captured.revision);
      assert.strictEqual(overview.revision, committed.revision);
      assert.isTrue(overview.document.dirty);
      assert.strictEqual(overview.sessionGeneration, committed.sessionGeneration + 1);
    }),
  );

  it.effect("rejects model magnitudes beyond the agent execution boundary", () =>
    Effect.gen(function* () {
      const session = createDrawingSession(createDocument(), {
        previewSecret: new Uint8Array(32).fill(19),
      });
      const state = session.inspect();
      const error = yield* Effect.flip(
        session.preview({
          command: {
            type: "createLine",
            payload: {
              construction: false,
              end: { kind: "new", point: { x: 1_000_000_001, y: 0 } },
              start: { kind: "new", point: { x: 0, y: 0 } },
            },
          },
          expectedGeneration: state.sessionGeneration,
          expectedRevision: state.revision,
        }),
      );
      assert.strictEqual(error._tag, "AgentLimitError");
      assert.strictEqual(session.inspect().revision, state.revision);
    }),
  );
});

const commitCommand = Effect.fn("AgentTest.commitCommand")(function* (
  session: DrawingSession,
  command: CoreCommand,
) {
  const state = session.inspect();
  const preview = yield* session.preview({
    command,
    expectedGeneration: state.sessionGeneration,
    expectedRevision: state.revision,
  });
  if (preview.status !== "committed-preview") {
    return yield* Effect.die(new Error(`Command ${command.type} did not preview`));
  }
  return yield* session.commit({
    expectedGeneration: preview.baseGeneration,
    expectedRevision: state.revision,
    previewToken: preview.previewToken,
  });
});
