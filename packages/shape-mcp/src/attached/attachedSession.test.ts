import type { CoreCommand } from "@lupinum/shape/commands";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import {
  applyCommands,
  coreResultMessage,
  executeCommand,
  type CoreResult,
} from "@lupinum/shape/commands";
import {
  cloneShapeDocument,
  createDocument,
  nextSketchSerial,
  serializeShapeDocument,
  type SelectionRef,
  type ShapeDocument,
} from "@lupinum/shape/model";
import {
  SelectionRefSchema,
  cloneCoreTransaction,
  strictDecodeOptions,
  type CoreTransaction,
} from "@lupinum/shape/schema";
import { applyCoreTransaction } from "@lupinum/shape/transactions";
import {
  AttachedProtocolVersion,
  type AttachedCoreResult,
  type AttachedResult,
  type AttachedWorkspaceSnapshot,
} from "./attachedProtocol";
import {
  type AttachedGateway,
  AttachedGatewayError,
  type AttachedGatewayRequest,
} from "./attachedGateway";
import { createAttachedAgentSession } from "./attachedSession";
import { documentRevision } from "../document/revision";
import { createDrawingSession } from "../document/session";
import { makeExact, applyProposals, proposeExact, importSupportedSvg } from "@lupinum/shape/export";
import { createShapeDocument } from "@lupinum/shape/model";

