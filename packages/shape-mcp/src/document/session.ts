import { applyProposals, makeExact, proposeExact } from "@lupinum/shape/export";
import { createHash } from "node:crypto";
import { Effect, Schema } from "effect";
import type { CoreCommand, CoreResult, ApplyResult, History } from "@lupinum/shape/commands";
import {
  applyCommands,
  emptyHistory,
  recordStep,
  undoStep,
  redoStep,
} from "@lupinum/shape/commands";
import {
  cloneShapeDocument,
  nextSketchSerial,
  selectionKey,
  type SelectionRef,
  type ShapeDocument,
} from "@lupinum/shape/model";
import { cloneCoreTransaction, strictDecodeOptions } from "@lupinum/shape/schema";
import { deriveAgentChangeSet } from "./changeSet";
import { canonicalJson } from "../evidence/canonicalEvidence";
import { inspectObjects, inspectWorkspace, queryGeometry } from "./inspection";
import { batchSolveSummary, batchObjectChanges } from "./batchSummary";
import { agentMutationFeedback } from "./mutationFeedback";
import {
  ApplyBatchInput,
  ApplyExactInput,
  AgentInputError,
  AgentLimitError,
  AgentObjectNotFoundError,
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
  malformedInput,
  type AgentProtocolError,
} from "../protocol";
import { createPreviewTokenSigner } from "./previewToken";
import { renderDocument } from "./render";
import {
  defaultPreviewTtlMs,
  handleExistsForEntity,
  maximumPreviewTokenBytes,
  previewWithoutCommit,
  reconcileSelection,
  requireState,
  selectionRefExists,
} from "./sessionRules";

import { documentRevision } from "./revision";
import {
  commandNumericLimitViolation,
  commandRequestLimitViolation,
  documentLimitViolation,
  elapsedCommandLimitViolation,
  evidenceLimitViolation,
  measureSynchronousExecution,
} from "./resourceLimits";

const sessionStatus = {
  committed: "committed",
  committedPreview: "committed-preview",
  noOp: "no-op",
} satisfies {
  readonly committed: "committed";
  readonly committedPreview: "committed-preview";
  readonly noOp: "no-op";
};

export type DrawingSession = ReturnType<typeof createDrawingSession>;

