import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Schema } from "effect";
import { type RawData, WebSocket } from "ws";
import { createDocument } from "@lupinum/shape/model";
import { strictDecodeOptions } from "@lupinum/shape/schema";
import {
  AttachedProtocolVersion,
  AttachedWireMessageSchema,
  maximumAttachedMessageBytes,
  type AttachedPairHello,
  type AttachedResult,
  type AttachedWorkspaceSnapshot,
} from "./attachedProtocol";
import {
  startAttachedGateway,
  type AttachedGateway,
  type AttachedGatewayRequest,
} from "./attachedGateway";
import { documentRevision } from "../document/revision";

const allowedOrigin = "http://localhost:5173";
const permissions: AttachedPairHello["permissions"] = {
  destructive: "ask",
  file: "deny",
  importExport: "ask",
  read: "allow",
  selection: "allow",
  viewport: "allow",
  write: "ask",
};

class TestClient {
  readonly socket: WebSocket;
  private closeResult: { readonly code: number; readonly reason: string } | undefined;
  private readonly closeWaiters: Array<
    (result: { readonly code: number; readonly reason: string }) => void
  > = [];
  private readonly messages: string[] = [];
  private readonly waiters: Array<(message: string) => void> = [];

  constructor(socket: WebSocket) {
    this.socket = socket;
    socket.on("message", (data) => {
      const message = rawDataText(data);
      const waiter = this.waiters.shift();
      if (waiter === undefined) {
        this.messages.push(message);
      } else {
        waiter(message);
      }
    });
    socket.on("close", (code, reason) => {
      const result = { code, reason: reason.toString("utf8") };
      this.closeResult = result;
      for (const waiter of this.closeWaiters.splice(0)) {
        waiter(result);
      }
    });
  }

  readonly close = () => {
    this.socket.close(1000, "test-complete");
  };

  readonly nextMessage = () =>
    Effect.promise(
      () =>
        new Promise<string>((resolve) => {
          const message = this.messages.shift();
          if (message === undefined) {
            this.waiters.push(resolve);
          } else {
            resolve(message);
          }
        }),
    );

  readonly send = (message: unknown) =>
    Effect.sync(() => {
      this.socket.send(JSON.stringify(message));
    });

  readonly sendText = (message: string) =>
    Effect.sync(() => {
      this.socket.send(message);
    });

  readonly waitForClose = () =>
    Effect.promise(
      () =>
        new Promise<{ readonly code: number; readonly reason: string }>((resolve) => {
          if (this.closeResult === undefined) {
            this.closeWaiters.push(resolve);
          } else {
            resolve(this.closeResult);
          }
        }),
    );
}