describe("attached agent session", () => {
  it.effect("forwards exact proposal ids and matches drawing exact feedback", () =>
    Effect.gen(function* () {
      const imported = importSupportedSvg(
        '<svg xmlns="http://www.w3.org/2000/svg"><path d="M 10 10 L 60 10.001" fill="none" stroke="#111111"/></svg>',
      );
      if (!imported.ok) throw new Error("Fixture import failed");
      const document = createShapeDocument(imported.sketch, {}, "Near horizontal");
      const ids = proposeExact(document).map((proposal) => proposal.id);
      assert.isAbove(ids.length, 0);
      for (const requestedIds of [ids, "confident"] satisfies (string[] | "confident")[]) {
        const fake = createFakeStudio(document);
        const session = createAttachedAgentSession(fake.gateway);
        const drawing = createDrawingSession(document);
        const input = {
          ids: requestedIds,
          expectedGeneration: 0,
          expectedRevision: documentRevision(document),
        };
        const response = yield* session.applyExact(input);
        assert.deepStrictEqual(response, yield* drawing.applyExact(input));
        assert.strictEqual(fake.calls.filter((call) => call.operation === "applyStep").length, 1);
        assert.deepStrictEqual(
          fake.calls.find((call) => call.operation === "applyStep"),
          {
            operation: "applyStep",
            payload: {
              expectedGeneration: 0,
              expectedRevision: input.expectedRevision,
              step: { kind: "exact", ids: requestedIds },
            },
          },
        );
      }
    }),
  );

  it.effect(
    "sends one atomic batch request, matches drawing feedback, and reports every undo transaction",
    () =>
      Effect.gen(function* () {
        const document = createDocument({ title: "Batch" });
        const fake = createFakeStudio(document);
        const session = createAttachedAgentSession(fake.gateway);
        const drawing = createDrawingSession(document);
        const input = {
          commands: [
            lineCommand(),
            { type: "renameDocument" as const, payload: { title: "Done" } },
          ],
          label: "Line and title",
          expectedGeneration: 0,
          expectedRevision: documentRevision(document),
        };
        const response = yield* session.applyBatch(input);
        assert.deepStrictEqual(response, yield* drawing.applyBatch(input));
        assert.strictEqual(fake.calls.filter((call) => call.operation === "applyStep").length, 1);
        assert.strictEqual(
          fake.calls.some((call) => call.operation === "preview" || call.operation === "commit"),
          false,
        );
        assert.deepStrictEqual(
          fake.calls.find((call) => call.operation === "applyStep"),
          {
            operation: "applyStep",
            payload: {
              expectedGeneration: 0,
              expectedRevision: input.expectedRevision,
              step: { kind: "batch", commands: input.commands, label: "Line and title" },
            },
          },
        );
        const current = yield* session.inspect();
        const undone = yield* session.undo({
          expectedGeneration: current.sessionGeneration,
          expectedRevision: current.revision,
        });
        assert.strictEqual(undone.status, "committed");
        if (undone.status !== "committed") throw new Error("Expected undo");
        assert.strictEqual(undone.transactions.length, 2);
        assert.deepStrictEqual(yield* session.currentDocument(), document);
        const restored = yield* session.inspect();
        const redone = yield* session.redo({
          expectedGeneration: restored.sessionGeneration,
          expectedRevision: restored.revision,
        });
        assert.strictEqual(redone.status, "committed");
        if (redone.status !== "committed") throw new Error("Expected redo");
        assert.deepStrictEqual(redone.transactions, undone.transactions);
        assert.strictEqual((yield* session.currentDocument()).title, "Done");
      }),
  );

  it.effect("previews and commits entirely through authoritative Studio requests", () =>
    Effect.gen(function* () {
      const fake = createFakeStudio(createDocument({ title: "Attached authority" }));
      const session = createAttachedAgentSession(fake.gateway, {
        previewSecret: new Uint8Array(32).fill(31),
      });
      const initial = yield* session.inspect();
      assert.strictEqual(initial.counts.entities, 0);
      assert.strictEqual(Reflect.get(initial, "activeTool"), "select");
      assert.deepStrictEqual(Reflect.get(initial, "viewport"), {
        version: 0,
        visibleBounds: { maxX: 100, maxY: 100, minX: -100, minY: -100 },
        zoom: 1,
      });
      const captured = yield* session.captureState({
        expectedGeneration: initial.sessionGeneration,
        expectedRevision: initial.revision,
      });
      assert.strictEqual(captured.document.title, "Attached authority");

      const preview = yield* session.preview({
        command: lineCommand(),
        expectedGeneration: initial.sessionGeneration,
        expectedRevision: initial.revision,
      });
      if (preview.status !== "committed-preview") {
        return assert.fail(`Expected committed preview, received ${preview.status}`);
      }
      assert.deepStrictEqual(preview.changes.entities.created.map(String), ["e1"]);
      assert.strictEqual((yield* session.currentDocument()).sketch.entities.length, 0);

      const committed = yield* session.commit({
        expectedGeneration: preview.baseGeneration,
        expectedRevision: preview.baseRevision,
        previewToken: preview.previewToken,
      });
      assert.strictEqual(committed.revision, preview.predictedRevision);
      assert.strictEqual(committed.evidenceDigest, preview.evidenceDigest);
      assert.strictEqual((yield* session.currentDocument()).sketch.entities.length, 1);
      const objects = yield* session.inspectObjects({ limit: 1 });
      assert.strictEqual(objects.total, 1);
      const entity = yield* session.queryGeometry({
        query: { entityId: "e1", kind: "entity" },
      });
      assert.strictEqual(entity.kind, "entity");
      assert.deepStrictEqual(
        fake.calls.map((request) => request.operation),
        [
          "snapshot",
          "snapshot",
          "preview",
          "snapshot",
          "commit",
          "snapshot",
          "snapshot",
          "snapshot",
        ],
      );
    }),
  );

  it.effect("returns no-op and rejected previews as structured successes", () =>
    Effect.gen(function* () {
      const noOpFake = createFakeStudio(createDocument({ title: "Same" }));
      const noOpSession = createAttachedAgentSession(noOpFake.gateway, {
        previewSecret: new Uint8Array(32).fill(32),
      });
      const noOpState = yield* noOpSession.inspect();
      const noOp = yield* noOpSession.preview({
        command: { type: "renameDocument", payload: { title: "Same" } },
        expectedGeneration: noOpState.sessionGeneration,
        expectedRevision: noOpState.revision,
      });
      assert.strictEqual(noOp.status, "no-op");
      assert.isAbove(noOp.message.length, 0);
      assert.strictEqual(noOp.predictedRevision, noOpState.revision);

      const rejectedFake = createFakeStudio(createDocument(), {
        rejectPreview: true,
      });
      const rejectedSession = createAttachedAgentSession(rejectedFake.gateway, {
        previewSecret: new Uint8Array(32).fill(33),
      });
      const rejectedState = yield* rejectedSession.inspect();
      const rejected = yield* rejectedSession.preview({
        command: lineCommand(),
        expectedGeneration: rejectedState.sessionGeneration,
        expectedRevision: rejectedState.revision,
      });
      assert.strictEqual(rejected.status, "rejected");
      assert.strictEqual(rejected.message, "Studio rejected the command");
      assert.deepStrictEqual(rejected.transactions, []);
    }),
  );

  it.effect("uses a deterministic exact proposal for approval retries", () =>
    Effect.gen(function* () {
      let authorizationAttempts = 0;
      const fake = createFakeStudio(createDocument(), {
        failure: (request) => {
          if (request.operation !== "authorize") return undefined;
          authorizationAttempts += 1;
          return authorizationAttempts === 1
            ? AttachedGatewayError.make({
                code: "approval-required",
                message: "Approval required",
                proposalId: request.payload.proposalId,
              })
            : undefined;
        },
      });
      const session = createAttachedAgentSession(fake.gateway, {
        previewSecret: new Uint8Array(32).fill(34),
      });
      const error = yield* Effect.flip(
        session.authorize({
          action: "save_project",
          continuation: "markSaved",
          expectedGeneration: 0,
          expectedRevision: documentRevision(createDocument()),
          permissions: ["write", "file"],
          resource: "project.lupinum",
        }),
      );
      if (error._tag !== "AgentPermissionError") {
        return assert.fail(`Expected AgentPermissionError, received ${error._tag}`);
      }
      assert.isString(error.proposalId);

      const authorized = yield* session.authorize({
        action: "save_project",
        continuation: "markSaved",
        expectedGeneration: 0,
        expectedRevision: documentRevision(createDocument()),
        permissions: ["file", "write"],
        resource: "project.lupinum",
      });
      assert.isString(authorized.authorizationId);
      assert.strictEqual(authorized.sessionGeneration, 0);
      assert.strictEqual(authorized.revision, documentRevision(authorized.document));
      const proposalIds = fake.calls.flatMap((request) =>
        request.operation === "authorize" ? [request.payload.proposalId] : [],
      );
      assert.deepStrictEqual(
        fake.calls.map((request) => request.operation),
        ["authorize", "authorize"],
      );
      assert.strictEqual(proposalIds.length, 2);
      assert.strictEqual(proposalIds[0], proposalIds[1]);
      assert.strictEqual(error.proposalId, proposalIds[0]);
    }),
  );

  it.effect("maps structured stale generation and revision errors", () =>
    Effect.gen(function* () {
      const initial = createDocument();
      const initialRevision = documentRevision(initial);
      const staleGeneration = createFakeStudio(initial, {
        failure: (request) =>
          request.operation === "preview"
            ? AttachedGatewayError.make({
                actualGeneration: 4,
                code: "stale-generation",
                expectedGeneration: request.payload.expectedGeneration,
                message: "Generation changed",
              })
            : undefined,
      });
      const generationSession = createAttachedAgentSession(staleGeneration.gateway, {
        previewSecret: new Uint8Array(32).fill(35),
      });
      const generationError = yield* Effect.flip(
        generationSession.preview({
          command: lineCommand(),
          expectedGeneration: 0,
          expectedRevision: initialRevision,
        }),
      );
      if (generationError._tag !== "AgentStaleGenerationError") {
        return assert.fail(`Expected AgentStaleGenerationError, received ${generationError._tag}`);
      }
      assert.strictEqual(generationError.actualGeneration, 4);
      assert.strictEqual(generationError.expectedGeneration, 0);

      const staleRevision = createFakeStudio(initial, {
        failure: (request) =>
          request.operation === "setSelection"
            ? AttachedGatewayError.make({
                actualRevision: documentRevision(createDocument({ title: "Changed" })),
                code: "stale-revision",
                expectedRevision: request.payload.expectedRevision,
                message: "Revision changed",
              })
            : undefined,
      });
      const revisionSession = createAttachedAgentSession(staleRevision.gateway, {
        previewSecret: new Uint8Array(32).fill(36),
      });
      const revisionError = yield* Effect.flip(
        revisionSession.setSelection({
          expectedGeneration: 0,
          expectedRevision: initialRevision,
          selection: [],
        }),
      );
      if (revisionError._tag !== "AgentStaleRevisionError") {
        return assert.fail(`Expected AgentStaleRevisionError, received ${revisionError._tag}`);
      }
      assert.strictEqual(revisionError.expectedRevision, initialRevision);
    }),
  );

  it.effect("rejects a post-commit Studio revision mismatch", () =>
    Effect.gen(function* () {
      const fake = createFakeStudio(createDocument(), {
        commitRevisionMismatch: true,
      });
      const session = createAttachedAgentSession(fake.gateway, {
        previewSecret: new Uint8Array(32).fill(37),
      });
      const state = yield* session.inspect();
      const preview = yield* session.preview({
        command: lineCommand(),
        expectedGeneration: state.sessionGeneration,
        expectedRevision: state.revision,
      });
      if (preview.status !== "committed-preview") {
        return assert.fail("Expected committed preview");
      }
      const error = yield* Effect.flip(
        session.commit({
          expectedGeneration: preview.baseGeneration,
          expectedRevision: preview.baseRevision,
          previewToken: preview.previewToken,
        }),
      );
      if (error._tag !== "AgentPreviewMismatchError") {
        return assert.fail(`Expected AgentPreviewMismatchError, received ${error._tag}`);
      }
      assert.strictEqual(error.predictedRevision, preview.predictedRevision);
      assert.notStrictEqual(error.actualRevision, preview.predictedRevision);
    }),
  );

  it.effect("renders the authoritative preview document locally", () =>
    Effect.gen(function* () {
      const fake = createFakeStudio(createDocument());
      const session = createAttachedAgentSession(fake.gateway, {
        previewSecret: new Uint8Array(32).fill(38),
      });
      const state = yield* session.inspect();
      const preview = yield* session.preview({
        command: lineCommand(),
        expectedGeneration: state.sessionGeneration,
        expectedRevision: state.revision,
      });
      if (preview.status !== "committed-preview") {
        return assert.fail("Expected committed preview");
      }

      const rendered = yield* session.render({
        previewToken: preview.previewToken,
        width: 320,
      });
      assert.strictEqual(rendered.width, 320);
      assert.deepStrictEqual(rendered.preview?.changedEntityIds.map(String), ["e1"]);
      assert.include(rendered.svg, 'data-layer="preview-after"');
      assert.isAbove(rendered.pngBase64.length, 100);
      assert.strictEqual(fake.calls.filter((request) => request.operation === "preview").length, 2);
    }),
  );

  it.effect("forwards selection, history, replacement, and saved revision operations", () =>
    Effect.gen(function* () {
      const fake = createFakeStudio(createDocument());
      const session = createAttachedAgentSession(fake.gateway, {
        previewSecret: new Uint8Array(32).fill(39),
      });
      const initial = yield* session.inspect();
      const preview = yield* session.preview({
        command: lineCommand(),
        expectedGeneration: initial.sessionGeneration,
        expectedRevision: initial.revision,
      });
      if (preview.status !== "committed-preview") {
        return assert.fail("Expected committed preview");
      }
      const committed = yield* session.commit({
        expectedGeneration: preview.baseGeneration,
        expectedRevision: preview.baseRevision,
        previewToken: preview.previewToken,
      });
      const selection = selectionRef({
        entityId: "e1",
        kind: "entity",
      });
      const selected = yield* session.setSelection({
        expectedGeneration: committed.sessionGeneration,
        expectedRevision: committed.revision,
        selection: [selection],
      });
      assert.deepStrictEqual(selected.selection, [selection]);

      const undone = yield* session.undo({
        expectedGeneration: selected.sessionGeneration,
        expectedRevision: selected.revision,
      });
      assert.strictEqual(undone.status, "committed");
      const redone = yield* session.redo({
        expectedGeneration: undone.sessionGeneration,
        expectedRevision: undone.revision,
      });
      assert.strictEqual(redone.status, "committed");

      const replacement = createDocument({ title: "Opened project" });
      const openAuthorization = yield* session.authorize({
        action: "Open a project in the paired Studio",
        continuation: "replaceDocument",
        expectedGeneration: redone.sessionGeneration,
        expectedRevision: redone.revision,
        permissions: ["file", "importExport", "destructive", "write"],
        resource: "opened.lupinum",
      });
      if (!openAuthorization.authorizationId) {
        return assert.fail("Expected attached authorization ID");
      }
      const replaced = yield* session.replaceDocument({
        authorizationId: openAuthorization.authorizationId,
        document: replacement,
        expectedGeneration: redone.sessionGeneration,
        expectedRevision: redone.revision,
        resource: "opened.lupinum",
      });
      assert.strictEqual(replaced.document.title, "Opened project");
      const saveAuthorization = yield* session.authorize({
        action: "Save a project file",
        continuation: "markSaved",
        expectedGeneration: replaced.sessionGeneration,
        expectedRevision: replaced.revision,
        permissions: ["file", "importExport"],
        resource: "saved.lupinum",
      });
      if (!saveAuthorization.authorizationId) {
        return assert.fail("Expected attached authorization ID");
      }
      const saved = yield* session.markSavedRevision(replaced.revision, {
        authorizationId: saveAuthorization.authorizationId,
        expectedGeneration: saveAuthorization.sessionGeneration,
        resource: "saved.lupinum",
      });
      assert.isFalse(saved.document.dirty);
      assert.deepStrictEqual(
        fake.calls
          .map((request) => request.operation)
          .filter((operation) =>
            ["setSelection", "undo", "redo", "replaceDocument", "markSaved"].includes(operation),
          ),
        ["setSelection", "undo", "redo", "replaceDocument", "markSaved"],
      );
    }),
  );

  it.effect("maps disconnect and timeout failures without retaining a scene", () =>
    Effect.gen(function* () {
      const failureCodes: ReadonlyArray<"disconnected" | "timeout"> = ["disconnected", "timeout"];
      for (const code of failureCodes) {
        const session = createAttachedAgentSession(
          failingGateway(
            AttachedGatewayError.make({
              code,
              message: code === "timeout" ? "Studio request timed out" : "Studio disconnected",
            }),
          ),
          { previewSecret: new Uint8Array(32).fill(40) },
        );
        const error = yield* Effect.flip(session.currentDocument());
        if (error._tag !== "AgentPermissionError") {
          return assert.fail(`Expected AgentPermissionError, received ${error._tag}`);
        }
        assert.strictEqual(error.operation, "currentDocument");
        assert.include(error.message, "Studio");
      }
    }),
  );
});

