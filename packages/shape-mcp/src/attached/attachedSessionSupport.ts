import { createHash } from "node:crypto";
import { Effect, Schema } from "effect";
import type { CoreCommand, CoreResult } from "@lupinum/shape/commands";
import { coreResultMessage } from "@lupinum/shape/commands";
import type { SolverEvidence } from "@lupinum/shape/constraints";
import type { SelectionRef } from "@lupinum/shape/model";
import {
  ConstraintIdSchema,
  EntityIdSchema,
  PointIdSchema,
  cloneCoreTransaction,
  strictDecodeOptions,
} from "@lupinum/shape/schema";
import type {
  AttachedCoreResult,
  AttachedPreviewContext,
  AttachedWorkspaceSnapshot,
} from "./attachedProtocol";
import { type AttachedGateway, AttachedGatewayError } from "./attachedGateway";
import { canonicalJson, previewEvidencePayload } from "../evidence/canonicalEvidence";
import { inspectWorkspace } from "../document/inspection";
import {
  AgentInputError,
  AgentPermissionError,
  AgentPreviewMismatchError,
  AgentStaleGenerationError,
  AgentStaleRevisionError,
  type AgentProtocolError,
} from "../protocol";
import { documentRevision } from "../document/revision";

export const attachedStatus = {
  committed: "committed",
  committedPreview: "committed-preview",
  noOp: "no-op",
} satisfies {
  readonly committed: "committed";
  readonly committedPreview: "committed-preview";
  readonly noOp: "no-op";
};

const ConflictSourceSchema = Schema.Union([
  Schema.Struct({
    constraintId: ConstraintIdSchema,
    kind: Schema.Literal("constraint"),
  }),
  Schema.Struct({
    entityId: EntityIdSchema,
    kind: Schema.Literal("entityLock"),
  }),
  Schema.Struct({
    kind: Schema.Literal("pointLock"),
    pointId: PointIdSchema,
  }),
]);

const ConflictAnalysisSchema = Schema.Union([
  Schema.Struct({
    checks: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    evaluations: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    reason: Schema.Literals([
      "check-budget",
      "evaluation-budget",
      "oracle-indeterminate",
      "source-limit",
    ]),
    status: Schema.Literal("indeterminate"),
  }),
  Schema.Struct({
    checks: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    evaluations: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    minimal: Schema.Literal(true),
    sources: Schema.Array(ConflictSourceSchema),
    status: Schema.Literal("certified"),
  }),
]);

const SolverEvidenceSchema: Schema.Codec<SolverEvidence, unknown> = Schema.Struct({
  componentIds: Schema.Array(Schema.String),
  conflictAnalysis: Schema.optionalKey(ConflictAnalysisSchema),
  conflictConstraintIds: Schema.Array(ConstraintIdSchema),
  degreesOfFreedom: Schema.Union([Schema.Number, Schema.Null]),
  iterations: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  locallyRedundantConstraintIds: Schema.Array(ConstraintIdSchema),
  message: Schema.optionalKey(Schema.String),
  status: Schema.Literals(["blocked", "failed", "indeterminate", "proven-inconsistent", "solved"]),
  violatedEquationIds: Schema.Array(Schema.String),
  violatedGoalIds: Schema.Array(Schema.String),
});

export function decodeInput<S extends Schema.Top>(
  schema: S,
  malformedMessage: string,
  input: unknown,
) {
  return Schema.decodeUnknownEffect(schema)(input, strictDecodeOptions).pipe(
    Effect.mapError(() =>
      AgentInputError.make({
        message: malformedMessage,
      }),
    ),
  );
}

export function workspaceOverview(snapshot: AttachedWorkspaceSnapshot) {
  const overview = inspectWorkspace(
    snapshot.document,
    snapshot.revision,
    workspaceSelection(snapshot),
    snapshot.history,
  );
  return {
    activeTool: snapshot.activeTool,
    ...overview,
    draftOwner: snapshot.draftOwner,
    document: {
      ...overview.document,
      dirty: snapshot.dirty,
    },
    paused: snapshot.paused,
    sessionGeneration: snapshot.generation,
    ...(snapshot.viewport === undefined ? {} : { viewport: snapshot.viewport }),
  };
}

export function workspaceSelection(
  snapshot: AttachedWorkspaceSnapshot | AttachedPreviewContext,
): readonly SelectionRef[] {
  return snapshot.selection ?? [];
}

export function validateSnapshot(snapshot: AttachedWorkspaceSnapshot, operation: string) {
  const actualRevision = documentRevision(snapshot.document);
  return actualRevision === snapshot.revision
    ? Effect.void
    : Effect.fail(
        AgentStaleRevisionError.make({
          actualRevision,
          expectedRevision: snapshot.revision,
          message: `Studio returned an inconsistent snapshot during ${operation}`,
        }),
      );
}

