import { afterEach, describe, expect, it, vi } from "vitest";
import { Effect, Deferred } from "effect";
import {
  AttachedProtocolVersion,
  canonicalJson,
  previewEvidencePayload,
  type AttachedPairHello,
  type AttachedRequest,
  type AttachedResponse,
} from "@lupinum/shape-mcp/attached-protocol";
import { importSupportedSvg } from "@lupinum/shape/export";
import { createShapeDocument, serializeShapeDocument } from "@lupinum/shape/model";
import type { CoreCommand } from "@lupinum/shape";
import type { AttachedSocketCallbacks } from "../agent/attachedTransport";
import { createStudio } from "./studio";

const socket = vi.hoisted(() => ({
  hello: vi.fn(),
  request: vi.fn<(request: AttachedRequest) => Promise<AttachedResponse>>(),
}));
vi.mock("../agent/attachedTransport", () => ({
  runAttachedSocket: (
    _endpoint: string,
    hello: AttachedPairHello,
    callbacks: AttachedSocketCallbacks<never, never>,
  ) =>
    Effect.gen(function* () {
      socket.hello(hello);
      socket.request.mockImplementation((request) =>
        Effect.runPromise(callbacks.handleRequest(request)),
      );
      yield* callbacks.onPaired({
        type: "paired",
        protocolVersion: AttachedProtocolVersion,
        agent: { name: "Test agent", version: "test" },
        permissions: hello.permissions,
        sessionId: "test-session-123456",
      });
      const untilDisconnected = yield* Deferred.make<void>();
      yield* Deferred.await(untilDisconnected);
    }),
}));