type FakeStudioOptions = {
  readonly commitRevisionMismatch?: boolean;
  readonly failure?: (request: AttachedGatewayRequest) => AttachedGatewayError | undefined;
  readonly rejectPreview?: boolean;
};

function createFakeStudio(initialDocument: ShapeDocument, options: FakeStudioOptions = {}) {
  let document = cloneShapeDocument(initialDocument);
  let generation = 0;
  let savedRevision = documentRevision(document);
  let selection: readonly SelectionRef[] = [];
  const undoStack: CoreTransaction[][] = [];
  const redoStack: CoreTransaction[][] = [];
  const calls: AttachedGatewayRequest[] = [];

  const snapshot = (): AttachedWorkspaceSnapshot => ({
    activeTool: "select",
    dirty: documentRevision(document) !== savedRevision,
    document: cloneShapeDocument(document),
    draftOwner: null,
    generation,
    history: {
      canRedo: redoStack.length > 0,
      canUndo: undoStack.length > 0,
    },
    paused: false,
    revision: documentRevision(document),
    selection,
    viewport: {
      version: generation,
      visibleBounds: { maxX: 100, maxY: 100, minX: -100, minY: -100 },
      zoom: 1,
    },
  });
  const previewContext = () => ({
    generation,
    revision: documentRevision(document),
    selection,
  });

  const request = (
    requestInput: AttachedGatewayRequest,
  ): Effect.Effect<AttachedResult, AttachedGatewayError> =>
    Effect.suspend((): Effect.Effect<AttachedResult, AttachedGatewayError> => {
      calls.push(requestInput);
      const injectedFailure = options.failure?.(requestInput);
      if (injectedFailure) return Effect.fail(injectedFailure);

      switch (requestInput.operation) {
        case "snapshot":
          return Effect.succeed({
            kind: "snapshot",
            snapshot: snapshot(),
          });
        case "authorize":
          return Effect.succeed({
            authorizationId: requestInput.payload.proposalId,
            kind: "authorized",
            snapshot: snapshot(),
          });
        case "preview": {
          const stale = staleStateError(
            generation,
            documentRevision(document),
            requestInput.payload.expectedGeneration,
            requestInput.payload.expectedRevision,
          );
          if (stale) return Effect.fail(stale);
          const idSerialInitial = nextSketchSerial(document.sketch);
          if (options.rejectPreview) {
            return Effect.succeed({
              context: previewContext(),
              idSerialInitial,
              kind: "preview",
              result: {
                after: cloneShapeDocument(document),
                before: cloneShapeDocument(document),
                command: requestInput.payload.command,
                diagnostics: [],
                message: "Studio rejected the command",
                solverRecords: [],
                status: "rejected",
                transaction: null,
              },
            });
          }
          const result = executeCommand(document, requestInput.payload.command, {
            commandId: requestInput.payload.commandId,
            idSerialInitial,
          });
          return Effect.succeed({
            context: previewContext(),
            idSerialInitial,
            kind: "preview",
            result: attachedCoreResult(result),
          });
        }
        case "applyStep": {
          const stale = staleStateError(
            generation,
            documentRevision(document),
            requestInput.payload.expectedGeneration,
            requestInput.payload.expectedRevision,
          );
          if (stale) return Effect.fail(stale);
          const step = requestInput.payload.step;
          const result =
            step.kind === "batch"
              ? applyCommands(document, step.commands, {
                  author: "agent",
                  label: step.label ?? "Agent batch",
                  commandIdPrefix: "agent",
                })
              : step.ids === "confident"
                ? makeExact(document, { author: "agent" })
                : applyProposals(document, proposeExact(document), step.ids, "agent");
          if (result.status !== "committed")
            return Effect.fail(
              AttachedGatewayError.make({
                code: "invalid-request",
                message: result.status === "no-op" ? "Nothing to change" : result.message,
              }),
            );
          document = result.after;
          undoStack.push(result.step.transactions.map(cloneCoreTransaction));
          redoStack.length = 0;
          generation += 1;
          selection = "selection" in result ? (result.selection ?? selection) : selection;
          return Effect.succeed({
            kind: "step",
            label: result.step.label,
            transactions: result.step.transactions,
            ...("applied" in result
              ? {
                  applied: result.applied,
                  skipped: result.skipped,
                  largestChange: result.largestChange,
                }
              : { events: result.events }),
            generation,
            snapshot: snapshot(),
          });
        }
        case "commit": {
          const stale = staleStateError(
            generation,
            documentRevision(document),
            requestInput.payload.expectedGeneration,
            requestInput.payload.expectedRevision,
          );
          if (stale) return Effect.fail(stale);
          const result = executeCommand(document, requestInput.payload.command, {
            commandId: requestInput.payload.commandId,
            idSerialInitial: requestInput.payload.idSerialInitial,
          });
          if (result.status !== "committed") {
            return Effect.succeed({
              generation,
              kind: "commit",
              result: attachedCoreResult(result),
              snapshot: snapshot(),
            });
          }
          undoStack.push([cloneCoreTransaction(result.transaction)]);
          redoStack.splice(0, redoStack.length);
          selection = result.selection ?? selection;
          generation += 1;
          if (options.commitRevisionMismatch) {
            document = {
              ...cloneShapeDocument(result.after),
              title: `${result.after.title} mismatch`,
            };
            return Effect.succeed({
              generation,
              kind: "commit",
              result: {
                ...attachedCoreResult(result),
                after: cloneShapeDocument(document),
              },
              snapshot: snapshot(),
            });
          }
          document = cloneShapeDocument(result.after);
          return Effect.succeed({
            generation,
            kind: "commit",
            result: attachedCoreResult(result),
            snapshot: snapshot(),
          });
        }
        case "undo":
        case "redo": {
          const stale = staleStateError(
            generation,
            documentRevision(document),
            requestInput.payload.expectedGeneration,
            requestInput.payload.expectedRevision,
          );
          if (stale) return Effect.fail(stale);
          const source = requestInput.operation === "undo" ? undoStack : redoStack;
          const destination = requestInput.operation === "undo" ? redoStack : undoStack;
          const transactions = source.pop() ?? [];
          if (transactions.length > 0) {
            for (const transaction of requestInput.operation === "undo"
              ? [...transactions].reverse()
              : transactions)
              document = applyCoreTransaction(document, transaction, requestInput.operation);
            destination.push(transactions.map(cloneCoreTransaction));
            selection = [];
            generation += 1;
          }
          return Effect.succeed({
            kind: "history",
            snapshot: snapshot(),
            transactions,
          });
        }
        case "setSelection": {
          const stale = staleStateError(
            generation,
            documentRevision(document),
            requestInput.payload.expectedGeneration,
            requestInput.payload.expectedRevision,
          );
          if (stale) return Effect.fail(stale);
          if (JSON.stringify(selection) !== JSON.stringify(requestInput.payload.selection)) {
            selection = requestInput.payload.selection;
            generation += 1;
          }
          return Effect.succeed({
            generation,
            kind: "selection",
            revision: documentRevision(document),
            selection,
          });
        }
        case "replaceDocument": {
          const stale = staleStateError(
            generation,
            documentRevision(document),
            requestInput.payload.expectedGeneration,
            requestInput.payload.expectedRevision,
          );
          if (stale) return Effect.fail(stale);
          document = cloneShapeDocument(requestInput.payload.document);
          savedRevision = documentRevision(document);
          selection = [];
          undoStack.splice(0, undoStack.length);
          redoStack.splice(0, redoStack.length);
          generation += 1;
          return Effect.succeed({
            kind: "replaced",
            snapshot: snapshot(),
          });
        }
        case "markSaved": {
          const currentRevision = documentRevision(document);
          if (requestInput.payload.savedRevision !== currentRevision) {
            return Effect.fail(
              AttachedGatewayError.make({
                actualRevision: currentRevision,
                code: "stale-revision",
                expectedRevision: requestInput.payload.savedRevision,
                message: "Saved snapshot is no longer current",
              }),
            );
          }
          if (requestInput.payload.projectJson !== serializeShapeDocument(document)) {
            return Effect.fail(
              AttachedGatewayError.make({
                code: "invalid-request",
                message: "Saved project JSON does not match the document",
              }),
            );
          }
          if (savedRevision !== currentRevision) {
            savedRevision = currentRevision;
            generation += 1;
          }
          return Effect.succeed({
            kind: "saved",
            snapshot: snapshot(),
          });
        }
        case "cancelPreview":
          return Effect.succeed({
            kind: "canceled",
            snapshot: snapshot(),
          });
      }
    });

  const gateway: AttachedGateway = {
    awaitPairing: Effect.never,
    close: Effect.void,
    descriptor: {
      credential: "x".repeat(43),
      endpoint: "ws://127.0.0.1:1/attached",
      expiresAt: Number.MAX_SAFE_INTEGER,
      protocolVersion: AttachedProtocolVersion,
    },
    request,
  };

  return { calls, gateway };
}