export function createDrawingSession(
  initialDocument: ShapeDocument,
  options?: {
    readonly now?: () => number;
    readonly previewSecret?: Uint8Array;
    readonly previewTtlMs?: number;
  },
) {
  const initialViolation = documentLimitViolation(initialDocument);
  if (initialViolation) {
    throw AgentLimitError.make({
      actual: initialViolation.actual,
      limit: initialViolation.limit,
      message: initialViolation.message,
      operation: "createSession",
    });
  }
  let document = cloneShapeDocument(initialDocument);
  let savedRevision = documentRevision(document);
  let selection: readonly SelectionRef[] = [];
  let sessionGeneration = 0;
  let commandSerial = 0;
  let history: History = emptyHistory;
  const now = options?.now ?? Date.now;
  const previewTtlMs = options?.previewTtlMs ?? defaultPreviewTtlMs;
  const tokenSigner = createPreviewTokenSigner({
    now,
    ...(options?.previewSecret ? { secret: options.previewSecret } : {}),
  });

  const state = () => ({
    generation: sessionGeneration,
    revision: documentRevision(document),
  });

  const preview = Effect.fn("Agent.previewCommand")(function* (input: unknown) {
    const decoded = yield* decodePreviewInput(input);
    yield* requireState(state(), decoded);
    const commandId = decoded.commandId ?? nextCommandId();
    const idSerialInitial = nextSketchSerial(document.sketch);
    const baseRevision = documentRevision(document);
    const result = yield* executeAgentCommands(
      document,
      [decoded.command],
      commandId,
      "previewCommand",
    );

    if (result.status !== "committed") {
      const rejected = result.status === "rejected" ? result.result : undefined;
      return previewWithoutCommit(
        {
          ...result,
          diagnostics: rejected?.diagnostics ?? [],
          solverRecords: rejected?.solverRecords ?? [],
        },
        { ...state(), selection },
        commandId,
      );
    }

    const predictedRevision = documentRevision(result.after);
    const evidenceDigest = previewEvidenceDigest(result);
    const payload = PreviewTokenPayload.make({
      baseGeneration: sessionGeneration,
      baseRevision,
      command: decoded.command,
      commandId,
      evidenceDigest,
      expiresAt: now() + previewTtlMs,
      idSerialInitial,
      predictedRevision,
      protocolVersion: 1,
    });
    const previewToken = tokenSigner.encode(payload);
    if (Buffer.byteLength(previewToken, "utf8") > maximumPreviewTokenBytes) {
      return yield* Effect.fail(
        AgentPermissionError.make({
          message: "Preview command exceeds the maximum signed-token size",
          operation: "previewCommand",
        }),
      );
    }

    return {
      baseGeneration: sessionGeneration,
      baseRevision,
      changes: deriveAgentChangeSet(result.before, result.after),
      commandId,
      diagnostics: stepDiagnostics(result),
      evidenceDigest,
      message: resultMessage(result),
      predictedGeneration: sessionGeneration + 1,
      predictedRevision,
      previewToken,
      producedSelection: result.selection ?? null,
      selection: reconcileSelection(result.after, result.selection ?? selection),
      ...agentMutationFeedback(result.before, result.after, stepDiagnostics(result)),
      solverRecords: stepSolverRecords(result),
      status: sessionStatus.committedPreview,
      transactions: result.step.transactions.map(cloneCoreTransaction),
      events: result.events,
    };
  });

  const commit = Effect.fn("Agent.commitPreview")(function* (input: unknown) {
    const decoded = yield* decodeCommitInput(input);
    if (Buffer.byteLength(decoded.previewToken, "utf8") > maximumPreviewTokenBytes) {
      return yield* Effect.fail(
        AgentPreviewTokenError.make({
          message: "Preview token exceeds the maximum supported size",
        }),
      );
    }
    const payload = yield* tokenSigner.decode(decoded.previewToken);
    if (decoded.expectedRevision !== payload.baseRevision) {
      return yield* Effect.fail(
        AgentPreviewTokenError.make({
          message: "Commit revision does not match the preview base revision",
        }),
      );
    }
    if (decoded.expectedGeneration !== payload.baseGeneration) {
      return yield* Effect.fail(
        AgentPreviewTokenError.make({
          message: "Commit generation does not match the preview base generation",
        }),
      );
    }
    yield* requireState(state(), decoded);

    const result = yield* executeAgentCommands(
      document,
      [payload.command],
      payload.commandId,
      "commitPreview",
    );
    if (result.status !== "committed") {
      return yield* Effect.fail(
        AgentPreviewMismatchError.make({
          actualRevision: documentRevision(result.before),
          message: `Preview rerun returned ${result.status} instead of committed`,
          predictedRevision: payload.predictedRevision,
        }),
      );
    }

    const actualRevision = documentRevision(result.after);
    if (actualRevision !== payload.predictedRevision) {
      return yield* Effect.fail(
        AgentPreviewMismatchError.make({
          actualRevision,
          message: "Preview rerun produced a different document revision",
          predictedRevision: payload.predictedRevision,
        }),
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

    document = result.after;
    history = recordStep(history, result.step);
    selection = reconcileSelection(document, result.selection ?? selection);
    sessionGeneration += 1;

    return {
      changes: deriveAgentChangeSet(result.before, result.after),
      commandId: payload.commandId,
      diagnostics: stepDiagnostics(result),
      evidenceDigest: actualEvidenceDigest,
      message: resultMessage(result),
      producedSelection: result.selection ?? null,
      revision: actualRevision,
      selection,
      sessionGeneration,
      ...agentMutationFeedback(result.before, result.after, stepDiagnostics(result)),
      solverRecords: stepSolverRecords(result),
      status: sessionStatus.committed,
      transactions: result.step.transactions.map(cloneCoreTransaction),
      events: result.events,
    };
  });

  const applyBatch = Effect.fn("Agent.applyBatch")(function* (input: unknown) {
    if (commandRequestLimitViolation(input)) {
      return yield* Effect.fail(
        AgentPermissionError.make({
          message: "Batch exceeds the maximum supported input size",
          operation: "applyBatch",
        }),
      );
    }
    const decoded = yield* Schema.decodeUnknownEffect(ApplyBatchInput)(
      input,
      strictDecodeOptions,
    ).pipe(Effect.mapError(malformedInput("apply_batch")));
    yield* requireState(state(), decoded);
    const result = yield* executeAgentCommands(
      document,
      decoded.commands,
      nextCommandId(),
      "applyBatch",
      decoded.label,
    );
    if (result.status !== "committed") {
      return result.status === "rejected"
        ? {
            status: result.status,
            index: result.index,
            message: result.message,
            ...(result.flipped ? { flipped: result.flipped } : {}),
          }
        : { status: result.status, message: result.message };
    }
    const changes = batchObjectChanges(result.before, result.after, result.step.transactions);
    const solve = batchSolveSummary(result.after);
    document = result.after;
    history = recordStep(history, result.step);
    selection = reconcileSelection(document, result.selection ?? selection);
    sessionGeneration += 1;
    return {
      status: sessionStatus.committed,
      revision: documentRevision(document),
      sessionGeneration,
      label: result.step.label,
      events: result.events,
      ...changes,
      solve,
    };
  });

  const applyExact = Effect.fn("Agent.applyExact")(function* (input: unknown) {
    const decoded = yield* Schema.decodeUnknownEffect(ApplyExactInput)(
      input,
      strictDecodeOptions,
    ).pipe(Effect.mapError(malformedInput("apply_exact")));
    yield* requireState(state(), decoded);
    yield* validateDocumentLimits(document, "applyExact");
    const result = yield* Effect.try({
      try: () =>
        decoded.ids === "confident"
          ? makeExact(document, { author: "agent" })
          : applyProposals(document, proposeExact(document), decoded.ids, "agent"),
      catch: () => AgentInputError.make({ message: "Make exact failed" }),
    });
    if (result.status === "committed") {
      yield* validateDocumentLimits(result.after, "applyExact");
      document = result.after;
      history = recordStep(history, result.step);
      selection = reconcileSelection(document, selection);
      sessionGeneration += 1;
    }
    return {
      status: result.status,
      revision: documentRevision(document),
      sessionGeneration,
      applied: result.status === "committed" ? result.applied : [],
      skipped: result.skipped,
      solve: batchSolveSummary(document),
    };
  });

  const undo = Effect.fn("Agent.undo")(function* (input: unknown) {
    const decoded = yield* decodeRevisionInput("undo", input);
    yield* requireState(state(), decoded);
    const changed = undoStep(document, history);
    if (!changed) {
      return {
        revision: documentRevision(document),
        sessionGeneration,
        status: sessionStatus.noOp,
      };
    }
    const before = document;
    document = changed.document;
    history = changed.history;
    selection = reconcileSelection(document, selection);
    sessionGeneration += 1;
    return {
      changes: deriveAgentChangeSet(before, document),
      ...agentMutationFeedback(before, document, []),
      revision: documentRevision(document),
      selection,
      sessionGeneration,
      status: sessionStatus.committed,
      transactions: changed.step.transactions.map(cloneCoreTransaction),
      events: [],
    };
  });

  const redo = Effect.fn("Agent.redo")(function* (input: unknown) {
    const decoded = yield* decodeRevisionInput("redo", input);
    yield* requireState(state(), decoded);
    const changed = redoStep(document, history);
    if (!changed) {
      return {
        revision: documentRevision(document),
        sessionGeneration,
        status: sessionStatus.noOp,
      };
    }
    const before = document;
    document = changed.document;
    history = changed.history;
    selection = reconcileSelection(document, selection);
    sessionGeneration += 1;
    return {
      changes: deriveAgentChangeSet(before, document),
      ...agentMutationFeedback(before, document, []),
      revision: documentRevision(document),
      selection,
      sessionGeneration,
      status: sessionStatus.committed,
      transactions: changed.step.transactions.map(cloneCoreTransaction),
      events: [],
    };
  });

  const render = Effect.fn("Agent.renderView")(function* (input: unknown) {
    const decoded = yield* Schema.decodeUnknownEffect(RenderViewInput)(
      input,
      strictDecodeOptions,
    ).pipe(Effect.mapError(malformedInput("render_view")));
    if (!decoded.previewToken) {
      const rendered = yield* renderDocument(document, {
        selection,
        width: decoded.width,
      });
      return {
        ...rendered,
        sessionGeneration,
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
    yield* requireState(state(), {
      expectedGeneration: payload.baseGeneration,
      expectedRevision: payload.baseRevision,
    });
    const result = yield* executeAgentCommands(
      document,
      [payload.command],
      payload.commandId,
      "renderPreview",
    );
    if (result.status !== "committed") {
      return yield* Effect.fail(
        AgentPreviewMismatchError.make({
          actualRevision: documentRevision(result.before),
          message: `Preview render rerun returned ${result.status}`,
          predictedRevision: payload.predictedRevision,
        }),
      );
    }
    const actualRevision = documentRevision(result.after);
    if (actualRevision !== payload.predictedRevision) {
      return yield* Effect.fail(
        AgentPreviewMismatchError.make({
          actualRevision,
          message: "Preview render rerun did not match the predicted revision",
          predictedRevision: payload.predictedRevision,
        }),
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
      selection: result.selection ?? selection,
      width: decoded.width,
    });
    return {
      ...rendered,
      evidenceDigest: actualEvidenceDigest,
      sessionGeneration,
    };
  });

  const setSelection = Effect.fn("Agent.setSelection")(function* (input: unknown) {
    const decoded = yield* Schema.decodeUnknownEffect(SetSelectionInput)(
      input,
      strictDecodeOptions,
    ).pipe(Effect.mapError(malformedInput("set_selection")));
    yield* requireState(state(), decoded);
    const keys = new Set<string>();
    for (const item of decoded.selection) {
      const key = selectionKey(item);
      if (keys.has(key)) {
        return yield* Effect.fail(
          AgentInputError.make({
            message: `Selection contains duplicate reference ${key}`,
          }),
        );
      }
      keys.add(key);
      if (!selectionRefExists(document, item)) {
        return yield* Effect.fail(
          AgentObjectNotFoundError.make({
            id: selectionRefId(item),
            kind: item.kind,
            message: `Selection ${item.kind} ${selectionRefId(item)} was not found`,
          }),
        );
      }
      if (item.kind === "handle" && !handleExistsForEntity(document, item)) {
        return yield* Effect.fail(
          AgentInputError.make({
            message: `Handle ${item.handle} is unavailable for entity ${item.entityId}`,
          }),
        );
      }
    }
    const nextSelection = [...decoded.selection];
    if (!sameSelection(selection, nextSelection)) {
      selection = nextSelection;
      sessionGeneration += 1;
    }
    return {
      revision: documentRevision(document),
      selection,
      sessionGeneration,
    };
  });

  const replaceDocument = Effect.fn("Agent.openDocument")(function* (input: {
    readonly authorizationId?: string;
    readonly document: ShapeDocument;
    readonly expectedGeneration: number;
    readonly expectedRevision: string;
    readonly resource?: string;
    readonly undoable?: boolean;
  }) {
    yield* requireState(state(), input);
    if (input.undoable) {
      const result = yield* executeAgentCommands(
        document,
        [{ type: "replaceDocument", payload: { document: input.document, label: "Import SVG" } }],
        nextCommandId(),
        "importSvg",
      );
      if (result.status === "committed") {
        document = result.after;
        history = recordStep(history, result.step);
        selection = [];
        sessionGeneration += 1;
      } else if (result.status !== "no-op") {
        return yield* Effect.fail(AgentInputError.make({ message: result.message }));
      }
      return inspect();
    }
    yield* validateDocumentLimits(input.document, "openProject");
    document = cloneShapeDocument(input.document);
    savedRevision = documentRevision(document);
    selection = [];
    history = emptyHistory;
    sessionGeneration += 1;
    return inspect();
  });

  const markSavedRevision = Effect.fn("Agent.markSavedRevision")(
    (
      revision: string,
      _authorization?: {
        readonly authorizationId: string;
        readonly expectedGeneration: number;
        readonly resource: string;
      },
    ) =>
      Effect.sync(() => {
        if (savedRevision !== revision) {
          savedRevision = revision;
          sessionGeneration += 1;
        }
        return inspect();
      }),
  );

  const captureState = Effect.fn("Agent.captureState")(function* (input: {
    readonly expectedGeneration: number;
    readonly expectedRevision: string;
  }) {
    yield* requireState(state(), input);
    return {
      document: cloneShapeDocument(document),
      revision: documentRevision(document),
      sessionGeneration,
    };
  });

  function inspect() {
    return {
      ...inspectWorkspace(document, savedRevision, selection, {
        canRedo: history.redo.length > 0,
        canUndo: history.undo.length > 0,
      }),
      sessionGeneration,
    };
  }

  function nextCommandId() {
    commandSerial += 1;
    return `agent-command-${String(commandSerial).padStart(6, "0")}`;
  }

  return {
    applyBatch,
    applyExact,
    commit,
    captureState,
    currentDocument: () => cloneShapeDocument(document),
    inspect,
    inspectObjects: (input: unknown) =>
      Schema.decodeUnknownEffect(InspectObjectsInput)(input, strictDecodeOptions).pipe(
        Effect.mapError(malformedInput("inspect_objects")),
        Effect.flatMap((decoded) => inspectObjects(document, decoded)),
      ),
    markSavedRevision,
    preview,
    queryGeometry: (input: unknown) =>
      Schema.decodeUnknownEffect(QueryGeometryInput)(input, strictDecodeOptions).pipe(
        Effect.mapError(malformedInput("query_geometry")),
        Effect.flatMap((decoded) => queryGeometry(document, decoded)),
      ),
    redo,
    render,
    replaceDocument,
    setSelection,
    undo,
  };
}

function decodePreviewInput(input: unknown) {
  if (commandRequestLimitViolation(input)) {
    return Effect.fail(
      AgentPermissionError.make({
        message: "Preview command exceeds the maximum supported input size",
        operation: "previewCommand",
      }),
    );
  }
  return Schema.decodeUnknownEffect(PreviewCommandInput)(input, strictDecodeOptions).pipe(
    Effect.mapError(malformedInput("preview_command")),
  );
}

function decodeCommitInput(input: unknown) {
  return Schema.decodeUnknownEffect(CommitPreviewInput)(input, strictDecodeOptions).pipe(
    Effect.mapError(malformedInput("commit_preview")),
  );
}

function decodeRevisionInput(operation: string, input: unknown) {
  return Schema.decodeUnknownEffect(RevisionInput)(input, strictDecodeOptions).pipe(
    Effect.mapError(() =>
      AgentInputError.make({
        message: `${operation} input is malformed`,
      }),
    ),
  );
}

function selectionRefId(item: SelectionRef) {
  switch (item.kind) {
    case "constraint":
      return item.constraintId;
    case "dimension":
      return item.dimensionId;
    case "entity":
    case "handle":
      return item.entityId;
    case "point":
      return item.pointId;
  }
}

function sameSelection(first: readonly SelectionRef[], second: readonly SelectionRef[]) {
  return (
    first.length === second.length &&
    first.every((item, index) => selectionKey(item) === selectionKey(second[index]!))
  );
}

type CommittedStep = Extract<ApplyResult, { readonly status: "committed" }>;

function stepDiagnostics(result: CommittedStep): CoreResult["diagnostics"] {
  return result.results.flatMap((item) => item.diagnostics);
}

function stepSolverRecords(result: CommittedStep): NonNullable<CoreResult["solverRecords"]> {
  return result.results.flatMap((item) => item.solverRecords ?? []);
}

function resultMessage(result: CommittedStep) {
  return result.results.at(-1)?.transaction.label ?? result.step.label;
}

function previewEvidenceDigest(result: CommittedStep) {
  const evidence = {
    message: resultMessage(result),
    selection: result.selection ?? null,
    transactions: result.step.transactions.map(cloneCoreTransaction),
    events: result.events,
  };
  return `sha256:${createHash("sha256").update(canonicalJson(evidence)).digest("hex")}`;
}

const executeAgentCommands = Effect.fn("Agent.executeBoundedCommands")(function* (
  document: ShapeDocument,
  commands: readonly CoreCommand[],
  commandIdPrefix: string,
  operation: string,
  label?: string,
) {
  yield* validateDocumentLimits(document, operation);
  for (const command of commands) {
    const violation = commandNumericLimitViolation(command);
    if (violation) {
      return yield* Effect.fail(AgentLimitError.make({ ...violation, operation }));
    }
  }
  const measured = yield* Effect.sync(() =>
    measureSynchronousExecution(() =>
      applyCommands(document, commands, {
        author: "agent",
        commandIdPrefix,
        ...(label === undefined ? {} : { label }),
      }),
    ),
  );
  const elapsedViolation = elapsedCommandLimitViolation(measured.elapsedMs);
  if (elapsedViolation) {
    return yield* Effect.fail(AgentLimitError.make({ ...elapsedViolation, operation }));
  }
  const result = measured.value;
  if (result.status === "committed") {
    yield* validateDocumentLimits(result.after, operation);
    const violation = evidenceLimitViolation({
      diagnostics: stepDiagnostics(result),
      solverRecords: stepSolverRecords(result),
      transactions: result.step.transactions,
      events: result.events,
    });
    if (violation) return yield* Effect.fail(AgentLimitError.make({ ...violation, operation }));
  }
  return result;
});

function validateDocumentLimits(document: ShapeDocument, operation: string) {
  const violation = documentLimitViolation(document);
  return violation === null
    ? Effect.void
    : Effect.fail(
        AgentLimitError.make({
          actual: violation.actual,
          limit: violation.limit,
          message: violation.message,
          operation,
        }),
      );
}

export type AgentSessionError = AgentProtocolError;
