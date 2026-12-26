import { Buffer } from "node:buffer";
import { Effect, Schema } from "effect";
import {
  CoreTransactionSchema,
  strictDecodeOptions,
  type CoreTransaction,
} from "@lupinum/shape/schema";
import {
  booleanInputField,
  containsForbiddenSensitiveString,
  isDocumentRevision,
  resultString,
  sanitizeString,
  stringInputField,
} from "./sessionEvidenceSanitization";
import {
  AgentSessionEvidenceInputError,
  type AgentSessionEvidenceOutcome,
} from "./sessionEvidenceSchema";
import type { AgentToolEnvelope } from "../protocol";

export function outcomeExplainsRevisionTransition(
  outcome: AgentSessionEvidenceOutcome,
  input: unknown,
  previousRevision: string,
) {
  if (outcome.kind === "baseline-reset") return true;
  return (
    outcome.kind === "committed-transaction" &&
    stringInputField(input, "expectedRevision") === previousRevision
  );
}

export function deriveOutcome(
  tool: string,
  input: unknown,
  envelope: AgentToolEnvelope,
  currentRevision: string,
): Effect.Effect<AgentSessionEvidenceOutcome, AgentSessionEvidenceInputError> {
  return Effect.gen(function* () {
    if (!envelope.ok) {
      const error = envelope.error;
      if (error._tag === "AgentStaleGenerationError") {
        return {
          actualGeneration: error.actualGeneration,
          expectedGeneration: error.expectedGeneration,
          kind: "stale" as const,
          scope: "generation" as const,
        };
      }
      if (error._tag === "AgentStaleRevisionError") {
        return {
          actualRevision: error.actualRevision,
          expectedRevision: error.expectedRevision,
          kind: "stale" as const,
          scope: "revision" as const,
        };
      }
      if (error._tag === "AgentPermissionError") {
        return {
          decision: error.proposalId ? ("required" as const) : ("denied" as const),
          kind: "approval" as const,
          ...(error.proposalId ? { proposalId: error.proposalId } : {}),
        };
      }
      if (tool === "export_svg") {
        return {
          disposition: "failed" as const,
          errorCode: error._tag,
          format: "svg" as const,
          kind: "export" as const,
        };
      }
      if (tool === "open_project" || tool === "save_project") {
        return {
          disposition: "failed" as const,
          errorCode: error._tag,
          kind: "file" as const,
          operation: tool === "open_project" ? ("open" as const) : ("save" as const),
          ...(tool === "save_project"
            ? { overwrite: booleanInputField(input, "overwrite") ?? false }
            : {}),
        };
      }
      return {
        code: error._tag,
        kind: "rejected" as const,
        message: sanitizeString(error.message, { count: 0 }),
      };
    }

    const result = envelope.result;
    if (tool === "authorize") {
      const proposalId = stringInputField(input, "proposalId");
      return {
        decision: "approved" as const,
        kind: "approval" as const,
        ...(proposalId ? { proposalId } : {}),
      };
    }
    if (tool === "preview_command") {
      const status = resultString(result, "status");
      if (status === "committed-preview" || status === "no-op" || status === "rejected") {
        const message = resultString(result, "message");
        const predictedRevision = resultString(result, "predictedRevision");
        return {
          kind: "preview" as const,
          ...(message ? { message: sanitizeString(message, { count: 0 }) } : {}),
          ...(isDocumentRevision(predictedRevision) ? { predictedRevision } : {}),
          status,
        };
      }
    }
    if (tool === "commit_preview" || tool === "redo" || tool === "undo") {
      const status = resultString(result, "status");
      if (status === "committed") {
        const transactions = yield* Schema.decodeUnknownEffect(Schema.Array(Schema.Unknown))(
          result.transactions,
        ).pipe(
          Effect.mapError(() =>
            AgentSessionEvidenceInputError.make({
              message: "Committed tool evidence has no transaction list",
            }),
          ),
          Effect.flatMap((items) => Effect.forEach(items, decodeCanonicalTransaction)),
        );
        return {
          action: tool === "commit_preview" ? ("commit" as const) : tool,
          kind: "committed-transaction" as const,
          transactions,
        };
      }
      if (status === "no-op" || status === "rejected") {
        return {
          code: status,
          kind: "rejected" as const,
          message: sanitizeString(resultString(result, "message") ?? `${tool} returned ${status}`, {
            count: 0,
          }),
        };
      }
    }
    if (tool === "export_svg") {
      const svg = resultString(result, "svg");
      return {
        ...(svg ? { byteLength: Buffer.byteLength(svg, "utf8") } : {}),
        disposition: stringInputField(input, "path") ? ("written" as const) : ("returned" as const),
        format: "svg" as const,
        kind: "export" as const,
      };
    }
    if (tool === "open_project") {
      return {
        baselineRevision: currentRevision,
        kind: "baseline-reset" as const,
        source: "external-project" as const,
      };
    }
    if (tool === "save_project") {
      return {
        disposition: "saved" as const,
        kind: "file" as const,
        operation: "save" as const,
        overwrite: booleanInputField(input, "overwrite") ?? false,
      };
    }
    return { kind: "success" as const };
  });
}

function decodeCanonicalTransaction(
  input: unknown,
): Effect.Effect<CoreTransaction, AgentSessionEvidenceInputError> {
  return Schema.decodeUnknownEffect(CoreTransactionSchema)(input, strictDecodeOptions).pipe(
    Effect.mapError(() =>
      AgentSessionEvidenceInputError.make({
        message: "Committed tool evidence does not contain a canonical transaction",
      }),
    ),
    Effect.flatMap((transaction) =>
      transaction.documentPatches.some((patch) => patch.kind === "documentReplace") ||
      transaction.inverseDocumentPatches.some((patch) => patch.kind === "documentReplace") ||
      containsForbiddenSensitiveString(transaction)
        ? Effect.fail(
            AgentSessionEvidenceInputError.make({
              message:
                "Canonical transaction evidence contains a path, URL, credential, or binary payload",
            }),
          )
        : Effect.succeed(transaction),
    ),
  );
}