export function decodeAttachedCoreResult(
  attached: AttachedCoreResult,
  operation: string,
): Effect.Effect<CoreResult, AgentInputError> {
  return Effect.gen(function* () {
    const solverRecords = yield* Schema.decodeUnknownEffect(Schema.Array(SolverEvidenceSchema))(
      attached.solverRecords,
      strictDecodeOptions,
    ).pipe(
      Effect.mapError(() =>
        AgentInputError.make({
          message: `Studio returned invalid solver evidence during ${operation}`,
        }),
      ),
    );
    if (attached.status === "committed") {
      if (attached.transaction === null) {
        return yield* Effect.fail(
          AgentInputError.make({
            message: `Studio omitted the committed transaction during ${operation}`,
          }),
        );
      }
      const result: CoreResult = {
        after: attached.after,
        before: attached.before,
        command: attached.command,
        diagnostics: attached.diagnostics,
        ok: true,
        ...(attached.selection === undefined ? {} : { selection: attached.selection }),
        solverRecords,
        status: "committed",
        transaction: cloneCoreTransaction(attached.transaction),
      };
      if (attached.message !== coreResultMessage(result)) {
        return yield* inconsistentEvidence(operation);
      }
      return result;
    }
    if (attached.transaction !== null) {
      return yield* Effect.fail(
        AgentInputError.make({
          message: `Studio returned a transaction for ${attached.status} during ${operation}`,
        }),
      );
    }
    if (attached.status === "no-op") {
      const result: CoreResult = {
        after: attached.after,
        before: attached.before,
        command: attached.command,
        diagnostics: attached.diagnostics,
        message: attached.message,
        ok: true,
        solverRecords,
        status: "no-op",
        transaction: null,
      };
      if (attached.message !== coreResultMessage(result)) {
        return yield* inconsistentEvidence(operation);
      }
      return result;
    }
    const result: CoreResult = {
      after: attached.after,
      before: attached.before,
      command: attached.command,
      diagnostics: attached.diagnostics,
      message: attached.message,
      ok: false,
      solverRecords,
      status: "rejected",
      transaction: null,
    };
    if (attached.message !== coreResultMessage(result)) {
      return yield* inconsistentEvidence(operation);
    }
    return result;
  });
}

export function validatePreviewBase(
  result: CoreResult,
  command: CoreCommand,
  baseRevision: string,
) {
  const beforeRevision = documentRevision(result.before);
  if (beforeRevision !== baseRevision) {
    return previewMismatch(
      baseRevision,
      beforeRevision,
      "Studio preview used a different base document",
    );
  }
  if (canonicalJson(result.command) !== canonicalJson(command)) {
    return previewMismatch(
      baseRevision,
      beforeRevision,
      "Studio preview returned a different command",
    );
  }
  return Effect.void;
}

export function previewEvidenceDigest(
  result: Extract<CoreResult, { readonly status: "committed" }>,
) {
  const evidence = previewEvidencePayload({
    message: coreResultMessage(result),
    selection: result.selection ?? null,
    transaction: result.transaction,
  });
  return `sha256:${createHash("sha256").update(canonicalJson(evidence)).digest("hex")}`;
}

export function deterministicId(prefix: string, value: unknown) {
  const digest = createHash("sha256").update(canonicalJson(value)).digest("hex").slice(0, 48);
  return `${prefix}-${digest}`;
}

export function mapGatewayError(
  operation: string,
  error: AttachedGatewayError,
): AgentProtocolError {
  switch (error.code) {
    case "stale-generation":
      if (error.actualGeneration !== undefined && error.expectedGeneration !== undefined) {
        return AgentStaleGenerationError.make({
          actualGeneration: error.actualGeneration,
          expectedGeneration: error.expectedGeneration,
          message: error.message,
        });
      }
      return AgentPermissionError.make({
        message: error.message,
        operation,
      });
    case "stale-revision":
      if (error.actualRevision !== undefined && error.expectedRevision !== undefined) {
        return AgentStaleRevisionError.make({
          actualRevision: error.actualRevision,
          expectedRevision: error.expectedRevision,
          message: error.message,
        });
      }
      return AgentPermissionError.make({
        message: error.message,
        operation,
      });
    case "invalid-options":
    case "invalid-request":
      return AgentInputError.make({
        message: error.message,
      });
    case "approval-required":
    case "busy":
    case "closed":
    case "credential-expired":
    case "disconnected":
    case "not-paired":
    case "permission-denied":
    case "timeout":
    case "transport":
      return AgentPermissionError.make({
        message: error.message,
        operation,
        ...(error.proposalId === undefined ? {} : { proposalId: error.proposalId }),
      });
  }
}

export function invalidAttachedResult(operation: string, expectedKind: string, actualKind: string) {
  return Effect.fail(
    AgentInputError.make({
      message: `Studio returned ${actualKind} for ${operation}; expected ${expectedKind}`,
    }),
  );
}

export function previewMismatch(
  predictedRevision: string,
  actualRevision: string,
  message: string,
) {
  return Effect.fail(
    AgentPreviewMismatchError.make({
      actualRevision,
      message,
      predictedRevision,
    }),
  );
}

export function cancelPreview(gateway: AttachedGateway, proposalId: string) {
  return gateway
    .request({
      operation: "cancelPreview",
      payload: { proposalId },
    })
    .pipe(
      Effect.catch(() => Effect.void),
      Effect.asVoid,
    );
}

function inconsistentEvidence(operation: string) {
  return Effect.fail(
    AgentInputError.make({
      message: `Studio returned inconsistent command evidence during ${operation}`,
    }),
  );
}
