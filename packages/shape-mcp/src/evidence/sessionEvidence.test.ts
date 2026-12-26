import { Buffer } from "node:buffer";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { executeCommand } from "@lupinum/shape/commands";
import { createDocument } from "@lupinum/shape/model";
import { CoreTransactionSchema, strictDecodeOptions } from "@lupinum/shape/schema";
import {
  AgentSessionEvidenceArtifact,
  createAgentSessionEvidenceRecorder,
} from "./sessionEvidence";

const revisionA = `sha256:${"a".repeat(64)}`;
const revisionB = `sha256:${"b".repeat(64)}`;
const revisionC = `sha256:${"c".repeat(64)}`;
const revisionD = `sha256:${"d".repeat(64)}`;

describe("agent session evidence", () => {
  it.effect("redacts credentials, tokens, paths, URLs, images, and duplicate documents", () =>
    Effect.gen(function* () {
      const recorder = createAgentSessionEvidenceRecorder({
        clientMetadata: {
          credential: "pairing-secret",
          name: "Codex at https://agent.example",
          workspacePath: "/Users/example/private/project",
        },
        initialRevision: revisionA,
        mode: "studio",
        now: () => 1_000,
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionA,
        envelope: successEnvelope("preview_command", {
          message:
            "Preview from /Users/example/private/project at https://agent.example token=secret",
          predictedRevision: revisionB,
          status: "committed-preview",
        }),
        input: {
          command: {
            payload: {
              document: { title: "must not be copied" },
              note: "See file:///workspace/private/sketch.shape and lupinum-preview-v1.hidden.signature",
            },
            type: "renameDocument",
          },
          credential: "secret",
          imageData: `data:image/png;base64,${"a".repeat(2_000)}`,
          path: "/Users/example/private/sketch.shape",
          previewToken: "lupinum-preview-v1.secret.signature",
          url: "https://agent.example/session",
        },
        toolName: "preview_command",
      });

      const json = yield* recorder.exportJson();
      assert.notInclude(json, "pairing-secret");
      assert.notInclude(json, "lupinum-preview-v1");
      assert.notInclude(json, "/Users/");
      assert.notInclude(json, "https://");
      assert.notInclude(json, "file://");
      assert.notInclude(json, "must not be copied");
      assert.notInclude(json, "data:image");
      assert.include(json, "[redacted-path]");
      assert.include(json, "[redacted-url]");
      const artifact = yield* decodeArtifact(json);
      assert.isAbove(artifact.redactionCount, 0);
      assert.strictEqual(artifact.artifactKind, "agent-session-evidence");
    }),
  );

  it.effect("truncates ordinary events by count and encoded byte size", () =>
    Effect.gen(function* () {
      const recorder = createAgentSessionEvidenceRecorder({
        initialRevision: revisionA,
        maximumEncodedBytes: 4_096,
        maximumEventCount: 2,
        mode: "drawing",
        now: () => 2_000,
      });
      for (let index = 0; index < 8; index += 1) {
        yield* recorder.recordToolCall({
          currentRevision: revisionA,
          envelope: successEnvelope("inspect_workspace", { index }),
          input: { note: `${index}-${"x".repeat(900)}` },
          toolName: "inspect_workspace",
        });
      }

      const json = yield* recorder.exportJson();
      const artifact = yield* decodeArtifact(json);
      assert.isAtMost(artifact.events.length, 2);
      assert.isAbove(artifact.droppedEventCount, 0);
      assert.isTrue(artifact.truncated);
      assert.isAtMost(Buffer.byteLength(json, "utf8"), 4_096);
      assert.deepStrictEqual(
        artifact.events.map((event) => event.sequence),
        artifact.events.map((event) => event.sequence).sort((first, second) => first - second),
      );
    }),
  );

  it.effect("preserves committed canonical transactions while evicting summaries", () =>
    Effect.gen(function* () {
      const transaction = committedLineTransaction();
      const recorder = createAgentSessionEvidenceRecorder({
        initialRevision: revisionA,
        maximumEventCount: 2,
        mode: "drawing",
        now: () => 3_000,
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionA,
        envelope: successEnvelope("inspect_workspace", {}),
        input: {},
        toolName: "inspect_workspace",
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionB,
        envelope: successEnvelope("commit_preview", {
          revision: revisionB,
          status: "committed",
          transactions: [transaction],
        }),
        input: {
          expectedRevision: revisionA,
          previewToken: "lupinum-preview-v1.omitted.omitted",
        },
        toolName: "commit_preview",
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionB,
        envelope: successEnvelope("inspect_workspace", {}),
        input: { expectedRevision: revisionA },
        toolName: "inspect_workspace",
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionB,
        envelope: successEnvelope("query_geometry", {}),
        input: { expectedRevision: revisionB },
        toolName: "query_geometry",
      });

      const artifact = yield* recorder.snapshot();
      const committed = artifact.events.find(
        (event) => event.outcome.kind === "committed-transaction",
      );
      if (!committed || committed.outcome.kind !== "committed-transaction") {
        return assert.fail("Expected preserved committed transaction evidence");
      }
      const decodedTransaction = yield* Schema.decodeUnknownEffect(CoreTransactionSchema)(
        committed.outcome.transactions[0],
        strictDecodeOptions,
      );
      assert.deepStrictEqual(decodedTransaction, transaction);
      assert.strictEqual(committed.outcome.action, "commit");
      assert.isAbove(artifact.droppedEventCount, 0);
      assert.strictEqual(artifact.droppedCanonicalEventCount, 0);
      assert.strictEqual(artifact.externalRevisionGapCount, 0);
      assert.isTrue(artifact.replayComplete);
    }),
  );

  it.effect("marks replay incomplete instead of silently retaining a stale final revision", () =>
    Effect.gen(function* () {
      const transaction = committedLineTransaction();
      const recorder = createAgentSessionEvidenceRecorder({
        initialRevision: revisionA,
        maximumEventCount: 1,
        mode: "drawing",
        now: () => 3_500,
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionB,
        envelope: successEnvelope("commit_preview", {
          revision: revisionB,
          status: "committed",
          transactions: [transaction],
        }),
        input: {},
        toolName: "commit_preview",
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionC,
        envelope: successEnvelope("commit_preview", {
          revision: revisionC,
          status: "committed",
          transactions: [transaction],
        }),
        input: {},
        toolName: "commit_preview",
      });

      const artifact = yield* recorder.snapshot();
      assert.strictEqual(artifact.finalRevision, revisionC);
      assert.isFalse(artifact.replayComplete);
      assert.strictEqual(artifact.droppedCanonicalEventCount, 1);
      assert.strictEqual(artifact.droppedEventCount, 1);
      assert.isTrue(artifact.truncated);
      assert.strictEqual(artifact.events.length, 1);

      yield* recorder.recordToolCall({
        currentRevision: revisionD,
        envelope: successEnvelope("open_project", {
          overview: { revision: revisionD },
        }),
        input: { path: "/private/new-baseline.lshape.json" },
        toolName: "open_project",
      });
      const reset = yield* recorder.snapshot();
      assert.isTrue(reset.replayComplete);
      assert.strictEqual(reset.finalRevision, revisionD);
      assert.deepStrictEqual(reset.replayBaseline, {
        revision: revisionD,
        sequence: 3,
        source: "external-project",
      });
      assert.deepStrictEqual(
        reset.events.map((event) => event.outcome.kind),
        ["baseline-reset"],
      );
    }),
  );

  it.effect("marks an attached human revision discontinuity as an explicit replay gap", () =>
    Effect.gen(function* () {
      const recorder = createAgentSessionEvidenceRecorder({
        initialRevision: revisionA,
        mode: "studio",
        now: () => 3_750,
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionB,
        envelope: successEnvelope("inspect_workspace", { revision: revisionB }),
        input: {},
        toolName: "inspect_workspace",
      });

      const artifact = yield* recorder.snapshot();
      assert.strictEqual(artifact.finalRevision, revisionB);
      assert.strictEqual(artifact.externalRevisionGapCount, 1);
      assert.isFalse(artifact.replayComplete);
      const json = yield* recorder.exportJson();
      assert.doesNotThrow(() => JSON.parse(json));

      yield* recorder.recordToolCall({
        currentRevision: revisionC,
        envelope: successEnvelope("open_project", {
          overview: { revision: revisionC },
        }),
        input: { path: "/private/human-baseline.lshape.json" },
        toolName: "open_project",
      });
      const reset = yield* recorder.snapshot();
      assert.strictEqual(reset.externalRevisionGapCount, 1);
      assert.isTrue(reset.replayComplete);
      assert.strictEqual(reset.replayBaseline.revision, revisionC);
    }),
  );

  it.effect("represents approval, denial, stale state, and planner rejection distinctly", () =>
    Effect.gen(function* () {
      const recorder = createAgentSessionEvidenceRecorder({
        initialRevision: revisionA,
        mode: "studio",
        now: () => 4_000,
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionA,
        envelope: successEnvelope("authorize", {}),
        input: { proposalId: "proposal-approved" },
        toolName: "authorize",
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionA,
        envelope: errorEnvelope("commit_preview", {
          _tag: "AgentPermissionError",
          message: "Approval required",
          operation: "commit_preview",
          proposalId: "proposal-required",
        }),
        input: {},
        toolName: "commit_preview",
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionA,
        envelope: errorEnvelope("save_project", {
          _tag: "AgentPermissionError",
          message: "Permission denied",
          operation: "save_project",
        }),
        input: {},
        toolName: "save_project",
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionA,
        envelope: errorEnvelope("commit_preview", {
          _tag: "AgentStaleGenerationError",
          actualGeneration: 2,
          expectedGeneration: 1,
          message: "stale",
        }),
        input: {},
        toolName: "commit_preview",
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionA,
        envelope: successEnvelope("preview_command", {
          message: "Constraint set is inconsistent",
          predictedRevision: revisionA,
          status: "rejected",
        }),
        input: {},
        toolName: "preview_command",
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionA,
        envelope: errorEnvelope("query_geometry", {
          _tag: "AgentInputError",
          message: "Malformed geometry query",
        }),
        input: {},
        toolName: "query_geometry",
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionA,
        envelope: successEnvelope("export_svg", {
          path: "/workspace/private/export.svg",
          svg: '<svg><path d="M0 0L1 1"/></svg>',
        }),
        input: { path: "/workspace/private/export.svg" },
        toolName: "export_svg",
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionA,
        envelope: errorEnvelope("open_project", {
          _tag: "AgentFileError",
          message: "File could not be opened",
          operation: "read",
          path: "/workspace/private/project.shape",
        }),
        input: { path: "/workspace/private/project.shape" },
        toolName: "open_project",
      });

      const artifact = yield* recorder.snapshot();
      assert.deepStrictEqual(
        artifact.events.map((event) => event.outcome.kind),
        ["approval", "approval", "approval", "stale", "preview", "rejected", "export", "file"],
      );
      const decisions = artifact.events
        .filter((event) => event.outcome.kind === "approval")
        .map((event) =>
          event.outcome.kind === "approval" ? event.outcome.decision : "unreachable",
        );
      assert.deepStrictEqual(decisions, ["approved", "required", "denied"]);
      const stale = artifact.events[3]?.outcome;
      assert.strictEqual(stale?.kind, "stale");
      if (stale?.kind === "stale") {
        assert.strictEqual(stale.scope, "generation");
        assert.strictEqual(stale.actualGeneration, 2);
      }
      const rejection = artifact.events[4]?.outcome;
      assert.strictEqual(rejection?.kind, "preview");
      if (rejection?.kind === "preview") {
        assert.strictEqual(rejection.status, "rejected");
      }
      assert.strictEqual(artifact.events[5]?.outcome.kind, "rejected");
      const exported = artifact.events[6]?.outcome;
      assert.strictEqual(exported?.kind, "export");
      if (exported?.kind === "export") {
        assert.strictEqual(exported.disposition, "written");
        assert.isAbove(exported.byteLength ?? 0, 0);
      }
      const file = artifact.events[7]?.outcome;
      assert.strictEqual(file?.kind, "file");
      if (file?.kind === "file") {
        assert.strictEqual(file.disposition, "failed");
        assert.strictEqual(file.operation, "open");
      }
    }),
  );

  it.effect("records the exact approved retry without a synthetic tool", () =>
    Effect.gen(function* () {
      const recorder = createAgentSessionEvidenceRecorder({
        initialRevision: revisionA,
        mode: "studio",
        now: () => 4_500,
      });
      const input = {
        expectedGeneration: 2,
        expectedRevision: revisionA,
        overwrite: true,
        path: "/private/project.lshape.json",
      };
      yield* recorder.recordToolCall({
        currentRevision: revisionA,
        envelope: errorEnvelope("save_project", {
          _tag: "AgentPermissionError",
          message: "Approval required",
          operation: "save_project",
          proposalId: "proposal-save-exact",
        }),
        input,
        toolName: "save_project",
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionA,
        envelope: successEnvelope("save_project", {
          currentRevision: revisionA,
        }),
        input,
        toolName: "save_project",
      });

      const artifact = yield* recorder.snapshot();
      assert.deepStrictEqual(
        artifact.events.map((event) => event.outcome.kind),
        ["approval", "approval", "file"],
      );
      const approved = artifact.events[1]?.outcome;
      assert.strictEqual(approved?.kind, "approval");
      if (approved?.kind === "approval") {
        assert.strictEqual(approved.decision, "approved");
        assert.strictEqual(approved.proposalId, "proposal-save-exact");
      }
    }),
  );

  it.effect("resets replay to the external project baseline after a successful open", () =>
    Effect.gen(function* () {
      const recorder = createAgentSessionEvidenceRecorder({
        initialRevision: revisionA,
        maximumEventCount: 1,
        mode: "drawing",
        now: () => 4_750,
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionA,
        envelope: successEnvelope("inspect_workspace", {}),
        input: {},
        toolName: "inspect_workspace",
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionB,
        envelope: successEnvelope("open_project", {
          overview: { revision: revisionB },
          path: "/private/project.lshape.json",
        }),
        input: { path: "/private/project.lshape.json" },
        toolName: "open_project",
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionB,
        envelope: successEnvelope("inspect_workspace", {}),
        input: {},
        toolName: "inspect_workspace",
      });

      const artifact = yield* recorder.snapshot();
      assert.deepStrictEqual(artifact.replayBaseline, {
        revision: revisionB,
        sequence: 2,
        source: "external-project",
      });
      assert.strictEqual(artifact.initialRevision, revisionA);
      assert.strictEqual(artifact.finalRevision, revisionB);
      assert.isTrue(artifact.replayComplete);
      assert.deepStrictEqual(
        artifact.events.map((event) => event.outcome.kind),
        ["baseline-reset"],
      );
      const reset = artifact.events[0];
      assert.strictEqual(reset?.revisionBefore, revisionA);
      assert.strictEqual(reset?.revisionAfter, revisionB);
      assert.strictEqual(reset?.sequence, artifact.replayBaseline.sequence);
      assert.strictEqual(reset?.outcome.kind, "baseline-reset");
      if (reset?.outcome.kind === "baseline-reset") {
        assert.strictEqual(reset.outcome.baselineRevision, revisionB);
        assert.strictEqual(reset.outcome.source, "external-project");
      }
      const json = yield* recorder.exportJson();
      assert.notInclude(json, "/private/project.lshape.json");
    }),
  );

  it.effect("strictly roundtrips and rejects unknown artifact fields", () =>
    Effect.gen(function* () {
      const recorder = createAgentSessionEvidenceRecorder({
        initialRevision: revisionA,
        mode: "drawing",
        now: () => 5_000,
      });
      yield* recorder.recordToolCall({
        currentRevision: revisionA,
        envelope: successEnvelope("inspect_workspace", {}),
        input: {},
        toolName: "inspect_workspace",
      });
      const json = yield* recorder.exportJson();
      const artifact = yield* decodeArtifact(json);
      assert.deepStrictEqual(artifact.replayBaseline, {
        revision: revisionA,
        sequence: 0,
        source: "session-initial",
      });
      const encoded = yield* Schema.encodeUnknownEffect(AgentSessionEvidenceArtifact)(artifact);
      const decoded = yield* Schema.decodeUnknownEffect(AgentSessionEvidenceArtifact)(
        encoded,
        strictDecodeOptions,
      );
      assert.deepStrictEqual(decoded, artifact);

      const withExtra = { ...encoded, unexpected: true };
      const exit = yield* Effect.exit(
        Schema.decodeUnknownEffect(AgentSessionEvidenceArtifact)(withExtra, strictDecodeOptions),
      );
      assert.isTrue(exit._tag === "Failure");

      const invalidExternalBaseline = {
        ...encoded,
        replayBaseline: {
          revision: revisionA,
          sequence: 0,
          source: "external-project",
        },
      };
      const invalidBaselineExit = yield* Effect.exit(
        Schema.decodeUnknownEffect(AgentSessionEvidenceArtifact)(
          invalidExternalBaseline,
          strictDecodeOptions,
        ),
      );
      assert.isTrue(invalidBaselineExit._tag === "Failure");

      const mismatchedExternalBaseline = {
        ...encoded,
        replayBaseline: {
          revision: revisionA,
          sequence: 1,
          source: "external-project",
        },
      };
      const mismatchedExternalExit = yield* Effect.exit(
        Schema.decodeUnknownEffect(AgentSessionEvidenceArtifact)(
          mismatchedExternalBaseline,
          strictDecodeOptions,
        ),
      );
      assert.isTrue(mismatchedExternalExit._tag === "Failure");

      const mismatchedInitialBaseline = {
        ...encoded,
        replayBaseline: {
          revision: revisionB,
          sequence: 0,
          source: "session-initial",
        },
      };
      const mismatchedInitialExit = yield* Effect.exit(
        Schema.decodeUnknownEffect(AgentSessionEvidenceArtifact)(
          mismatchedInitialBaseline,
          strictDecodeOptions,
        ),
      );
      assert.isTrue(mismatchedInitialExit._tag === "Failure");
    }),
  );

  it.effect("exports deterministically when time is injected", () =>
    Effect.gen(function* () {
      const first = deterministicRecorder();
      const second = deterministicRecorder();
      yield* recordDeterministicCall(first);
      yield* recordDeterministicCall(second);
      const firstJson = yield* first.exportJson();
      const secondJson = yield* second.exportJson();
      assert.strictEqual(firstJson, secondJson);
    }),
  );
});

