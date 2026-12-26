import { Schema } from "effect";
import { CoreTransactionSchema } from "@lupinum/shape/schema";
import { DocumentRevisionSchema, SessionGenerationSchema } from "../protocol";

export const AgentSessionEvidenceSchemaVersion = 2;

const maximumSanitizedStringLength = 1_024;

const BoundedCodeSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128));
const BoundedMessageSchema = Schema.String.check(Schema.isMaxLength(maximumSanitizedStringLength));
export const BoundedToolNameSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
);
const NonNegativeIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
);
const PositiveIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
);
const SanitizedObjectSchema = Schema.Record(Schema.String, Schema.Json);

const SuccessOutcomeSchema = Schema.Struct({
  kind: Schema.Literal("success"),
});

const PreviewOutcomeSchema = Schema.Struct({
  kind: Schema.Literal("preview"),
  message: Schema.optionalKey(BoundedMessageSchema),
  predictedRevision: Schema.optionalKey(DocumentRevisionSchema),
  status: Schema.Literals(["committed-preview", "no-op", "rejected"]),
});

const CommittedTransactionOutcomeSchema = Schema.Struct({
  action: Schema.Literals(["commit", "redo", "undo"]),
  kind: Schema.Literal("committed-transaction"),
  transactions: Schema.Array(CoreTransactionSchema),
});

const ApprovalOutcomeSchema = Schema.Struct({
  decision: Schema.Literals(["approved", "denied", "required"]),
  kind: Schema.Literal("approval"),
  proposalId: Schema.optionalKey(BoundedCodeSchema),
});

const StaleOutcomeSchema = Schema.Struct({
  actualGeneration: Schema.optionalKey(SessionGenerationSchema),
  actualRevision: Schema.optionalKey(DocumentRevisionSchema),
  expectedGeneration: Schema.optionalKey(SessionGenerationSchema),
  expectedRevision: Schema.optionalKey(DocumentRevisionSchema),
  kind: Schema.Literal("stale"),
  scope: Schema.Literals(["generation", "revision"]),
});

const RejectedOutcomeSchema = Schema.Struct({
  code: BoundedCodeSchema,
  kind: Schema.Literal("rejected"),
  message: BoundedMessageSchema,
});

const ExportOutcomeSchema = Schema.Struct({
  byteLength: Schema.optionalKey(NonNegativeIntegerSchema),
  disposition: Schema.Literals(["failed", "returned", "written"]),
  errorCode: Schema.optionalKey(BoundedCodeSchema),
  format: Schema.Literal("svg"),
  kind: Schema.Literal("export"),
});

const FileOutcomeSchema = Schema.Struct({
  disposition: Schema.Literals(["failed", "saved"]),
  errorCode: Schema.optionalKey(BoundedCodeSchema),
  kind: Schema.Literal("file"),
  operation: Schema.Literals(["open", "save"]),
  overwrite: Schema.optionalKey(Schema.Boolean),
});

const BaselineResetOutcomeSchema = Schema.Struct({
  baselineRevision: DocumentRevisionSchema,
  kind: Schema.Literal("baseline-reset"),
  source: Schema.Literal("external-project"),
});

const ReplayBaselineSchema = Schema.Union([
  Schema.Struct({
    revision: DocumentRevisionSchema,
    sequence: Schema.Literal(0),
    source: Schema.Literal("session-initial"),
  }),
  Schema.Struct({
    revision: DocumentRevisionSchema,
    sequence: PositiveIntegerSchema,
    source: Schema.Literal("external-project"),
  }),
]);

export const AgentSessionEvidenceOutcomeSchema = Schema.Union([
  SuccessOutcomeSchema,
  PreviewOutcomeSchema,
  CommittedTransactionOutcomeSchema,
  ApprovalOutcomeSchema,
  StaleOutcomeSchema,
  RejectedOutcomeSchema,
  ExportOutcomeSchema,
  FileOutcomeSchema,
  BaselineResetOutcomeSchema,
]);

export type AgentSessionEvidenceOutcome = Schema.Schema.Type<
  typeof AgentSessionEvidenceOutcomeSchema
>;

export class AgentSessionEvidenceEvent extends Schema.Class<AgentSessionEvidenceEvent>(
  "LupinumAgentSessionEvidenceEvent",
)({
  atMs: NonNegativeIntegerSchema,
  input: SanitizedObjectSchema,
  outcome: AgentSessionEvidenceOutcomeSchema,
  redactionCount: NonNegativeIntegerSchema,
  revisionAfter: DocumentRevisionSchema,
  revisionBefore: DocumentRevisionSchema,
  sequence: PositiveIntegerSchema,
  tool: BoundedToolNameSchema,
}) {}