describe("attached gateway", () => {
  it.live("pairs once and correlates Studio responses", () =>
    Effect.gen(function* () {
      const gateway = yield* makeGateway();
      assert.match(gateway.descriptor.credential, /^[A-Za-z0-9_-]{43}$/);
      assert.isFalse(gateway.descriptor.endpoint.includes(gateway.descriptor.credential));
      assert.match(gateway.descriptor.endpoint, /^ws:\/\/127\.0\.0\.1:\d+\/attached$/);
      assert.strictEqual(gateway.descriptor.protocolVersion, AttachedProtocolVersion);
      const client = yield* openScopedClient(gateway.descriptor.endpoint);
      const paired = yield* pair(client, gateway);
      assert.strictEqual(paired.protocolVersion, AttachedProtocolVersion);
      const pairedInfo = yield* gateway.awaitPairing;
      assert.strictEqual(pairedInfo.studio.name, "Shape Studio");
      assert.deepStrictEqual(pairedInfo.permissions, permissions);

      const request = snapshotRequest();
      const responseFiber = yield* gateway.request(request).pipe(Effect.forkChild);
      const received = yield* decodeMessage(yield* client.nextMessage());
      assert.strictEqual(received.type, "request");
      let requestId = "";
      if (received.type === "request") {
        requestId = received.id;
        assert.strictEqual(received.operation, "snapshot");
      }
      yield* client.send({
        id: "request-unknown",
        ok: true,
        result: snapshotResult(),
        type: "response",
      });
      yield* Effect.sleep(5);
      yield* client.send({
        id: requestId,
        ok: true,
        result: snapshotResult(),
        type: "response",
      });
      const result = yield* Fiber.join(responseFiber);
      assert.strictEqual(result.kind, "snapshot");

      const staleFiber = yield* gateway.request(snapshotRequest()).pipe(Effect.forkChild);
      const staleRequest = yield* decodeMessage(yield* client.nextMessage());
      if (staleRequest.type !== "request") {
        return assert.fail(`Expected request, received ${staleRequest.type}`);
      }
      yield* client.send({
        error: {
          actualGeneration: 4,
          actualRevision: `sha256:${"a".repeat(64)}`,
          code: "stale-generation",
          expectedGeneration: 3,
          expectedRevision: `sha256:${"b".repeat(64)}`,
          message: "Stale Studio state",
        },
        id: staleRequest.id,
        ok: false,
        type: "response",
      });
      const staleError = yield* Fiber.join(staleFiber).pipe(Effect.flip);
      assert.strictEqual(staleError.code, "stale-generation");
      assert.strictEqual(staleError.actualGeneration, 4);
      assert.strictEqual(staleError.expectedGeneration, 3);
      assert.strictEqual(staleError.actualRevision, `sha256:${"a".repeat(64)}`);
      assert.strictEqual(staleError.expectedRevision, `sha256:${"b".repeat(64)}`);

      const authorizeFiber = yield* gateway
        .request({
          operation: "authorize",
          payload: {
            action: "commit geometry",
            continuation: "none",
            expectedGeneration: 3,
            expectedRevision: `sha256:${"b".repeat(64)}`,
            permissions: ["write"],
            proposalId: "proposal-authorize",
            resource: "geometry",
          },
        })
        .pipe(Effect.forkChild);
      const authorizeRequest = yield* decodeMessage(yield* client.nextMessage());
      if (authorizeRequest.type !== "request") {
        return assert.fail(`Expected request, received ${authorizeRequest.type}`);
      }
      assert.strictEqual(authorizeRequest.operation, "authorize");
      yield* client.send({
        id: authorizeRequest.id,
        ok: true,
        result: {
          authorizationId: "proposal-authorize",
          kind: "authorized",
          snapshot: workspaceSnapshot(),
        },
        type: "response",
      });
      const authorized = yield* Fiber.join(authorizeFiber);
      assert.strictEqual(authorized.kind, "authorized");
    }),
  );

  it.live("rejects wrong and expired credentials with protocol codes", () =>
    Effect.gen(function* () {
      const wrongGateway = yield* makeGateway();
      const wrongClient = yield* openScopedClient(wrongGateway.descriptor.endpoint);
      yield* sendPair(wrongClient, "A".repeat(43));
      const wrong = yield* decodeMessage(yield* wrongClient.nextMessage());
      assert.strictEqual(wrong.type, "pair-rejected");
      if (wrong.type === "pair-rejected") {
        assert.strictEqual(wrong.code, "credential-invalid");
      }

      const expiredGateway = yield* makeGateway({
        credentialTtlMs: 10,
      });
      yield* Effect.sleep(11);
      const expiredClient = yield* openScopedClient(expiredGateway.descriptor.endpoint);
      yield* sendPair(expiredClient, expiredGateway.descriptor.credential);
      const expired = yield* decodeMessage(yield* expiredClient.nextMessage());
      assert.strictEqual(expired.type, "pair-rejected");
      if (expired.type === "pair-rejected") {
        assert.strictEqual(expired.code, "credential-expired");
      }
    }),
  );

  it.live("rejects reuse after the paired Studio disconnects", () =>
    Effect.gen(function* () {
      const gateway = yield* makeGateway();
      const first = yield* openScopedClient(gateway.descriptor.endpoint);
      yield* pair(first, gateway);
      first.close();
      yield* first.waitForClose();
      yield* Effect.sleep(10);

      const second = yield* openScopedClient(gateway.descriptor.endpoint);
      yield* sendPair(second, gateway.descriptor.credential);
      const rejected = yield* decodeMessage(yield* second.nextMessage());
      assert.strictEqual(rejected.type, "pair-rejected");
      if (rejected.type === "pair-rejected") {
        assert.strictEqual(rejected.code, "credential-used");
      }
    }),
  );

  it.live("rejects hostile Origin and Host headers during upgrade", () =>
    Effect.gen(function* () {
      const gateway = yield* makeGateway();
      const hostileOriginStatus = yield* rejectedUpgrade(
        gateway.descriptor.endpoint,
        "https://evil.example",
      );
      assert.strictEqual(hostileOriginStatus, 403);

      const hostileHostStatus = yield* rejectedUpgrade(gateway.descriptor.endpoint, allowedOrigin, {
        Host: "evil.example",
      });
      assert.strictEqual(hostileHostStatus, 403);
    }),
  );

  it.live("allows only one paired Studio", () =>
    Effect.gen(function* () {
      const gateway = yield* makeGateway();
      const first = yield* openScopedClient(gateway.descriptor.endpoint);
      yield* pair(first, gateway);

      const second = yield* openScopedClient(gateway.descriptor.endpoint);
      yield* sendPair(second, gateway.descriptor.credential);
      const rejected = yield* decodeMessage(yield* second.nextMessage());
      assert.strictEqual(rejected.type, "pair-rejected");
      if (rejected.type === "pair-rejected") {
        assert.strictEqual(rejected.code, "session-busy");
      }
    }),
  );

  it.live("closes oversized and invalid first frames", () =>
    Effect.gen(function* () {
      const gateway = yield* makeGateway();
      const oversized = yield* openScopedClient(gateway.descriptor.endpoint);
      yield* oversized.sendText("x".repeat(maximumAttachedMessageBytes + 1));
      const oversizedClose = yield* oversized.waitForClose();
      assert.strictEqual(oversizedClose.code, 1009);

      const invalid = yield* openScopedClient(gateway.descriptor.endpoint);
      yield* invalid.sendText("{not-json");
      const invalidClose = yield* invalid.waitForClose();
      assert.strictEqual(invalidClose.code, 1008);
      assert.strictEqual(invalidClose.reason, "invalid-message");

      const excess = yield* openScopedClient(gateway.descriptor.endpoint);
      yield* excess.send({
        credential: gateway.descriptor.credential,
        extra: true,
        permissions,
        protocolVersion: AttachedProtocolVersion,
        type: "pair",
        studio: {
          name: "Shape Studio",
          version: "test",
        },
      });
      const excessClose = yield* excess.waitForClose();
      assert.strictEqual(excessClose.code, 1008);
      assert.strictEqual(excessClose.reason, "invalid-message");
    }),
  );

  it.live("closes connections that never send a pairing frame", () =>
    Effect.gen(function* () {
      const gateway = yield* makeGateway({
        credentialTtlMs: 100,
      });
      const client = yield* openScopedClient(gateway.descriptor.endpoint);
      const closed = yield* client.waitForClose();
      assert.strictEqual(closed.code, 1008);
      assert.strictEqual(closed.reason, "pairing-timeout");
    }),
  );

  it.live("fails bounded requests on timeout and disconnect", () =>
    Effect.gen(function* () {
      const timeoutGateway = yield* makeGateway({
        requestTimeoutMs: 25,
      });
      const timeoutClient = yield* openScopedClient(timeoutGateway.descriptor.endpoint);
      yield* pair(timeoutClient, timeoutGateway);
      const timeoutFiber = yield* timeoutGateway.request(snapshotRequest()).pipe(Effect.forkChild);
      yield* timeoutClient.nextMessage();
      const timeoutError = yield* Fiber.join(timeoutFiber).pipe(Effect.flip);
      assert.strictEqual(timeoutError.code, "timeout");

      const disconnectGateway = yield* makeGateway({
        requestTimeoutMs: 1_000,
      });
      const disconnectClient = yield* openScopedClient(disconnectGateway.descriptor.endpoint);
      yield* pair(disconnectClient, disconnectGateway);
      const disconnectFiber = yield* disconnectGateway
        .request(snapshotRequest())
        .pipe(Effect.forkChild);
      yield* disconnectClient.nextMessage();
      disconnectClient.close();
      yield* disconnectClient.waitForClose();
      const disconnectError = yield* Fiber.join(disconnectFiber).pipe(Effect.flip);
      assert.strictEqual(disconnectError.code, "disconnected");
    }),
  );

  it.live("closes its peer and listener idempotently", () =>
    Effect.gen(function* () {
      const gateway = yield* makeGateway();
      const client = yield* openScopedClient(gateway.descriptor.endpoint);
      yield* pair(client, gateway);
      const closeFiber = yield* gateway.close.pipe(Effect.forkChild);
      const closed = yield* client.waitForClose();
      assert.strictEqual(closed.code, 1000);
      yield* Fiber.join(closeFiber);
      yield* gateway.close;

      const requestError = yield* gateway.request(snapshotRequest()).pipe(Effect.flip);
      assert.strictEqual(requestError.code, "closed");
      const connectionError = yield* failedConnection(gateway.descriptor.endpoint);
      assert.isTrue(connectionError.length > 0);
    }),
  );
});