function deterministicRecorder() {
  return createAgentSessionEvidenceRecorder({
    clientMetadata: { name: "Codex", version: "1.0" },
    initialRevision: revisionA,
    mode: "drawing",
    now: () => 9_999,
  });
}

function recordDeterministicCall(recorder: ReturnType<typeof deterministicRecorder>) {
  return recorder.recordToolCall({
    currentRevision: revisionA,
    envelope: successEnvelope("inspect_workspace", { revision: revisionA }),
    input: { limit: 10 },
    toolName: "inspect_workspace",
  });
}

function decodeArtifact(json: string) {
  return Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(json).pipe(
    Effect.flatMap((parsed) =>
      Schema.decodeUnknownEffect(AgentSessionEvidenceArtifact)(parsed, strictDecodeOptions),
    ),
  );
}

function successEnvelope(
  tool: string,
  result: Readonly<Record<string, Schema.Schema.Type<typeof Schema.Json>>>,
) {
  return {
    ok: true,
    protocolVersion: 1,
    result,
    tool,
  };
}

function errorEnvelope(
  tool: string,
  error: Readonly<Record<string, Schema.Schema.Type<typeof Schema.Json>>>,
) {
  return {
    error,
    ok: false,
    protocolVersion: 1,
    tool,
  };
}

function committedLineTransaction() {
  const result = executeCommand(
    createDocument(),
    {
      type: "createLine",
      payload: {
        construction: false,
        end: { kind: "new", point: { x: 10, y: 0 } },
        start: { kind: "new", point: { x: 0, y: 0 } },
      },
    },
    {
      commandId: "agent-evidence-line",
      idSerialInitial: 1,
    },
  );
  if (result.status !== "committed") {
    throw new Error(`Expected committed command, received ${result.status}`);
  }
  return result.transaction;
}
