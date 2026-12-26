import { BrowserSocket } from "@effect/platform-browser";
import {
  AttachedPairingDescriptorSchema,
  AttachedProtocolVersion,
  canonicalJson,
  type AttachedPairingDescriptor,
  type AttachedPermissionsSchema,
  type AttachedRequest,
  type AttachedResponse,
  type AttachedResult,
  type AttachedWorkspaceSnapshot,
} from "@lupinum/shape-mcp/attached-protocol";
import { Deferred, Effect, Fiber, Schema, Semaphore } from "effect";
import { executeCommand, type CoreCommand, type CoreResult } from "@lupinum/shape";
import { applyCommands, type Step } from "@lupinum/shape/commands";
import { applyProposals, makeExact, proposeExact } from "@lupinum/shape/export";
import { nextSketchSerial, type SelectionRef, type ShapeDocument } from "@lupinum/shape/model";
import { strictDecodeOptions, type CoreTransaction } from "@lupinum/shape/schema";
import { shallowRef, type Ref } from "vue";
import { runAttachedSocket } from "../agent/attachedTransport";
import {
  AgentRequestError,
  documentRevision,
  previewEvidenceDigest,
  responseError,
  toAttachedCoreResult,
  validSelection,
} from "../agent/agentRequestSupport";
import {
  ensureAttachedCommandInput,
  ensureAttachedCommandResult,
  ensureAttachedDocument,
  ensureAttachedElapsedBudget,
  ensureAttachedEvidence,
} from "../agent/attachedResourceGuard";

type CommittedResult = Extract<CoreResult, { readonly status: "committed" }>;
export type StudioAgentHost = {
  readonly agentPort: {
    document(): ShapeDocument;
    revision(): number;
    preview(command: CoreCommand, commandId: string): CoreResult;
    /** Why this one-command result cannot be committed on its own, or null. */
    refuseCommit(result: CommittedResult): string | null;
    commit(result: CommittedResult, label: string): string | null;
    commitStep(
      before: ShapeDocument,
      after: ShapeDocument,
      step: Step,
      selection?: readonly SelectionRef[],
    ): string | null;
    undoAgent(): { message: string | null; transactions: readonly CoreTransaction[] };
    redoAgent(): { message: string | null; transactions: readonly CoreTransaction[] };
    select(refs: readonly SelectionRef[]): void;
  };
  readonly dirty: Readonly<Ref<boolean>>;
  readonly canUndo: Readonly<Ref<boolean>>;
  readonly canRedo: Readonly<Ref<boolean>>;
  readonly selection: Readonly<Ref<readonly SelectionRef[]>>;
  readonly tool: Readonly<Ref<{ readonly id: string }>>;
};
type BridgeStatus = { state: "idle" | "pairing" | "connected" | "error"; message: string };
type Activity = { label: string; at: number; outcome: "applied" | "refused" };
type Permissions = Schema.Schema.Type<typeof AttachedPermissionsSchema>;
/**
 * Studio applies what the agent does at once; the designer sees it and can undo it. So nothing is
 * "ask". Opening, saving and exporting stay with the designer.
 */
const initialPermissions: Permissions = {
  read: "allow",
  write: "allow",
  selection: "allow",
  destructive: "allow",
  viewport: "deny",
  // Files under the root the agent was started with, such as a reference to compare against.
  file: "allow",
  importExport: "deny",
};
type CommitPayload = Extract<AttachedRequest, { operation: "commit" }>["payload"];