function makeGateway(options?: {
  readonly credentialTtlMs?: number;
  readonly requestTimeoutMs?: number;
}) {
  return startAttachedGateway({
    allowedOrigins: [allowedOrigin],
    ...(options?.credentialTtlMs === undefined ? {} : { credentialTtlMs: options.credentialTtlMs }),
    ...(options?.requestTimeoutMs === undefined
      ? {}
      : { requestTimeoutMs: options.requestTimeoutMs }),
  });
}

function snapshotRequest(): AttachedGatewayRequest {
  return {
    operation: "snapshot",
    payload: {
      proposalId: "snapshot-proposal",
      scope: "inspectWorkspace",
    },
  };
}

function pair(client: TestClient, gateway: AttachedGateway) {
  return Effect.gen(function* () {
    yield* sendPair(client, gateway.descriptor.credential);
    const message = yield* decodeMessage(yield* client.nextMessage());
    if (message.type !== "paired") {
      return assert.fail(`Expected paired, received ${message.type}`);
    }
    return message;
  });
}

function sendPair(client: TestClient, credential: string) {
  return client.send({
    credential,
    permissions,
    protocolVersion: AttachedProtocolVersion,
    type: "pair",
    studio: {
      name: "Shape Studio",
      version: "test",
    },
  });
}

