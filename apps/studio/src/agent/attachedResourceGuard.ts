import {
  commandNumericLimitViolation,
  commandRequestLimitViolation,
  documentLimitViolation,
  elapsedCommandLimitViolation,
  evidenceLimitViolation,
} from "@lupinum/shape-mcp/attached-protocol";
import { Effect } from "effect";
import type { CoreResult } from "@lupinum/shape/commands";
import type { ShapeDocument } from "@lupinum/shape/model";
import { AgentRequestError } from "./agentRequestSupport";

export const ensureAttachedCommandInput = Effect.fn("AgentController.ensureCommandInput")(
  function* (request: unknown, command: unknown, proposalId: string) {
    const violation =
      commandRequestLimitViolation(request) ?? commandNumericLimitViolation(command);
    if (violation === null) return;
    return yield* AgentRequestError.make({
      code: "invalid-request",
      message: violation.message,
      proposalId,
    });
  },
);

export const ensureAttachedCommandResult = Effect.fn("AgentController.ensureCommandResult")(
  function* (result: CoreResult, proposalId: string) {
    yield* ensureAttachedDocument(result.after, proposalId);
    yield* ensureAttachedEvidence(
      {
        diagnostics: result.diagnostics,
        solverRecords: result.solverRecords ?? [],
        transaction: result.transaction,
      },
      proposalId,
    );
  },
);

export const ensureAttachedDocument = Effect.fn("AgentController.ensureDocumentLimits")(function* (
  document: ShapeDocument,
  proposalId?: string,
) {
  const violation = documentLimitViolation(document);
  if (violation === null) return;
  return yield* AgentRequestError.make({
    code: "invalid-request",
    message: violation.message,
    ...(proposalId === undefined ? {} : { proposalId }),
  });
});

export const ensureAttachedEvidence = Effect.fn("AgentController.ensureEvidenceLimits")(function* (
  evidence: unknown,
  proposalId?: string,
) {
  const violation = evidenceLimitViolation(evidence);
  if (violation === null) return;
  return yield* AgentRequestError.make({
    code: "invalid-request",
    message: violation.message,
    ...(proposalId === undefined ? {} : { proposalId }),
  });
});

export const ensureAttachedElapsedBudget = Effect.fn("AgentController.ensureElapsedBudget")(
  function* (elapsedMs: number, proposalId: string) {
    const violation = elapsedCommandLimitViolation(elapsedMs);
    if (violation === null) return;
    return yield* AgentRequestError.make({
      code: "timeout",
      message: violation.message,
      proposalId,
    });
  },
);