const line: CoreCommand = {
  type: "createLine",
  payload: {
    construction: false,
    start: { kind: "new", point: { x: 10, y: 20 } },
    end: { kind: "new", point: { x: 100, y: 50 } },
  },
};
const bridges: ReturnType<typeof createStudio>["agentBridge"][] = [];
afterEach(async () => {
  for (const bridge of bridges.splice(0)) await bridge.disconnect();
  vi.restoreAllMocks();
});
async function setup() {
  const studio = createStudio();
  studio.newDocument();
  bridges.push(studio.agentBridge);
  await studio.agentBridge.connect({
    protocolVersion: AttachedProtocolVersion,
    credential: "a".repeat(43),
    endpoint: "ws://127.0.0.1:43123/attached",
    expiresAt: Date.now() + 60_000,
  });
  expect(studio.agentBridge.status.value.state).toBe("connected");
  return studio;
}
async function snapshot() {
  const response = await socket.request({
    type: "request",
    id: "snapshot",
    operation: "snapshot",
    deadlineAt: Date.now() + 60_000,
    payload: { proposalId: "proposal", scope: "inspectWorkspace" },
  });
  if (!response.ok || response.result.kind !== "snapshot")
    throw new Error(JSON.stringify(response));
  return response.result.snapshot;
}
async function hash(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return `sha256:${[...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
async function prepare() {
  const current = await snapshot();
  const response = await socket.request({
    type: "request",
    id: "preview",
    operation: "preview",
    deadlineAt: Date.now() + 60_000,
    payload: {
      command: line,
      commandId: "agent-line",
      proposalId: "proposal",
      expectedGeneration: current.generation,
      expectedRevision: current.revision,
    },
  });
  if (
    !response.ok ||
    response.result.kind !== "preview" ||
    response.result.result.status !== "committed"
  )
    throw new Error(JSON.stringify(response));
  const preview = response.result;
  if (!preview.result.transaction) throw new Error("Missing transaction");
  const request: AttachedRequest = {
    type: "request",
    id: "commit",
    operation: "commit",
    deadlineAt: Date.now() + 60_000,
    payload: {
      command: line,
      commandId: "agent-line",
      proposalId: "proposal",
      expectedGeneration: current.generation,
      expectedRevision: current.revision,
      predictedRevision: await hash(serializeShapeDocument(preview.result.after)),
      evidenceDigest: await hash(
        canonicalJson(
          previewEvidencePayload({
            message: preview.result.message,
            selection: preview.result.selection,
            transaction: preview.result.transaction,
          }),
        ),
      ),
      idSerialInitial: preview.idSerialInitial,
    },
  };
  return request;
}

describe("Studio attached agent", () => {
  it("refuses pairing details that point at another computer", async () => {
    const studio = await setup();
    await studio.agentBridge.connect({
      protocolVersion: AttachedProtocolVersion,
      credential: "b".repeat(43),
      endpoint: "ws://example.com:43123/attached",
      expiresAt: Date.now() + 60_000,
    });
    expect(studio.agentBridge.status.value).toMatchObject({
      state: "error",
      message: expect.stringContaining("not the agent's pairing details"),
    });
  });

  it("records three batch commands as one agent step and reports the whole step on undo and redo", async () => {
    const studio = await setup();
    const before = serializeShapeDocument(studio.doc.value);
    const current = await snapshot();
    const response = await socket.request({
      type: "request",
      id: "batch",
      operation: "applyStep",
      deadlineAt: Date.now() + 60_000,
      payload: {
        expectedGeneration: current.generation,
        expectedRevision: current.revision,
        step: {
          kind: "batch",
          label: "Three edits",
          commands: [
            { type: "renameDocument", payload: { title: "Agent mark" } },
            line,
            { type: "renameDocument", payload: { title: "Finished mark" } },
          ],
        },
      },
    });
    expect(response.ok, JSON.stringify(response)).toBe(true);
    if (!response.ok || response.result.kind !== "step") throw new Error("Expected step");
    expect(response.result.transactions).toHaveLength(3);
    expect(studio.history.value.undo).toHaveLength(1);
    expect(studio.history.value.undo[0]).toMatchObject({ label: "Three edits", author: "agent" });
    expect(studio.messages.value.at(-1)?.text).toBe("Agent: Three edits");
    expect(studio.agentBridge.activity.value.at(-1)).toMatchObject({
      label: "Three edits",
      outcome: "applied",
    });
    const after = serializeShapeDocument(studio.doc.value);
    for (const operation of ["undo", "redo"] satisfies ("undo" | "redo")[]) {
      const state = await snapshot();
      const history = await socket.request({
        type: "request",
        id: operation,
        operation,
        deadlineAt: Date.now() + 60_000,
        payload: {
          expectedGeneration: state.generation,
          expectedRevision: state.revision,
          proposalId: operation,
        },
      });
      expect(history).toMatchObject({
        ok: true,
        result: { kind: "history", transactions: response.result.transactions },
      });
      expect(serializeShapeDocument(studio.doc.value)).toBe(operation === "undo" ? before : after);
    }
  });
  it("refuses a stale applyStep revision without changing document or history", async () => {
    const studio = await setup();
    const current = await snapshot();
    const history = studio.history.value;
    expect(
      await socket.request({
        type: "request",
        id: "stale",
        operation: "applyStep",
        deadlineAt: Date.now() + 60_000,
        payload: {
          expectedGeneration: current.generation,
          expectedRevision: "sha256:" + "0".repeat(64),
          step: { kind: "batch", commands: [line] },
        },
      }),
    ).toMatchObject({
      ok: false,
      // Without both states the agent reads "changed meanwhile" as "not allowed".
      error: {
        actualRevision: current.revision,
        code: "stale-revision",
        expectedRevision: "sha256:" + "0".repeat(64),
      },
    });
    expect(studio.doc.value).toEqual(current.document);
    expect(studio.history.value).toBe(history);
  });
  it("makes two near-equal cubic circles exact in one agent step", async () => {
    // Verify atomic geometry/history independently of contention from parallel solver tests.
    vi.spyOn(performance, "now").mockReturnValue(0);
    const studio = await setup();
    const circle = (cx: number, radius: number) => {
      const k = radius * 0.5522847498;
      const p = (x: number, y: number) =>
        [cx + x, 50 + y].map((n) => Math.round(n * 100) / 100).join(" ");
      return `M ${p(radius, 0)} C ${p(radius, k)} ${p(k, radius)} ${p(0, radius)} C ${p(-k, radius)} ${p(-radius, k)} ${p(-radius, 0)} C ${p(-radius, -k)} ${p(-k, -radius)} ${p(0, -radius)} C ${p(k, -radius)} ${p(radius, -k)} ${p(radius, 0)} Z`;
    };
    const imported = importSupportedSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><path d="${circle(50, 30.004)}" fill="#111111"/><path d="${circle(150, 29.997)}" fill="#111111"/></svg>`,
    );
    if (!imported.ok) throw new Error("Circle fixture failed to import");
    studio.openProject(serializeShapeDocument(createShapeDocument(imported.sketch, {}, "Dots")));
    const current = await snapshot();
    const before = serializeShapeDocument(studio.doc.value);
    const count = studio.history.value.undo.length;
    const response = await socket.request({
      type: "request",
      id: "exact",
      operation: "applyStep",
      deadlineAt: Date.now() + 60_000,
      payload: {
        expectedGeneration: current.generation,
        expectedRevision: current.revision,
        step: { kind: "exact", ids: "confident" },
      },
    });
    expect(response.ok, JSON.stringify(response)).toBe(true);
    if (!response.ok || response.result.kind !== "step") throw new Error("Expected exact step");
    expect(response.result.applied?.length).toBeGreaterThan(0);
    expect(response.result.skipped).toEqual([]);
    expect(response.result.largestChange).toBeGreaterThan(0);
    expect(studio.doc.value.sketch.entities.filter((e) => e.kind === "bezier")).toHaveLength(0);
    expect(studio.history.value.undo).toHaveLength(count + 1);
    expect(studio.history.value.undo.at(-1)?.author).toBe("agent");
    studio.undo();
    expect(serializeShapeDocument(studio.doc.value)).toBe(before);
  });

  it("pairs and snapshots the open document with its actual revision", async () => {
    const studio = await setup();
    studio.setTitle("Open designer document");
    const current = await snapshot();
    expect(socket.hello).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: "pair",
        studio: expect.objectContaining({ name: "Shape Studio" }),
      }),
    );
    expect(current.document).toEqual(studio.doc.value);
    expect(current.document.title).toBe("Open designer document");
    expect(current.revision).toBe(await hash(serializeShapeDocument(studio.doc.value)));
    expect(current.generation).toBe(studio.agentPort.revision());
  });
  it("commits matching evidence as one agent step which one designer Undo reverts", async () => {
    const studio = await setup();
    const before = serializeShapeDocument(studio.doc.value);
    const request = await prepare();
    const response = await socket.request(request);
    expect(response.ok, JSON.stringify(response)).toBe(true);
    if (!response.ok || response.result.kind !== "commit" || request.operation !== "commit")
      throw new Error("Expected commit");
    expect(response.result.snapshot.revision).toBe(request.payload.predictedRevision);
    expect(response.result.generation).toBe(request.payload.expectedGeneration + 1);
    const transaction = response.result.result.transaction;
    if (!transaction) throw new Error("Missing commit transaction");
    expect(
      await hash(
        canonicalJson(
          previewEvidencePayload({
            message: response.result.result.message,
            selection: response.result.result.selection,
            transaction,
          }),
        ),
      ),
    ).toBe(request.payload.evidenceDigest);
    expect(studio.history.value.undo).toHaveLength(1);
    expect(studio.history.value.undo[0]?.author).toBe("agent");
    expect(studio.doc.value.sketch.entities).toHaveLength(1);
    expect(studio.messages.value.at(-1)?.text).toBe(
      `Agent: ${studio.history.value.undo[0]?.label}`,
    );
    studio.undo();
    expect(serializeShapeDocument(studio.doc.value)).toBe(before);
    expect(studio.history.value.undo).toHaveLength(0);
    expect(studio.messages.value.at(-1)?.text).toMatch(/^Undid Agent:/);
  });
  it("refuses stale commits without changing the designer's document or history", async () => {
    const studio = await setup();
    const request = await prepare();
    studio.setTitle("Designer edit after preview");
    const before = serializeShapeDocument(studio.doc.value);
    const history = studio.history.value;
    const response = await socket.request(request);
    expect(response).toMatchObject({
      ok: false,
      error: {
        actualGeneration: expect.any(Number),
        code: "stale-generation",
        expectedGeneration: expect.any(Number),
      },
    });
    expect(serializeShapeDocument(studio.doc.value)).toBe(before);
    expect(studio.history.value).toBe(history);
  });
  it("refuses agent undo of a designer step even with a fresh snapshot", async () => {
    const studio = await setup();
    expect((await socket.request(await prepare())).ok).toBe(true);
    studio.setTitle("Designer change");
    const current = await snapshot();
    const history = studio.history.value;
    const response = await socket.request({
      type: "request",
      id: "undo",
      operation: "undo",
      deadlineAt: Date.now() + 60_000,
      payload: {
        proposalId: "undo",
        expectedGeneration: current.generation,
        expectedRevision: current.revision,
      },
    });
    expect(response).toMatchObject({
      ok: false,
      error: { message: "The designer changed the mark since; ask them to undo" },
    });
    expect(studio.doc.value).toEqual(current.document);
    expect(studio.history.value).toBe(history);
  });
  it("supports agent undo and redo without losing evidence or adding steps", async () => {
    const studio = await setup();
    const before = serializeShapeDocument(studio.doc.value);
    expect((await socket.request(await prepare())).ok).toBe(true);
    const after = serializeShapeDocument(studio.doc.value);
    for (const operation of ["undo", "redo"] satisfies ("undo" | "redo")[]) {
      const current = await snapshot();
      const response = await socket.request({
        type: "request",
        id: operation,
        operation,
        deadlineAt: Date.now() + 60_000,
        payload: {
          proposalId: operation,
          expectedGeneration: current.generation,
          expectedRevision: current.revision,
        },
      });
      expect(response.ok, JSON.stringify(response)).toBe(true);
      expect(serializeShapeDocument(studio.doc.value)).toBe(operation === "undo" ? before : after);
    }
    expect(studio.history.value.undo).toHaveLength(1);
    await studio.agentBridge.disconnect();
    expect(studio.agentBridge.status.value.state).toBe("idle");
    expect(
      await socket.request({
        type: "request",
        id: "late",
        operation: "snapshot",
        deadlineAt: Date.now() + 60_000,
        payload: { proposalId: "late", scope: "inspectWorkspace" },
      }),
    ).toMatchObject({ ok: false, error: { code: "disconnected" } });
  });
  it("refuses altered evidence and file operations without a mutation", async () => {
    const studio = await setup();
    const request = await prepare();
    if (request.operation !== "commit") throw new Error("Expected commit");
    const before = serializeShapeDocument(studio.doc.value);
    expect(
      await socket.request({ ...request, payload: { ...request.payload, commandId: "altered" } }),
    ).toMatchObject({ ok: false, error: { code: "invalid-request" } });
    const current = await snapshot();
    expect(
      await socket.request({
        type: "request",
        id: "replace",
        operation: "replaceDocument",
        deadlineAt: Date.now() + 60_000,
        payload: {
          authorizationId: "file",
          document: current.document,
          source: "openProject",
          resource: "mark.json",
          expectedGeneration: current.generation,
          expectedRevision: current.revision,
        },
      }),
    ).toMatchObject({ ok: false, error: { message: "Ask the designer to open it in Studio" } });
    expect(serializeShapeDocument(studio.doc.value)).toBe(before);
  });
});
