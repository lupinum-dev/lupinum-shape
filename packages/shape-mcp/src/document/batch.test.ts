import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { applyCommands, type CoreCommand } from "@lupinum/shape/commands";
import { createDocument } from "@lupinum/shape/model";
import { createDrawingSession } from "./session";
import { agentTools } from "./tools";
import { EntityIdSchema } from "@lupinum/shape/schema";

const lines: readonly CoreCommand[] = [
  {
    type: "createLine",
    payload: {
      construction: false,
      start: { kind: "new", point: { x: 0, y: 0 } },
      end: { kind: "new", point: { x: 20, y: 0 } },
    },
  },
  {
    type: "createLine",
    payload: {
      construction: false,
      start: { kind: "new", point: { x: 10, y: 10 } },
      end: { kind: "new", point: { x: 10, y: 0 } },
    },
  },
];

describe("agent atomic engine steps", () => {
  it.effect("preview commit joins a new line exactly as the shared Studio engine does", () =>
    Effect.gen(function* () {
      const initial = applyCommands(createDocument(), [lines[0]!]);
      if (initial.status !== "committed") return assert.fail("Expected first line");
      const expected = applyCommands(initial.after, [lines[1]!], {
        author: "agent",
        commandIdPrefix: "parity",
      });
      if (expected.status !== "committed") return assert.fail("Expected joined line");
      const session = createDrawingSession(initial.after);
      const state = session.inspect();
      const preview = yield* session.preview({
        command: lines[1],
        commandId: "parity",
        expectedRevision: state.revision,
        expectedGeneration: state.sessionGeneration,
      });
      if (preview.status !== "committed-preview") return assert.fail("Expected preview");
      assert.deepStrictEqual(preview.transactions, expected.step.transactions);
      assert.deepStrictEqual(preview.events, [{ kind: "joined" }]);
      const commit = yield* session.commit({
        previewToken: preview.previewToken,
        expectedRevision: state.revision,
        expectedGeneration: state.sessionGeneration,
      });
      assert.deepStrictEqual(commit.transactions, expected.step.transactions);
      assert.deepStrictEqual(session.currentDocument(), expected.after);
      assert.strictEqual(session.currentDocument().sketch.entities.length, 3);
      yield* session.undo({
        expectedRevision: commit.revision,
        expectedGeneration: commit.sessionGeneration,
      });
      assert.deepStrictEqual(session.currentDocument(), initial.after);
    }),
  );

  it.effect(
    "batch matches the engine, returns compact created ids, and undoes and redoes the whole step",
    () =>
      Effect.gen(function* () {
        const before = createDocument();
        const expected = applyCommands(before, lines, {
          author: "agent",
          commandIdPrefix: "agent-command-000001",
        });
        if (expected.status !== "committed") return assert.fail("Expected engine step");
        const session = createDrawingSession(before);
        const state = session.inspect();
        const result = yield* session.applyBatch({
          commands: lines,
          label: "Joined lines",
          expectedRevision: state.revision,
          expectedGeneration: state.sessionGeneration,
        });
        if (result.status !== "committed") return assert.fail("Expected committed batch");
        assert.deepStrictEqual(session.currentDocument(), expected.after);
        assert.strictEqual(expected.after.sketch.entities.length, 3);
        assert.deepStrictEqual(result.created.entities, ["e4", "e7", "e8"]);
        assert.deepStrictEqual(result.events, [{ kind: "joined" }]);
        assert.isFalse("document" in result);
        assert.isFalse("transactions" in result);
        assert.isFalse("after" in result);
        assert.strictEqual(result.sessionGeneration, state.sessionGeneration + 1);
        const undone = yield* session.undo({
          expectedRevision: result.revision,
          expectedGeneration: result.sessionGeneration,
        });
        assert.deepStrictEqual(session.currentDocument(), before);
        yield* session.redo({
          expectedRevision: undone.revision,
          expectedGeneration: undone.sessionGeneration,
        });
        assert.deepStrictEqual(session.currentDocument(), expected.after);
      }),
  );

  it.effect(
    "an invalid final command refuses the whole batch without changing document, selection, history or generation",
    () =>
      Effect.gen(function* () {
        const session = createDrawingSession(createDocument());
        const before = session.currentDocument();
        const state = session.inspect();
        const invalid = {
          type: "moveSelection",
          payload: {
            selection: [
              { kind: "entity", entityId: Schema.decodeUnknownSync(EntityIdSchema)("missing") },
            ],
            basePoint: { x: 0, y: 0 },
            targetPoint: { x: 1, y: 1 },
          },
        };
        const result = yield* session.applyBatch({
          commands: [...lines, invalid],
          expectedRevision: state.revision,
          expectedGeneration: state.sessionGeneration,
        });
        assert.strictEqual(result.status, "rejected");
        if (result.status !== "rejected") return assert.fail("Expected refusal");
        assert.strictEqual(result.index, 2);
        assert.deepStrictEqual(session.currentDocument(), before);
        assert.deepStrictEqual(session.inspect(), state);
      }),
  );

  it.effect(
    "MCP exposes batch with commit permissions and rejects invalid command counts and document replacement",
    () =>
      Effect.gen(function* () {
        const session = createDrawingSession(createDocument());
        const state = session.inspect();
        const batchTool = agentTools.find((tool) => tool.name === "apply_batch");
        const commitTool = agentTools.find((tool) => tool.name === "commit_preview");
        assert.deepStrictEqual(batchTool?.annotations, {
          ...commitTool?.annotations,
          title: "apply_batch",
        });
        for (const commands of [
          [],
          Array.from({ length: 201 }, () => lines[0]),
          [{ type: "replaceDocument", payload: { document: createDocument() } }],
        ]) {
          const error = yield* Effect.flip(
            session.applyBatch({
              commands,
              expectedRevision: state.revision,
              expectedGeneration: state.sessionGeneration,
            }),
          );
          assert.strictEqual(error._tag, "AgentInputError");
          assert.deepStrictEqual(session.inspect(), state);
        }
      }),
  );
});
