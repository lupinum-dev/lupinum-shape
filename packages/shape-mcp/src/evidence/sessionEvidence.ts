import { Buffer } from "node:buffer";
import { Effect, Schema } from "effect";
import { strictDecodeOptions } from "@lupinum/shape/schema";
import { canonicalJson } from "./canonicalEvidence";
import { deriveOutcome, outcomeExplainsRevisionTransition } from "./sessionEvidenceOutcome";
import {
  sanitizeClientMetadata,
  sanitizeToolInput,
  toolApprovalKey,
  type EvidenceJsonValue,
} from "./sessionEvidenceSanitization";
import {
  AgentSessionEvidenceArtifact,
  AgentSessionEvidenceEvent,
  AgentSessionEvidenceInputError,
  AgentSessionEvidenceLimitError,
  AgentSessionEvidenceOutcomeSchema,
  AgentSessionEvidenceSchemaVersion,
  BoundedToolNameSchema,
  type AgentSessionEvidenceError,
  type AgentSessionEvidenceOutcome,
} from "./sessionEvidenceSchema";
import { AgentProtocolVersion, AgentToolEnvelope, DocumentRevisionSchema } from "../protocol";

export {
  AgentSessionEvidenceArtifact,
  AgentSessionEvidenceEvent,
  AgentSessionEvidenceInputError,
  AgentSessionEvidenceLimitError,
  AgentSessionEvidenceOutcomeSchema,
  AgentSessionEvidenceSchemaVersion,
};
export type { AgentSessionEvidenceError, AgentSessionEvidenceOutcome };

const defaultMaximumEncodedBytes = 4 * 1024 * 1024;
const defaultMaximumEventCount = 500;
const minimumMaximumEncodedBytes = 4 * 1024;

export type AgentSessionEvidenceRecorderOptions = {
  readonly clientMetadata?: Readonly<Record<string, unknown>>;
  readonly initialRevision: string;
  readonly maximumEncodedBytes?: number;
  readonly maximumEventCount?: number;
  readonly mode: "studio" | "drawing";
  readonly now?: () => number;
  readonly protocolVersion?: number;
};

export type RecordAgentToolEvidenceInput = {
  readonly currentRevision: string;
  readonly envelope: unknown;
  readonly input: unknown;
  readonly toolName: string;
};

export type AgentSessionEvidenceRecorder = {
  readonly exportJson: () => Effect.Effect<string, AgentSessionEvidenceError>;
  readonly recordToolCall: (
    input: RecordAgentToolEvidenceInput,
  ) => Effect.Effect<void, AgentSessionEvidenceError>;
  readonly snapshot: () => Effect.Effect<AgentSessionEvidenceArtifact, AgentSessionEvidenceError>;
};

type RecorderState = {
  clientMetadata: Record<string, EvidenceJsonValue>;
  droppedCanonicalEventCount: number;
  droppedEventCount: number;
  events: AgentSessionEvidenceEvent[];
  externalRevisionGapCount: number;
  finalRevision: string;
  lastTimestampMs: number;
  nextSequence: number;
  pendingApprovals: Map<string, string>;
  redactionCount: number;
  replayBaseline: AgentSessionEvidenceArtifact["replayBaseline"];
  replayComplete: boolean;
};