function decodeMessage(frame: string) {
  return Effect.gen(function* () {
    const json = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(frame);
    return yield* Schema.decodeUnknownEffect(AttachedWireMessageSchema)(json, strictDecodeOptions);
  });
}

function openScopedClient(
  url: string,
  origin = allowedOrigin,
  headers?: Readonly<Record<string, string>>,
) {
  return Effect.acquireRelease(openClient(url, origin, headers), (client) =>
    Effect.sync(() => {
      client.close();
    }),
  );
}

function openClient(url: string, origin: string, headers?: Readonly<Record<string, string>>) {
  return Effect.promise(
    () =>
      new Promise<TestClient>((resolve, reject) => {
        const socket = new WebSocket(url, {
          ...(headers === undefined ? {} : { headers }),
          origin,
        });
        const client = new TestClient(socket);
        socket.once("open", () => resolve(client));
        socket.once("error", reject);
        socket.once("unexpected-response", (_request, response) => {
          response.resume();
          reject(new Error(`Unexpected server response ${response.statusCode}`));
        });
      }),
  );
}

function rejectedUpgrade(url: string, origin: string, headers?: Readonly<Record<string, string>>) {
  return Effect.promise(
    () =>
      new Promise<number>((resolve, reject) => {
        const socket = new WebSocket(url, {
          ...(headers === undefined ? {} : { headers }),
          origin,
        });
        socket.once("open", () => {
          socket.close();
          reject(new Error("Upgrade unexpectedly succeeded"));
        });
        socket.once("error", () => {
          // The status is reported by unexpected-response.
        });
        socket.once("unexpected-response", (_request, response) => {
          const status = response.statusCode ?? 0;
          response.resume();
          resolve(status);
        });
      }),
  );
}

function failedConnection(url: string) {
  return Effect.promise(
    () =>
      new Promise<string>((resolve, reject) => {
        const socket = new WebSocket(url, {
          origin: allowedOrigin,
        });
        socket.once("open", () => {
          socket.close();
          reject(new Error("Connection unexpectedly succeeded"));
        });
        socket.once("error", (error) => resolve(error.message));
      }),
  );
}

function snapshotResult(): AttachedResult {
  return {
    kind: "snapshot",
    snapshot: workspaceSnapshot(),
  };
}

function workspaceSnapshot(): AttachedWorkspaceSnapshot {
  const document = createDocument({ title: "Attached test" });
  return {
    activeTool: "select",
    dirty: false,
    document,
    draftOwner: null,
    generation: 0,
    history: {
      canRedo: false,
      canUndo: false,
    },
    paused: false,
    revision: documentRevision(document),
    selection: [],
    viewport: {
      version: 0,
      visibleBounds: {
        maxX: 100,
        maxY: 100,
        minX: -100,
        minY: -100,
      },
      zoom: 1,
    },
  };
}

function rawDataText(data: RawData) {
  if (Buffer.isBuffer(data)) {
    return data.toString("utf8");
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data).toString("utf8");
  }
  return Buffer.concat(data).toString("utf8");
}
