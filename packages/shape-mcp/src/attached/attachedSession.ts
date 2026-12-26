import { Effect } from "effect";
import { coreResultMessage } from "@lupinum/shape/commands";
import {
  cloneShapeDocument,
  serializeShapeDocument,
  type ShapeDocument,
} from "@lupinum/shape/model";
import { cloneCoreTransaction } from "@lupinum/shape/schema";
import { applyCoreTransaction } from "@lupinum/shape/transactions";
import { batchObjectChanges, batchSolveSummary } from "../document/batchSummary";
import { commandRequestLimitViolation } from "../document/resourceLimits";
import type { AttachedPermissionName } from "./attachedProtocol";
import { type AttachedGateway, type AttachedGatewayRequest } from "./attachedGateway";
import { deriveAgentChangeSet } from "../document/changeSet";
import { inspectObjects, queryGeometry } from "../document/inspection";
import { agentMutationFeedback } from "../document/mutationFeedback";
import {
  ApplyBatchInput,
  ApplyExactInput,
  AgentInputError,
  AgentPermissionError,
  AgentPreviewMismatchError,
  AgentPreviewTokenError,
  CommitPreviewInput,
  InspectObjectsInput,
  PreviewCommandInput,
  PreviewTokenPayload,
  QueryGeometryInput,
  RenderViewInput,
  RevisionInput,
  SetSelectionInput,
} from "../protocol";
import { createPreviewTokenSigner } from "../document/previewToken";
import { renderDocument } from "../document/render";
import {
  defaultPreviewTtlMs,
  maximumPreviewTokenBytes,
  previewWithoutCommit,
  reconcileSelection,
  requireState,
} from "../document/sessionRules";

import { documentRevision } from "../document/revision";
import type { AgentSessionAuthority } from "../document/sessionAuthority";
import {
  attachedStatus,
  cancelPreview,
  decodeAttachedCoreResult,
  decodeInput,
  deterministicId,
  invalidAttachedResult,
  mapGatewayError,
  previewEvidenceDigest,
  previewMismatch,
  validatePreviewBase,
  validateSnapshot,
  workspaceOverview,
  workspaceSelection,
} from "./attachedSessionSupport";