function attachedCoreResult(result: CoreResult): AttachedCoreResult {
  return {
    after: cloneShapeDocument(result.after),
    before: cloneShapeDocument(result.before),
    command: result.command,
    diagnostics: result.diagnostics,
    message: coreResultMessage(result),
    ...(result.status === "committed" && result.selection !== undefined
      ? { selection: result.selection }
      : {}),
    solverRecords: [],
    status: result.status,
    transaction: result.status === "committed" ? cloneCoreTransaction(result.transaction) : null,
  };
}

function staleStateError(
  actualGeneration: number,
  actualRevision: string,
  expectedGeneration: number,
  expectedRevision: string,
) {
  if (actualGeneration !== expectedGeneration) {
    return AttachedGatewayError.make({
      actualGeneration,
      code: "stale-generation",
      expectedGeneration,
      message: "Studio generation changed",
    });
  }
  if (actualRevision !== expectedRevision) {
    return AttachedGatewayError.make({
      actualRevision,
      code: "stale-revision",
      expectedRevision,
      message: "Studio revision changed",
    });
  }
  return undefined;
}

function failingGateway(error: AttachedGatewayError): AttachedGateway {
  return {
    awaitPairing: Effect.never,
    close: Effect.void,
    descriptor: {
      credential: "x".repeat(43),
      endpoint: "ws://127.0.0.1:1/attached",
      expiresAt: Number.MAX_SAFE_INTEGER,
      protocolVersion: AttachedProtocolVersion,
    },
    request: () => Effect.fail(error),
  };
}

function lineCommand(): CoreCommand {
  return {
    type: "createLine",
    payload: {
      construction: false,
      end: { kind: "new", point: { x: 20, y: 0 } },
      start: { kind: "new", point: { x: 0, y: 0 } },
    },
  };
}

function selectionRef(input: unknown) {
  return Schema.decodeUnknownSync(SelectionRefSchema)(input, strictDecodeOptions);
}