export function createAgentSessionEvidenceRecorder(
  options: AgentSessionEvidenceRecorderOptions,
): AgentSessionEvidenceRecorder {
  const now = options.now ?? Date.now;
  const startedAtMs = normalizedTimestamp(now());
  const maximumEncodedBytes = Math.max(
    minimumMaximumEncodedBytes,
    normalizedPositiveInteger(options.maximumEncodedBytes ?? defaultMaximumEncodedBytes),
  );
  const maximumEventCount = normalizedPositiveInteger(
    options.maximumEventCount ?? defaultMaximumEventCount,
  );
  const protocolVersion = normalizedPositiveInteger(
    options.protocolVersion ?? AgentProtocolVersion,
  );
  const clientSanitization = { count: 0 };
  const clientMetadata = sanitizeClientMetadata(options.clientMetadata ?? {}, clientSanitization);
  const state: RecorderState = {
    clientMetadata: { ...clientMetadata },
    droppedCanonicalEventCount: 0,
    droppedEventCount: 0,
    events: [],
    externalRevisionGapCount: 0,
    finalRevision: options.initialRevision,
    lastTimestampMs: startedAtMs,
    nextSequence: 1,
    pendingApprovals: new Map(),
    redactionCount: clientSanitization.count,
    replayBaseline: {
      revision: options.initialRevision,
      sequence: 0,
      source: "session-initial",
    },
    replayComplete: true,
  };

  const artifact = () =>
    AgentSessionEvidenceArtifact.make({
      artifactKind: "agent-session-evidence",
      clientMetadata: state.clientMetadata,
      droppedCanonicalEventCount: state.droppedCanonicalEventCount,
      droppedEventCount: state.droppedEventCount,
      endedAtMs: state.lastTimestampMs,
      events: state.events,
      externalRevisionGapCount: state.externalRevisionGapCount,
      finalRevision: state.finalRevision,
      initialRevision: options.initialRevision,
      mode: options.mode,
      protocolVersion,
      redactionCount: state.redactionCount,
      replayBaseline: state.replayBaseline,
      replayComplete: state.replayComplete,
      schemaVersion: AgentSessionEvidenceSchemaVersion,
      startedAtMs,
      truncated: state.droppedEventCount > 0,
    });

  const snapshot = Effect.fn("AgentSessionEvidence.snapshot")(function* () {
    const decoded = yield* validateArtifact(artifact());
    const encodedBytes = yield* artifactByteLength(decoded);
    if (encodedBytes > maximumEncodedBytes) {
      return yield* Effect.fail(
        AgentSessionEvidenceLimitError.make({
          actual: encodedBytes,
          dimension: "bytes",
          limit: maximumEncodedBytes,
          message: "Agent session evidence exceeds its encoded byte limit",
        }),
      );
    }
    return decoded;
  });

  const recordToolCall = Effect.fn("AgentSessionEvidence.recordToolCall")(function* (
    input: RecordAgentToolEvidenceInput,
  ) {
    const envelope = yield* decodeEnvelope(input.envelope);
    if (envelope.tool !== input.toolName) {
      return yield* Effect.fail(
        AgentSessionEvidenceInputError.make({
          message: "Tool evidence name does not match its envelope",
        }),
      );
    }
    const currentRevision = yield* decodeRevision(input.currentRevision);
    const tool = yield* decodeToolName(input.toolName);
    const outcome = yield* deriveOutcome(tool, input.input, envelope, currentRevision);
    const sanitization = { count: 0 };
    const sanitizedInput = sanitizeToolInput(input.input, sanitization);
    const timestamp = Math.max(state.lastTimestampMs, normalizedTimestamp(now()));
    const approvalKey = toolApprovalKey(tool, input.input);
    const approvedProposalId = envelope.ok ? state.pendingApprovals.get(approvalKey) : undefined;
    const approvalEvent =
      approvedProposalId === undefined
        ? []
        : [
            AgentSessionEvidenceEvent.make({
              atMs: timestamp,
              input: { proposalId: approvedProposalId },
              outcome: {
                decision: "approved",
                kind: "approval",
                proposalId: approvedProposalId,
              },
              redactionCount: 0,
              revisionAfter: state.finalRevision,
              revisionBefore: state.finalRevision,
              sequence: state.nextSequence,
              tool,
            }),
          ];
    const event = AgentSessionEvidenceEvent.make({
      atMs: timestamp,
      input: sanitizedInput,
      outcome,
      redactionCount: sanitization.count,
      revisionAfter: currentRevision,
      revisionBefore: state.finalRevision,
      sequence: state.nextSequence + approvalEvent.length,
      tool,
    });
    const previous = {
      droppedCanonicalEventCount: state.droppedCanonicalEventCount,
      droppedEventCount: state.droppedEventCount,
      events: state.events,
      externalRevisionGapCount: state.externalRevisionGapCount,
      finalRevision: state.finalRevision,
      lastTimestampMs: state.lastTimestampMs,
      nextSequence: state.nextSequence,
      pendingApprovals: new Map(state.pendingApprovals),
      redactionCount: state.redactionCount,
      replayBaseline: state.replayBaseline,
      replayComplete: state.replayComplete,
    };

    state.events = [...state.events, ...approvalEvent, event];
    if (
      currentRevision !== state.finalRevision &&
      !outcomeExplainsRevisionTransition(outcome, input.input, state.finalRevision)
    ) {
      state.externalRevisionGapCount += 1;
      state.replayComplete = false;
    }
    state.finalRevision = currentRevision;
    state.lastTimestampMs = timestamp;
    state.nextSequence += approvalEvent.length + 1;
    state.redactionCount += sanitization.count;
    if (outcome.kind === "baseline-reset") {
      state.replayBaseline = {
        revision: outcome.baselineRevision,
        sequence: event.sequence,
        source: outcome.source,
      };
      state.replayComplete = true;
    }
    if (
      !envelope.ok &&
      envelope.error._tag === "AgentPermissionError" &&
      envelope.error.proposalId
    ) {
      state.pendingApprovals.set(approvalKey, envelope.error.proposalId);
    } else {
      state.pendingApprovals.delete(approvalKey);
    }

    const fit = yield* fitWithinBounds(state, artifact, maximumEncodedBytes, maximumEventCount);
    if (fit._tag === "Failure") {
      state.droppedCanonicalEventCount = previous.droppedCanonicalEventCount;
      state.droppedEventCount = previous.droppedEventCount;
      state.events = previous.events;
      state.externalRevisionGapCount = previous.externalRevisionGapCount;
      state.finalRevision = previous.finalRevision;
      state.lastTimestampMs = previous.lastTimestampMs;
      state.nextSequence = previous.nextSequence;
      state.pendingApprovals = previous.pendingApprovals;
      state.redactionCount = previous.redactionCount;
      state.replayBaseline = previous.replayBaseline;
      state.replayComplete = previous.replayComplete;
      return yield* Effect.fail(fit.error);
    }
  });

  const exportJson = Effect.fn("AgentSessionEvidence.exportJson")(function* () {
    const current = yield* snapshot();
    const encoded = yield* Schema.encodeUnknownEffect(AgentSessionEvidenceArtifact)(current).pipe(
      Effect.mapError(schemaInputError),
    );
    return canonicalJson(encoded);
  });

  return {
    exportJson,
    recordToolCall,
    snapshot,
  };
}