const AgentSessionEvidenceArtifactBase = Schema.Struct({
  artifactKind: Schema.Literal("agent-session-evidence"),
  clientMetadata: SanitizedObjectSchema,
  droppedCanonicalEventCount: NonNegativeIntegerSchema,
  droppedEventCount: NonNegativeIntegerSchema,
  endedAtMs: NonNegativeIntegerSchema,
  events: Schema.Array(AgentSessionEvidenceEvent),
  externalRevisionGapCount: NonNegativeIntegerSchema,
  finalRevision: DocumentRevisionSchema,
  initialRevision: DocumentRevisionSchema,
  mode: Schema.Literals(["studio", "drawing"]),
  protocolVersion: PositiveIntegerSchema,
  redactionCount: NonNegativeIntegerSchema,
  replayBaseline: ReplayBaselineSchema,
  replayComplete: Schema.Boolean,
  schemaVersion: Schema.Literal(AgentSessionEvidenceSchemaVersion),
  startedAtMs: NonNegativeIntegerSchema,
  truncated: Schema.Boolean,
});

export const AgentSessionEvidenceArtifact = AgentSessionEvidenceArtifactBase.check(
  Schema.makeFilter((artifact) => artifactIntegrityIssues(artifact)),
);

export type AgentSessionEvidenceArtifact = Schema.Schema.Type<typeof AgentSessionEvidenceArtifact>;

export class AgentSessionEvidenceInputError extends Schema.TaggedError<AgentSessionEvidenceInputError>()(
  "AgentSessionEvidenceInputError",
  {
    message: BoundedMessageSchema,
  },
) {}

export class AgentSessionEvidenceLimitError extends Schema.TaggedError<AgentSessionEvidenceLimitError>()(
  "AgentSessionEvidenceLimitError",
  {
    actual: NonNegativeIntegerSchema,
    dimension: Schema.Literals(["bytes", "events"]),
    limit: PositiveIntegerSchema,
    message: BoundedMessageSchema,
  },
) {}

export type AgentSessionEvidenceError =
  | AgentSessionEvidenceInputError
  | AgentSessionEvidenceLimitError;

function artifactIntegrityIssues(
  artifact: Schema.Schema.Type<typeof AgentSessionEvidenceArtifactBase>,
): ReadonlyArray<Schema.FilterIssue> {
  const issues: Schema.FilterIssue[] = [];
  for (let index = 1; index < artifact.events.length; index += 1) {
    if (artifact.events[index - 1]!.sequence >= artifact.events[index]!.sequence) {
      issues.push({
        path: ["events", index, "sequence"],
        issue: "Evidence event sequences must be strictly increasing",
      });
    }
  }

  if (artifact.replayBaseline.source === "session-initial") {
    if (artifact.replayBaseline.revision !== artifact.initialRevision) {
      issues.push({
        path: ["replayBaseline", "revision"],
        issue: "The initial replay baseline must match initialRevision",
      });
    }
  } else {
    const reset = artifact.events.find(
      (event) => event.sequence === artifact.replayBaseline.sequence,
    );
    if (reset === undefined) {
      if (artifact.replayComplete) {
        issues.push({
          path: ["replayBaseline", "sequence"],
          issue:
            "A complete external replay baseline must reference a retained baseline-reset event",
        });
      }
    } else if (
      reset.outcome.kind !== "baseline-reset" ||
      reset.outcome.baselineRevision !== artifact.replayBaseline.revision ||
      reset.revisionAfter !== artifact.replayBaseline.revision
    ) {
      issues.push({
        path: ["replayBaseline"],
        issue: "The external replay baseline does not match its baseline-reset event",
      });
    }
  }

  if (artifact.replayComplete) {
    const replayEvents = artifact.events.filter((event) =>
      artifact.replayBaseline.source === "session-initial"
        ? event.outcome.kind === "committed-transaction"
        : event.sequence >= artifact.replayBaseline.sequence &&
          (event.outcome.kind === "baseline-reset" ||
            event.outcome.kind === "committed-transaction"),
    );
    const replayFinalRevision =
      replayEvents.at(-1)?.revisionAfter ?? artifact.replayBaseline.revision;
    if (replayFinalRevision !== artifact.finalRevision) {
      issues.push({
        path: ["finalRevision"],
        issue: "Complete replay evidence must end at finalRevision",
      });
    }
  }
  return issues;
}