export function createAttachedAgentSession(
  gateway: AttachedGateway,
  options?: {
    readonly now?: () => number;
    readonly previewSecret?: Uint8Array;
    readonly previewTtlMs?: number;
  },
): AgentSessionAuthority {
  const now = options?.now ?? Date.now;
  const previewTtlMs = options?.previewTtlMs ?? defaultPreviewTtlMs;
  const tokenSigner = createPreviewTokenSigner({
    now,
    ...(options?.previewSecret ? { secret: options.previewSecret } : {}),
  });

  const request = (operation: string, input: AttachedGatewayRequest) =>
    gateway.request(input).pipe(Effect.mapError((error) => mapGatewayError(operation, error)));

  const snapshot = Effect.fn("AttachedAgent.snapshot")(function* (operation: string) {
    const result = yield* request(operation, {
      operation: "snapshot",
      payload: {
        proposalId: deterministicId("read", { operation }),
        scope: operation,
      },
    });
    if (result.kind !== "snapshot") {
      return yield* invalidAttachedResult(operation, "snapshot", result.kind);
    }
    yield* validateSnapshot(result.snapshot, operation);
    return result.snapshot;
  });

  const authorize = Effect.fn("AttachedAgent.authorize")(function* (input: {
    readonly action: string;
    readonly continuation: "markSaved" | "none" | "replaceDocument";
    readonly expectedGeneration: number;
    readonly expectedRevision: string;
    readonly permissions: ReadonlyArray<AttachedPermissionName>;
    readonly resource: string;
  }) {
    const permissions = [...new Set(["read" as const, ...input.permissions])].sort();
    if (permissions.length === 0) {
      return yield* Effect.fail(
        AgentInputError.make({
          message: "Authorization requires at least one permission",
        }),
      );
    }
    const proposalId = deterministicId("authorization", {
      action: input.action,
      continuation: input.continuation,
      generation: input.expectedGeneration,
      permissions,
      resource: input.resource,
      revision: input.expectedRevision,
    });
    const result = yield* request("authorize", {
      operation: "authorize",
      payload: {
        action: input.action,
        continuation: input.continuation,
        expectedGeneration: input.expectedGeneration,
        expectedRevision: input.expectedRevision,
        permissions,
        proposalId,
        resource: input.resource,
      },
    });
    if (result.kind !== "authorized") {
      return yield* invalidAttachedResult("authorize", "authorized", result.kind);
    }
    yield* validateSnapshot(result.snapshot, "authorize");
    yield* requireState(result.snapshot, input);
    return {
      authorizationId: result.authorizationId,
      document: cloneShapeDocument(result.snapshot.document),
      revision: result.snapshot.revision,
      sessionGeneration: result.snapshot.generation,
    };
  });

  const preview = Effect.fn("AttachedAgent.previewCommand")(function* (input: unknown) {
    const decoded = yield* decodeInput(
      PreviewCommandInput,
      "preview_command input is malformed",
      input,
    );
    const commandId =
      decoded.commandId ??
      deterministicId("agent-command", {
        command: decoded.command,
        generation: decoded.expectedGeneration,
        revision: decoded.expectedRevision,
      });
    const proposalId = deterministicId("preview", {
      command: decoded.command,
      commandId,
      generation: decoded.expectedGeneration,
      revision: decoded.expectedRevision,
    });
    const response = yield* request("previewCommand", {
      operation: "preview",
      payload: {
        command: decoded.command,
        commandId,
        expectedGeneration: decoded.expectedGeneration,
        expectedRevision: decoded.expectedRevision,
        proposalId,
      },
    });
    if (response.kind !== "preview") {
      return yield* invalidAttachedResult("previewCommand", "preview", response.kind);
    }
    yield* requireState(response.context, decoded);
    const workspace = response.context;
    const result = yield* decodeAttachedCoreResult(response.result, "previewCommand");
    yield* validatePreviewBase(result, decoded.command, decoded.expectedRevision);

    if (result.status !== "committed") {
      const outcomeRevision = documentRevision(result.after);
      if (outcomeRevision !== decoded.expectedRevision) {
        return yield* previewMismatch(
          decoded.expectedRevision,
          outcomeRevision,
          `${result.status} preview changed the document`,
        );
      }
      return previewWithoutCommit(
        {
          before: result.before,
          diagnostics: result.diagnostics,
          message: coreResultMessage(result),
          solverRecords: result.solverRecords ?? [],
          status: result.status,
        },
        { ...workspace, selection: workspaceSelection(workspace) },
        commandId,
      );
    }

    const predictedRevision = documentRevision(result.after);
    const evidenceDigest = previewEvidenceDigest(result);
    const payload = PreviewTokenPayload.make({
      baseGeneration: decoded.expectedGeneration,
      baseRevision: decoded.expectedRevision,
      command: decoded.command,
      commandId,
      evidenceDigest,
      expiresAt: now() + previewTtlMs,
      idSerialInitial: response.idSerialInitial,
      predictedRevision,
      proposalId,
      protocolVersion: 1,
    });
    const previewToken = tokenSigner.encode(payload);
    if (Buffer.byteLength(previewToken, "utf8") > maximumPreviewTokenBytes) {
      yield* cancelPreview(gateway, proposalId);
      return yield* Effect.fail(
        AgentPermissionError.make({
          message: "Preview command exceeds the maximum signed-token size",
          operation: "previewCommand",
        }),
      );
    }
    const selection = reconcileSelection(
      result.after,
      result.selection ?? workspaceSelection(workspace),
    );

    return {
      baseGeneration: decoded.expectedGeneration,
      baseRevision: decoded.expectedRevision,
      changes: deriveAgentChangeSet(result.before, result.after),
      commandId,
      diagnostics: result.diagnostics,
      evidenceDigest,
      message: coreResultMessage(result),
      predictedGeneration: decoded.expectedGeneration + 1,
      predictedRevision,
      previewToken,
      producedSelection: result.selection ?? null,
      selection,
      ...agentMutationFeedback(result.before, result.after, result.diagnostics),
      solverRecords: result.solverRecords ?? [],
      status: attachedStatus.committedPreview,
      transactions: [cloneCoreTransaction(result.transaction)],
      events: [],
    };
  });

  const commit = Effect.fn("AttachedAgent.commitPreview")(function* (input: unknown) {
    const decoded = yield* decodeInput(
      CommitPreviewInput,
      "commit_preview input is malformed",
      input,
    );
    if (Buffer.byteLength(decoded.previewToken, "utf8") > maximumPreviewTokenBytes) {
      return yield* Effect.fail(
        AgentPreviewTokenError.make({
          message: "Preview token exceeds the maximum supported size",
        }),
      );
    }
    const payload = yield* tokenSigner.decode(decoded.previewToken);
    if (
      decoded.expectedRevision !== payload.baseRevision ||
      decoded.expectedGeneration !== payload.baseGeneration
    ) {
      return yield* Effect.fail(
        AgentPreviewTokenError.make({
          message: "Commit state does not match the signed preview base state",
        }),
      );
    }
    if (!payload.proposalId) {
      return yield* Effect.fail(
        AgentPreviewTokenError.make({
          message: "Attached preview token does not identify its proposal",
        }),
      );
    }

    const response = yield* request("commitPreview", {
      operation: "commit",
      payload: {
        command: payload.command,
        commandId: payload.commandId,
        evidenceDigest: payload.evidenceDigest,
        expectedGeneration: payload.baseGeneration,
        expectedRevision: payload.baseRevision,
        idSerialInitial: payload.idSerialInitial,
        predictedRevision: payload.predictedRevision,
        proposalId: payload.proposalId,
      },
    });
    if (response.kind !== "commit") {
      return yield* invalidAttachedResult("commitPreview", "commit", response.kind);
    }
    const result = yield* decodeAttachedCoreResult(response.result, "commitPreview");
    if (result.status !== "committed") {
      return yield* previewMismatch(
        payload.predictedRevision,
        documentRevision(result.after),
        `Preview rerun returned ${result.status} instead of committed`,
      );
    }
    yield* validatePreviewBase(result, payload.command, payload.baseRevision);
    const actualRevision = documentRevision(result.after);
    if (actualRevision !== payload.predictedRevision) {
      return yield* previewMismatch(
        payload.predictedRevision,
        actualRevision,
        "Preview rerun produced a different document revision",
      );
    }
    const actualEvidenceDigest = previewEvidenceDigest(result);
    if (actualEvidenceDigest !== payload.evidenceDigest) {
      return yield* Effect.fail(
        AgentPreviewMismatchError.make({
          actualEvidenceDigest,
          actualRevision,
          message: "Preview rerun produced different transaction, selection, or message evidence",
          predictedEvidenceDigest: payload.evidenceDigest,
          predictedRevision: payload.predictedRevision,
        }),
      );
    }
    yield* validateSnapshot(response.snapshot, "commitPreview");
    if (
      response.generation !== response.snapshot.generation ||
      response.generation !== payload.baseGeneration + 1 ||
      response.snapshot.revision !== actualRevision ||
      documentRevision(response.snapshot.document) !== actualRevision
    ) {
      return yield* previewMismatch(
        payload.predictedRevision,
        response.snapshot.revision,
        "Committed Studio snapshot does not match the preview result",
      );
    }

    return {
      changes: deriveAgentChangeSet(result.before, result.after),
      commandId: payload.commandId,
      diagnostics: result.diagnostics,
      evidenceDigest: actualEvidenceDigest,
      message: coreResultMessage(result),
      producedSelection: result.selection ?? null,
      revision: actualRevision,
      selection: workspaceSelection(response.snapshot),
      sessionGeneration: response.snapshot.generation,
      ...agentMutationFeedback(result.before, result.after, result.diagnostics),
      solverRecords: result.solverRecords ?? [],
      status: attachedStatus.committed,
      transactions: [cloneCoreTransaction(result.transaction)],
      events: [],
    };
  });

  const history = Effect.fn("AttachedAgent.history")(function* (
    operation: "redo" | "undo",
    input: unknown,
  ) {
    const decoded = yield* decodeInput(RevisionInput, `${operation} input is malformed`, input);
    const response = yield* request(operation, {
      operation,
      payload: {
        expectedGeneration: decoded.expectedGeneration,
        expectedRevision: decoded.expectedRevision,
        proposalId: deterministicId(operation, {
          expectedGeneration: decoded.expectedGeneration,
          expectedRevision: decoded.expectedRevision,
        }),
      },
    });
    if (response.kind !== "history") {
      return yield* invalidAttachedResult(operation, "history", response.kind);
    }
    yield* validateSnapshot(response.snapshot, operation);
    if (response.transactions.length === 0) {
      return {
        revision: response.snapshot.revision,
        sessionGeneration: response.snapshot.generation,
        status: attachedStatus.noOp,
      };
    }
    const transactions = response.transactions.map(cloneCoreTransaction);
    const after = response.snapshot.document;
    const before = yield* Effect.try({
      try: () =>
        (operation === "undo" ? transactions : [...transactions].reverse()).reduce(
          (document, transaction) =>
            applyCoreTransaction(document, transaction, operation === "undo" ? "redo" : "undo"),
          after,
        ),
      catch: () =>
        AgentInputError.make({
          message: `Studio returned an invalid ${operation} transaction`,
        }),
    });
    return {
      changes: deriveAgentChangeSet(before, after),
      ...agentMutationFeedback(before, after, []),
      revision: response.snapshot.revision,
      selection: workspaceSelection(response.snapshot),
      sessionGeneration: response.snapshot.generation,
      status: attachedStatus.committed,
      transactions,
      events: [],
    };
  });

  const setSelection = Effect.fn("AttachedAgent.setSelection")(function* (input: unknown) {
    const decoded = yield* decodeInput(
      SetSelectionInput,
      "set_selection input is malformed",
      input,
    );
    const response = yield* request("setSelection", {
      operation: "setSelection",
      payload: {
        expectedGeneration: decoded.expectedGeneration,
        expectedRevision: decoded.expectedRevision,
        proposalId: deterministicId("selection", {
          expectedGeneration: decoded.expectedGeneration,
          expectedRevision: decoded.expectedRevision,
          selection: decoded.selection,
        }),
        selection: decoded.selection,
      },
    });
    if (response.kind !== "selection") {
      return yield* invalidAttachedResult("setSelection", "selection", response.kind);
    }
    return {
      revision: response.revision,
      selection: response.selection,
      sessionGeneration: response.generation,
    };
  });

  const render = Effect.fn("AttachedAgent.renderView")(function* (input: unknown) {
    const decoded = yield* decodeInput(RenderViewInput, "render_view input is malformed", input);
    if (!decoded.previewToken) {
      const workspace = yield* snapshot("renderView");
      const rendered = yield* renderDocument(workspace.document, {
        selection: workspaceSelection(workspace),
        width: decoded.width,
      });
      return {
        ...rendered,
        sessionGeneration: workspace.generation,
      };
    }
    if (Buffer.byteLength(decoded.previewToken, "utf8") > maximumPreviewTokenBytes) {
      return yield* Effect.fail(
        AgentPreviewTokenError.make({
          message: "Preview token exceeds the maximum supported size",
        }),
      );
    }
    const payload = yield* tokenSigner.decode(decoded.previewToken);
    if (!payload.proposalId) {
      return yield* Effect.fail(
        AgentPreviewTokenError.make({
          message: "Attached preview token does not identify its proposal",
        }),
      );
    }
    const response = yield* request("renderPreview", {
      operation: "preview",
      payload: {
        command: payload.command,
        commandId: payload.commandId,
        expectedGeneration: payload.baseGeneration,
        expectedRevision: payload.baseRevision,
        proposalId: payload.proposalId,
      },
    });
    if (response.kind !== "preview") {
      return yield* invalidAttachedResult("renderPreview", "preview", response.kind);
    }
    yield* requireState(response.context, {
      expectedGeneration: payload.baseGeneration,
      expectedRevision: payload.baseRevision,
    });
    if (response.idSerialInitial !== payload.idSerialInitial) {
      return yield* previewMismatch(
        payload.predictedRevision,
        documentRevision(response.result.after),
        "Preview render rerun used a different identifier sequence",
      );
    }
    const result = yield* decodeAttachedCoreResult(response.result, "renderPreview");
    if (result.status !== "committed") {
      return yield* previewMismatch(
        payload.predictedRevision,
        documentRevision(result.after),
        `Preview render rerun returned ${result.status}`,
      );
    }
    yield* validatePreviewBase(result, payload.command, payload.baseRevision);
    const actualRevision = documentRevision(result.after);
    if (actualRevision !== payload.predictedRevision) {
      return yield* previewMismatch(
        payload.predictedRevision,
        actualRevision,
        "Preview render rerun did not match the predicted revision",
      );
    }
    const actualEvidenceDigest = previewEvidenceDigest(result);
    if (actualEvidenceDigest !== payload.evidenceDigest) {
      return yield* Effect.fail(
        AgentPreviewMismatchError.make({
          actualEvidenceDigest,
          actualRevision,
          message:
            "Preview render rerun produced different transaction, selection, or message evidence",
          predictedEvidenceDigest: payload.evidenceDigest,
          predictedRevision: payload.predictedRevision,
        }),
      );
    }
    const rendered = yield* renderDocument(result.after, {
      preview: {
        before: result.before,
        changes: deriveAgentChangeSet(result.before, result.after),
      },
      selection: reconcileSelection(
        result.after,
        result.selection ?? workspaceSelection(response.context),
      ),
      width: decoded.width,
    });
    return {
      ...rendered,
      evidenceDigest: actualEvidenceDigest,
      sessionGeneration: response.context.generation,
    };
  });

  const replaceDocument = Effect.fn("AttachedAgent.replaceDocument")(function* (input: {
    readonly authorizationId?: string;
    readonly document: ShapeDocument;
    readonly expectedGeneration: number;
    readonly expectedRevision: string;
    readonly resource?: string;
    readonly undoable?: boolean;
  }) {
    if (input.undoable) {
      return yield* Effect.fail(
        AgentInputError.make({
          message:
            "import_svg is unavailable in attached mode until the Studio supports undoable imports",
        }),
      );
    }
    if (!input.authorizationId || !input.resource) {
      return yield* Effect.fail(
        AgentPermissionError.make({
          message: "Attached project replacement requires an exact Studio authorization",
          operation: "openProject",
        }),
      );
    }
    const response = yield* request("openProject", {
      operation: "replaceDocument",
      payload: {
        authorizationId: input.authorizationId,
        document: input.document,
        expectedGeneration: input.expectedGeneration,
        expectedRevision: input.expectedRevision,
        resource: input.resource,
        source: "openProject",
      },
    });
    if (response.kind !== "replaced") {
      return yield* invalidAttachedResult("openProject", "replaced", response.kind);
    }
    yield* validateSnapshot(response.snapshot, "openProject");
    return workspaceOverview(response.snapshot);
  });

  const markSavedRevision = Effect.fn("AttachedAgent.markSavedRevision")(function* (
    savedRevision: string,
    authorization?: {
      readonly authorizationId: string;
      readonly expectedGeneration: number;
      readonly resource: string;
    },
  ) {
    if (!authorization) {
      return yield* Effect.fail(
        AgentPermissionError.make({
          message: "Attached save confirmation requires an exact Studio authorization",
          operation: "markSavedRevision",
        }),
      );
    }
    const workspace = yield* snapshot("markSavedRevision");
    const projectJson = yield* Effect.try({
      try: () => serializeShapeDocument(workspace.document),
      catch: () =>
        AgentInputError.make({
          message: "Current Studio document cannot be serialized",
        }),
    });
    const response = yield* request("markSavedRevision", {
      operation: "markSaved",
      payload: {
        authorizationId: authorization.authorizationId,
        expectedGeneration: authorization.expectedGeneration,
        expectedRevision: savedRevision,
        projectJson,
        resource: authorization.resource,
        savedRevision,
      },
    });
    if (response.kind !== "saved") {
      return yield* invalidAttachedResult("markSavedRevision", "saved", response.kind);
    }
    yield* validateSnapshot(response.snapshot, "markSavedRevision");
    return workspaceOverview(response.snapshot);
  });

  const captureState = Effect.fn("AttachedAgent.captureState")(function* (input: {
    readonly expectedGeneration: number;
    readonly expectedRevision: string;
  }) {
    const workspace = yield* snapshot("captureState");
    yield* requireState(workspace, input);
    return {
      document: cloneShapeDocument(workspace.document),
      revision: workspace.revision,
      sessionGeneration: workspace.generation,
    };
  });

  const applyBatch = Effect.fn("AttachedAgent.applyBatch")(function* (input: unknown) {
    if (commandRequestLimitViolation(input))
      return yield* AgentPermissionError.make({
        message: "Batch exceeds the maximum supported input size",
        operation: "applyBatch",
      });
    const decoded = yield* decodeInput(ApplyBatchInput, "apply_batch input is malformed", input);
    const current = yield* snapshot("applyBatch");
    yield* requireState(current, decoded);
    const response = yield* request("applyBatch", {
      operation: "applyStep",
      payload: {
        expectedGeneration: decoded.expectedGeneration,
        expectedRevision: decoded.expectedRevision,
        step: {
          kind: "batch",
          commands: decoded.commands,
          ...(decoded.label === undefined ? {} : { label: decoded.label }),
        },
      },
    });
    if (response.kind !== "step")
      return yield* invalidAttachedResult("applyBatch", "step", response.kind);
    yield* validateSnapshot(response.snapshot, "applyBatch");
    return {
      status: attachedStatus.committed,
      revision: response.snapshot.revision,
      sessionGeneration: response.snapshot.generation,
      label: response.label,
      events: response.events ?? [],
      ...batchObjectChanges(current.document, response.snapshot.document, response.transactions),
      solve: batchSolveSummary(response.snapshot.document),
    };
  });
  const applyExact = Effect.fn("AttachedAgent.applyExact")(function* (input: unknown) {
    const decoded = yield* decodeInput(ApplyExactInput, "apply_exact input is malformed", input);
    const current = yield* snapshot("applyExact");
    yield* requireState(current, decoded);
    const response = yield* request("applyExact", {
      operation: "applyStep",
      payload: {
        expectedGeneration: decoded.expectedGeneration,
        expectedRevision: decoded.expectedRevision,
        step: { kind: "exact", ids: decoded.ids },
      },
    });
    if (response.kind !== "step")
      return yield* invalidAttachedResult("applyExact", "step", response.kind);
    yield* validateSnapshot(response.snapshot, "applyExact");
    if (!response.applied || !response.skipped || response.largestChange === undefined)
      return yield* AgentInputError.make({
        message: "Studio returned incomplete apply_exact evidence",
      });
    return {
      status: attachedStatus.committed,
      revision: response.snapshot.revision,
      sessionGeneration: response.snapshot.generation,
      applied: response.applied,
      skipped: response.skipped,
      solve: batchSolveSummary(response.snapshot.document),
    };
  });

  return {
    applyExact,
    applyBatch,
    authorize,
    captureState,
    commit,
    currentDocument: () =>
      snapshot("currentDocument").pipe(
        Effect.map((workspace) => cloneShapeDocument(workspace.document)),
      ),
    inspect: () => snapshot("inspectWorkspace").pipe(Effect.map(workspaceOverview)),
    inspectObjects: (input: unknown) =>
      decodeInput(InspectObjectsInput, "inspect_objects input is malformed", input).pipe(
        Effect.flatMap((decoded) =>
          snapshot("inspectObjects").pipe(
            Effect.flatMap((workspace) => inspectObjects(workspace.document, decoded)),
          ),
        ),
      ),
    markSavedRevision,
    preview,
    queryGeometry: (input: unknown) =>
      decodeInput(QueryGeometryInput, "query_geometry input is malformed", input).pipe(
        Effect.flatMap((decoded) =>
          snapshot("queryGeometry").pipe(
            Effect.flatMap((workspace) => queryGeometry(workspace.document, decoded)),
          ),
        ),
      ),
    redo: (input: unknown) => history("redo", input),
    render,
    replaceDocument,
    setSelection,
    undo: (input: unknown) => history("undo", input),
  };
}