function fitWithinBounds(
  state: RecorderState,
  artifact: () => AgentSessionEvidenceArtifact,
  maximumEncodedBytes: number,
  maximumEventCount: number,
) {
  return Effect.gen(function* () {
    while (true) {
      const current = artifact();
      const byteLength = yield* artifactByteLength(current);
      const overEventLimit = current.events.length > maximumEventCount;
      const overByteLimit = byteLength > maximumEncodedBytes;
      if (!overEventLimit && !overByteLimit) {
        return { _tag: "Success" as const };
      }
      const removableIndex = current.events.findIndex(
        (event) =>
          event.outcome.kind !== "committed-transaction" && event.outcome.kind !== "baseline-reset",
      );
      if (removableIndex >= 0) {
        state.events.splice(removableIndex, 1);
        state.droppedEventCount += 1;
        continue;
      }
      const obsoleteCanonicalIndex = current.events.findIndex(
        (event) => !isRequiredReplayEvent(event, state),
      );
      if (obsoleteCanonicalIndex >= 0) {
        state.events.splice(obsoleteCanonicalIndex, 1);
        state.droppedEventCount += 1;
        state.droppedCanonicalEventCount += 1;
        continue;
      }
      const requiredCanonicalIndex = current.events.findIndex(
        (event) =>
          event.outcome.kind === "committed-transaction" || event.outcome.kind === "baseline-reset",
      );
      if (requiredCanonicalIndex >= 0) {
        state.events.splice(requiredCanonicalIndex, 1);
        state.droppedEventCount += 1;
        state.droppedCanonicalEventCount += 1;
        state.replayComplete = false;
        continue;
      }
      const metadataKey = Object.keys(state.clientMetadata).sort()[0];
      if (metadataKey !== undefined) {
        delete state.clientMetadata[metadataKey];
        state.redactionCount += 1;
        continue;
      }
      {
        return {
          _tag: "Failure" as const,
          error: AgentSessionEvidenceLimitError.make({
            actual: overEventLimit ? current.events.length : byteLength,
            dimension: overEventLimit ? "events" : "bytes",
            limit: overEventLimit ? maximumEventCount : maximumEncodedBytes,
            message: "Agent session evidence cannot fit without altering canonical replay evidence",
          }),
        };
      }
    }
  });
}

function isRequiredReplayEvent(event: AgentSessionEvidenceEvent, state: RecorderState) {
  if (!state.replayComplete) return false;
  if (state.replayBaseline.source === "session-initial") {
    return event.outcome.kind === "committed-transaction";
  }
  return (
    (event.sequence === state.replayBaseline.sequence && event.outcome.kind === "baseline-reset") ||
    (event.sequence > state.replayBaseline.sequence &&
      event.outcome.kind === "committed-transaction")
  );
}

function normalizedTimestamp(value: number): number {
  return Number.isFinite(value) && value > 0
    ? Math.min(Math.floor(value), Number.MAX_SAFE_INTEGER)
    : 0;
}

function normalizedPositiveInteger(value: number): number {
  return Number.isFinite(value) && value >= 1
    ? Math.min(Math.floor(value), Number.MAX_SAFE_INTEGER)
    : 1;
}

function decodeEnvelope(input: unknown) {
  return Schema.decodeUnknownEffect(AgentToolEnvelope)(input, strictDecodeOptions).pipe(
    Effect.mapError(() =>
      AgentSessionEvidenceInputError.make({
        message: "Agent tool evidence envelope is malformed",
      }),
    ),
  );
}

function decodeRevision(input: unknown) {
  return Schema.decodeUnknownEffect(DocumentRevisionSchema)(input).pipe(
    Effect.mapError(() =>
      AgentSessionEvidenceInputError.make({
        message: "Agent tool evidence revision is malformed",
      }),
    ),
  );
}

function decodeToolName(input: unknown) {
  return Schema.decodeUnknownEffect(BoundedToolNameSchema)(input).pipe(
    Effect.mapError(() =>
      AgentSessionEvidenceInputError.make({
        message: "Agent tool evidence name is malformed",
      }),
    ),
  );
}

function validateArtifact(input: unknown) {
  return Schema.decodeUnknownEffect(AgentSessionEvidenceArtifact)(input, strictDecodeOptions).pipe(
    Effect.mapError(schemaInputError),
  );
}

function artifactByteLength(input: AgentSessionEvidenceArtifact) {
  return Schema.encodeUnknownEffect(AgentSessionEvidenceArtifact)(input).pipe(
    Effect.map((encoded) => Buffer.byteLength(canonicalJson(encoded), "utf8")),
    Effect.mapError(schemaInputError),
  );
}

function schemaInputError() {
  return AgentSessionEvidenceInputError.make({
    message: "Agent session evidence failed schema validation",
  });
}
