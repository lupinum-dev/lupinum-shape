import type { AttachedResponseError } from "@lupinum/shape-mcp/attached-protocol";
import {
  AttachedCoreResultSchema,
  canonicalJson,
  previewEvidencePayload,
} from "@lupinum/shape-mcp/attached-protocol";
import { Effect, Schema } from "effect";
import { coreResultMessage, type CoreResult } from "@lupinum/shape/commands";
import {
  getEntity,
  selectionKey,
  serializeShapeDocument,
  type SelectionRef,
  type ShapeDocument,
} from "@lupinum/shape/model";
import { strictDecodeOptions, type CoreTransaction } from "@lupinum/shape/schema";

export class AgentRequestError extends Schema.TaggedError<AgentRequestError>()(
  "AgentRequestError",
  {
    actualGeneration: Schema.optionalKey(Schema.Number),
    actualRevision: Schema.optionalKey(Schema.String),
    code: Schema.Literals([
      "approval-required",
      "busy",
      "disconnected",
      "invalid-request",
      "permission-denied",
      "stale-generation",
      "stale-revision",
      "timeout",
    ]),
    expectedGeneration: Schema.optionalKey(Schema.Number),
    expectedRevision: Schema.optionalKey(Schema.String),
    message: Schema.String,
    proposalId: Schema.optionalKey(Schema.String),
  },
) {}

export function responseError(error: AgentRequestError): AttachedResponseError {
  return {
    code: error.code,
    message: error.message,
    ...(error.actualGeneration === undefined ? {} : { actualGeneration: error.actualGeneration }),
    ...(error.actualRevision === undefined ? {} : { actualRevision: error.actualRevision }),
    ...(error.expectedGeneration === undefined
      ? {}
      : { expectedGeneration: error.expectedGeneration }),
    ...(error.expectedRevision === undefined ? {} : { expectedRevision: error.expectedRevision }),
    ...(error.proposalId === undefined ? {} : { proposalId: error.proposalId }),
  };
}

export const toAttachedCoreResult = Effect.fn("AgentController.toAttachedCoreResult")(function* (
  result: CoreResult,
) {
  return yield* Schema.decodeUnknownEffect(AttachedCoreResultSchema)(
    {
      after: result.after,
      before: result.before,
      command: result.command,
      diagnostics: result.diagnostics,
      message: coreResultMessage(result),
      ...(!("selection" in result) || result.selection === undefined
        ? {}
        : { selection: result.selection }),
      solverRecords: result.solverRecords ?? [],
      status: result.status,
      transaction: result.transaction,
    },
    strictDecodeOptions,
  ).pipe(
    Effect.mapError(() =>
      AgentRequestError.make({
        code: "invalid-request",
        message: "Core command result could not be encoded for the attached protocol",
      }),
    ),
  );
});

export const previewEvidenceDigest = Effect.fn("AgentController.previewEvidenceDigest")(function* (
  result: Extract<CoreResult, { readonly status: "committed" }>,
) {
  return yield* evidenceDigest(coreResultMessage(result), result.transaction, result.selection);
});

export const evidenceDigest = Effect.fn("AgentController.evidenceDigest")(function* (
  message: string,
  transaction: CoreTransaction,
  selection?: readonly SelectionRef[],
) {
  return yield* sha256(
    canonicalJson(
      previewEvidencePayload({
        message,
        selection,
        transaction,
      }),
    ),
  );
});

export const documentRevision = Effect.fn("AgentController.documentRevision")(function* (
  document: ShapeDocument,
) {
  return yield* sha256(serializeShapeDocument(document));
});

export function validSelection(document: ShapeDocument, selection: readonly SelectionRef[]) {
  const keys = new Set<string>();
  for (const item of selection) {
    const key = selectionKey(item);
    if (keys.has(key) || !selectionRefExists(document, item)) return false;
    keys.add(key);
  }
  return true;
}

const sha256 = Effect.fn("AgentController.sha256")(function* (value: string) {
  const digest = yield* Effect.tryPromise({
    try: () => globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    catch: (cause) =>
      AgentRequestError.make({
        code: "invalid-request",
        message: cause instanceof Error ? cause.message : "WebCrypto SHA-256 failed",
      }),
  });
  return `sha256:${[...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")}`;
});

function selectionRefExists(document: ShapeDocument, item: SelectionRef) {
  switch (item.kind) {
    case "constraint":
      return document.sketch.constraints.some((candidate) => candidate.id === item.constraintId);
    case "dimension":
      return document.sketch.dimensions.some((candidate) => candidate.id === item.dimensionId);
    case "entity":
      return document.sketch.entities.some((candidate) => candidate.id === item.entityId);
    case "point":
      return document.sketch.points.some((candidate) => candidate.id === item.pointId);
    case "handle": {
      const entity = getEntity(document.sketch, item.entityId);
      if (!entity) return false;
      switch (entity.kind) {
        case "arc":
          return item.handle === "arcMid" || item.handle === "radius";
        case "bezier":
          return item.handle === "bezierMid";
        case "circle":
          return item.handle === "radius";
        case "ellipse":
          return item.handle === "radiusX" || item.handle === "radiusY";
        case "line":
          return item.handle === "midpoint";
      }
    }
  }
}