export function createAgentBridge(studio: StudioAgentHost) {
  const port = studio.agentPort;
  const status = shallowRef<BridgeStatus>({ state: "idle", message: "Disconnected" });
  const activity = shallowRef<readonly Activity[]>([]);
  let prepared: CommitPayload | null = null;
  let permissions = initialPermissions;
  let serial = 0;
  let stop: (() => Promise<void>) | null = null;

  function append(label: string, outcome: Activity["outcome"]) {
    activity.value = [...activity.value.slice(-19), { label, at: Date.now(), outcome }];
  }
  function refuse(message: string, code: AgentRequestError["code"] = "invalid-request") {
    return AgentRequestError.make({ code, message });
  }
  function staleGeneration(expectedGeneration: number, message: string) {
    return AgentRequestError.make({
      actualGeneration: port.revision(),
      code: "stale-generation",
      expectedGeneration,
      message,
    });
  }
  const snapshot = Effect.fn("StudioAgent.snapshot")(function* () {
    while (true) {
      const document = port.document();
      const generation = port.revision();
      yield* ensureAttachedDocument(document);
      const revision = yield* documentRevision(document);
      if (generation !== port.revision()) continue;
      return {
        document,
        generation,
        revision,
        activeTool: studio.tool.value.id,
        dirty: studio.dirty.value,
        draftOwner: prepared ? "agent" : null,
        paused: false,
        history: { canUndo: studio.canUndo.value, canRedo: studio.canRedo.value },
        ...(permissions.selection === "allow" ? { selection: [...studio.selection.value] } : {}),
      } satisfies AttachedWorkspaceSnapshot;
    }
  });
  const expectedState = Effect.fn("StudioAgent.expectedState")(function* (
    generation: number,
    revision: string,
  ) {
    const current = yield* snapshot();
    const message = "The designer changed the mark since; preview again";
    if (current.generation !== generation) return yield* staleGeneration(generation, message);
    if (current.revision !== revision)
      return yield* AgentRequestError.make({
        actualRevision: current.revision,
        code: "stale-revision",
        expectedRevision: revision,
        message,
      });
    return current;
  });
  function permit(names: readonly (keyof Permissions)[]) {
    const denied = names.find((name) => permissions[name] !== "allow");
    return denied === undefined
      ? Effect.void
      : Effect.fail(
          refuse(
            `Studio leaves "${denied}" to the designer; ask them to do it`,
            "permission-denied",
          ),
        );
  }
  function deadline(request: AttachedRequest, connectionSerial: number) {
    if (connectionSerial !== serial || status.value.state !== "connected")
      return Effect.fail(refuse("Agent disconnected", "disconnected"));
    return Date.now() < request.deadlineAt
      ? Effect.void
      : Effect.fail(refuse("Attached request deadline expired", "timeout"));
  }
  const operation = Effect.fn("StudioAgent.operation")(function* (
    request: AttachedRequest,
    connectionSerial: number,
  ): Effect.fn.Return<AttachedResult, AgentRequestError> {
    yield* deadline(request, connectionSerial);
    if (request.operation === "snapshot") {
      yield* permit(["read"]);
      return { kind: "snapshot", snapshot: yield* snapshot() };
    }
    if (request.operation === "cancelPreview") {
      if (prepared?.proposalId === request.payload.proposalId) prepared = null;
      return { kind: "canceled", snapshot: yield* snapshot() };
    }
    if (request.operation === "replaceDocument" || request.operation === "markSaved")
      return yield* refuse("Ask the designer to open it in Studio", "permission-denied");
    const current = yield* expectedState(
      request.payload.expectedGeneration,
      request.payload.expectedRevision,
    );
    switch (request.operation) {
      case "authorize":
        if (request.payload.continuation !== "none")
          return yield* refuse("Ask the designer to open it in Studio", "permission-denied");
        yield* permit(request.payload.permissions);
        return {
          kind: "authorized",
          authorizationId: request.payload.proposalId,
          snapshot: current,
        };
      case "preview": {
        yield* permit(["read"]);
        yield* ensureAttachedCommandInput(
          request,
          request.payload.command,
          request.payload.proposalId,
        );
        const start = performance.now();
        const result = port.preview(request.payload.command, request.payload.commandId);
        yield* ensureAttachedElapsedBudget(performance.now() - start, request.payload.proposalId);
        yield* ensureAttachedCommandResult(result, request.payload.proposalId);
        prepared = null;
        const idSerialInitial = nextSketchSerial(current.document.sketch);
        if (result.status === "committed") {
          const problem = port.refuseCommit(result);
          if (problem) return yield* refuse(problem);
          const predictedRevision = yield* documentRevision(result.after);
          const evidenceDigest = yield* previewEvidenceDigest(result);
          yield* expectedState(current.generation, current.revision);
          yield* deadline(request, connectionSerial);
          prepared = { ...request.payload, predictedRevision, evidenceDigest, idSerialInitial };
        }
        return {
          kind: "preview",
          result: yield* toAttachedCoreResult(result),
          idSerialInitial,
          context: {
            generation: current.generation,
            revision: current.revision,
            ...(current.selection ? { selection: current.selection } : {}),
          },
        };
      }
      case "applyStep": {
        yield* permit(["write"]);
        const step = request.payload.step;
        yield* ensureAttachedCommandInput(request, step, request.id);
        const start = performance.now();
        const result =
          step.kind === "batch"
            ? applyCommands(current.document, step.commands, {
                author: "agent",
                label: step.label ?? "Agent batch",
                commandIdPrefix: "agent",
              })
            : step.ids === "confident"
              ? makeExact(current.document, { author: "agent" })
              : applyProposals(current.document, proposeExact(current.document), step.ids, "agent");
        yield* ensureAttachedElapsedBudget(performance.now() - start, request.id);
        if (result.status !== "committed")
          return yield* refuse(result.status === "no-op" ? "Nothing to change" : result.message);
        yield* ensureAttachedDocument(result.after);
        yield* ensureAttachedEvidence({ transactions: result.step.transactions }, request.id);
        if (
          current.document.sketch.entities.some(
            (entity) =>
              !result.after.sketch.entities.some((candidate) => candidate.id === entity.id),
          )
        )
          yield* permit(["destructive"]);
        const actualRevision = yield* documentRevision(result.after);
        yield* expectedState(current.generation, current.revision);
        yield* deadline(request, connectionSerial);
        const message = port.commitStep(
          current.document,
          result.after,
          result.step,
          "selection" in result ? result.selection : undefined,
        );
        if (message) return yield* refuse(message);
        append(result.step.label, "applied");
        prepared = null;
        const generation = port.revision();
        return {
          kind: "step",
          label: result.step.label,
          transactions: result.step.transactions,
          generation,
          snapshot: {
            ...current,
            document: result.after,
            revision: actualRevision,
            generation,
            draftOwner: null,
            history: { canUndo: studio.canUndo.value, canRedo: studio.canRedo.value },
            ...(permissions.selection === "allow"
              ? { selection: [...studio.selection.value] }
              : {}),
          },
          ...("applied" in result
            ? {
                applied: result.applied,
                skipped: result.skipped,
                largestChange: result.largestChange,
              }
            : { events: result.events }),
        };
      }
      case "commit": {
        yield* permit(["write"]);
        yield* ensureAttachedCommandInput(
          request,
          request.payload.command,
          request.payload.proposalId,
        );
        if (!prepared || canonicalJson(prepared) !== canonicalJson(request.payload))
          return yield* refuse("Commit does not exactly match the Studio preview");
        const start = performance.now();
        const result = executeCommand(current.document, request.payload.command, {
          commandId: request.payload.commandId,
          idSerialInitial: request.payload.idSerialInitial,
        });
        yield* ensureAttachedElapsedBudget(performance.now() - start, request.payload.proposalId);
        yield* ensureAttachedCommandResult(result, request.payload.proposalId);
        if (result.status !== "committed")
          return yield* refuse(`Preview rerun returned ${result.status}`);
        const actualRevision = yield* documentRevision(result.after);
        const digest = yield* previewEvidenceDigest(result);
        if (
          actualRevision !== request.payload.predictedRevision ||
          digest !== request.payload.evidenceDigest
        )
          return yield* refuse("Preview rerun evidence no longer matches");
        if (
          result.before.sketch.entities.some(
            (entity) =>
              !result.after.sketch.entities.some((candidate) => candidate.id === entity.id),
          )
        )
          yield* permit(["destructive"]);
        const attached = yield* toAttachedCoreResult(result);
        yield* expectedState(current.generation, current.revision);
        yield* deadline(request, connectionSerial);
        // The adapter guards document identity and mutates synchronously.
        const message = port.commit(result, result.transaction.label);
        if (message) return yield* refuse(message);
        append(result.transaction.label, "applied");
        prepared = null;
        const generation = port.revision();
        return {
          kind: "commit",
          result: attached,
          generation,
          snapshot: {
            ...current,
            document: result.after,
            revision: actualRevision,
            generation,
            draftOwner: null,
            history: { canUndo: studio.canUndo.value, canRedo: studio.canRedo.value },
            ...(permissions.selection === "allow"
              ? { selection: [...studio.selection.value] }
              : {}),
          },
        };
      }
      case "undo":
      case "redo": {
        yield* permit(["write", "destructive"]);
        yield* deadline(request, connectionSerial);
        if (current.generation !== port.revision())
          return yield* staleGeneration(
            current.generation,
            "The designer changed the mark since; ask them to undo",
          );
        const result = request.operation === "undo" ? port.undoAgent() : port.redoAgent();
        if (result.message) return yield* refuse(result.message, "permission-denied");
        prepared = null;
        return { kind: "history", transactions: result.transactions, snapshot: yield* snapshot() };
      }
      case "setSelection":
        yield* permit(["selection"]);
        yield* deadline(request, connectionSerial);
        if (current.generation !== port.revision())
          return yield* staleGeneration(
            current.generation,
            "The designer changed the mark since; preview again",
          );
        if (!validSelection(current.document, request.payload.selection))
          return yield* refuse("Selection contains missing or duplicate references");
        port.select(request.payload.selection);
        return {
          kind: "selection",
          generation: current.generation,
          revision: current.revision,
          selection: [...studio.selection.value],
        };
    }
  });
  const handleRequest = (request: AttachedRequest, connectionSerial: number) =>
    operation(request, connectionSerial).pipe(
      Effect.match({
        onFailure: (error): AttachedResponse => {
          append(error.message, "refused");
          return { type: "response", id: request.id, ok: false, error: responseError(error) };
        },
        onSuccess: (result): AttachedResponse => {
          // Commits log their own step label; reads and previews change nothing the designer sees.
          if (request.operation === "undo") append("Undo", "applied");
          else if (request.operation === "redo") append("Redo", "applied");
          return { type: "response", id: request.id, ok: true, result };
        },
      }),
    );

  async function disconnect() {
    const disconnectSerial = ++serial;
    const previous = stop;
    stop = null;
    prepared = null;
    if (previous) await previous();
    if (disconnectSerial === serial) status.value = { state: "idle", message: "Disconnected" };
  }
  async function connect(source: string | AttachedPairingDescriptor) {
    await disconnect();
    const connectionSerial = ++serial;
    try {
      const descriptor = decodeDescriptor(source);
      if (descriptor.expiresAt <= Date.now())
        throw new Error("These pairing details expired; restart the agent to get new ones");
      status.value = { state: "pairing", message: "Pairing with agent" };
      permissions = initialPermissions;
      const started = await Effect.runPromise(
        Effect.gen(function* () {
          const paired = yield* Deferred.make<void, Error>();
          const semaphore = yield* Semaphore.make(1);
          let didPair = false;
          const connection = runAttachedSocket(
            descriptor.endpoint,
            {
              type: "pair",
              protocolVersion: AttachedProtocolVersion,
              credential: descriptor.credential,
              permissions,
              studio: { name: "Shape Studio", version: __APP_VERSION__ },
            },
            {
              handleRequest: (request) =>
                Semaphore.withPermit(semaphore)(handleRequest(request, connectionSerial)),
              onPaired: (accepted) =>
                Effect.sync(() => {
                  if (connectionSerial !== serial) return;
                  didPair = true;
                  permissions = accepted.permissions;
                  status.value = {
                    state: "connected",
                    message: `Paired with ${accepted.agent.name}`,
                  };
                  Deferred.doneUnsafe(paired, Effect.void);
                }),
            },
          ).pipe(
            Effect.provide(BrowserSocket.layerWebSocketConstructor),
            Effect.tapError((error) =>
              Effect.sync(() => {
                if (connectionSerial === serial)
                  status.value = { state: "error", message: error.message };
              }),
            ),
            Effect.onExit(() =>
              Effect.gen(function* () {
                if (!didPair)
                  yield* Deferred.fail(
                    paired,
                    new Error("Connection closed before pairing completed"),
                  );
                if (connectionSerial === serial) {
                  prepared = null;
                  stop = null;
                  if (status.value.state !== "error")
                    status.value = { state: "idle", message: "Disconnected" };
                }
              }),
            ),
          );
          const fiber = yield* Effect.forkDetach(connection);
          return { awaitPair: Deferred.await(paired), interrupt: Fiber.interrupt(fiber) };
        }),
      );
      if (connectionSerial !== serial) {
        await Effect.runPromise(started.interrupt);
        return;
      }
      stop = () => Effect.runPromise(started.interrupt).then(() => undefined);
      await Effect.runPromise(
        started.awaitPair.pipe(
          Effect.timeout("10 seconds"),
          Effect.mapError(
            () => new Error("The agent did not answer; check that it is still running"),
          ),
        ),
      );
    } catch (error) {
      if (connectionSerial !== serial) return;
      const message = error instanceof Error ? error.message : "Could not pair with agent";
      await disconnect();
      status.value = { state: "error", message };
    }
  }
  return { connect, disconnect, status, activity };
}

function decodeDescriptor(source: string | AttachedPairingDescriptor) {
  try {
    const input: unknown = typeof source === "string" ? JSON.parse(source) : source;
    return Schema.decodeUnknownSync(AttachedPairingDescriptorSchema)(input, strictDecodeOptions);
  } catch {
    throw new Error("These are not the agent's pairing details; copy them from the agent again");
  }
}
