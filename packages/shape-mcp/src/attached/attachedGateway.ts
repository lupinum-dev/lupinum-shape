import { NodeSocketServer } from "@effect/platform-node";
import { Buffer } from "node:buffer";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, OutgoingHttpHeaders } from "node:http";
import { Deferred, Effect, Exit, Schema, Scope } from "effect";
import { version } from "../../package.json" with { type: "json" };
import * as Socket from "effect/socket/Socket";
import { strictDecodeOptions } from "@lupinum/shape/schema";
import {
  AttachedClientIdentitySchema,
  AttachedPairHelloSchema,
  AttachedPermissionsSchema,
  AttachedProtocolVersion,
  AttachedRequestSchema,
  AttachedWireMessageSchema,
  maximumAttachedMessageBytes,
  type AttachedPairingDescriptor,
  type AttachedRequest,
  type AttachedResult,
  type AttachedWireMessage,
} from "./attachedProtocol";
import { DocumentRevisionSchema, SessionGenerationSchema } from "../protocol";

const loopbackHost = "127.0.0.1";
const gatewayPath = "/attached";
const defaultCredentialTtlMs = 60_000;
const defaultPairingFrameTimeoutMs = 10_000;
const defaultRequestTimeoutMs = 10_000;
const maximumCredentialTtlMs = 5 * 60_000;
const maximumPendingRequests = 64;
const maximumRequestTimeoutMs = 2 * 60_000;

type AttachedClientIdentity = Schema.Schema.Type<typeof AttachedClientIdentitySchema>;
type AttachedPermissions = Schema.Schema.Type<typeof AttachedPermissionsSchema>;
type PairRejectionCode =
  | "credential-expired"
  | "credential-invalid"
  | "credential-used"
  | "session-busy";

type VerifyClientInfo = {
  readonly origin: string;
  readonly req: IncomingMessage;
  readonly secure: boolean;
};

type VerifyClientCallback = (
  accepted: boolean,
  code?: number,
  message?: string,
  headers?: OutgoingHttpHeaders,
) => void;

type SocketWriter = Socket.Writer["write"];

type ActivePeer = {
  readonly connectionId: string;
  readonly write: SocketWriter;
};

export type AttachedGatewayDescriptor = AttachedPairingDescriptor;

type WithoutRequestEnvelope<Request extends AttachedRequest> = Request extends AttachedRequest
  ? Omit<Request, "deadlineAt" | "id" | "type">
  : never;

export type AttachedGatewayRequest = WithoutRequestEnvelope<AttachedRequest>;

export type AttachedGatewayPairing = {
  readonly permissions: AttachedPermissions;
  readonly sessionId: string;
  readonly studio: AttachedClientIdentity;
};

export type StartAttachedGatewayOptions = {
  readonly agent?: AttachedClientIdentity;
  readonly allowedOrigins: ReadonlyArray<string>;
  readonly credentialTtlMs?: number;
  readonly requestTimeoutMs?: number;
};

export class AttachedGatewayError extends Schema.TaggedError<AttachedGatewayError>()(
  "AttachedGatewayError",
  {
    actualGeneration: Schema.optionalKey(SessionGenerationSchema),
    actualRevision: Schema.optionalKey(DocumentRevisionSchema),
    cause: Schema.optionalKey(Schema.Defect()),
    code: Schema.Literals([
      "closed",
      "credential-expired",
      "disconnected",
      "invalid-options",
      "invalid-request",
      "not-paired",
      "approval-required",
      "busy",
      "permission-denied",
      "stale-generation",
      "stale-revision",
      "timeout",
      "transport",
    ]),
    expectedGeneration: Schema.optionalKey(SessionGenerationSchema),
    expectedRevision: Schema.optionalKey(DocumentRevisionSchema),
    message: Schema.String,
    proposalId: Schema.optionalKey(Schema.String),
  },
) {}

export type AttachedGateway = {
  readonly awaitPairing: Effect.Effect<AttachedGatewayPairing, AttachedGatewayError>;
  readonly close: Effect.Effect<void>;
  readonly descriptor: AttachedGatewayDescriptor;
  readonly request: (
    request: AttachedGatewayRequest,
  ) => Effect.Effect<AttachedResult, AttachedGatewayError>;
};

export const startAttachedGateway = Effect.fn("AttachedGateway.start")(function* (
  options: StartAttachedGatewayOptions,
) {
  const validated = yield* validateOptions(options);
  const parentScope = yield* Scope.Scope;
  const gatewayScope = yield* Scope.fork(parentScope, "sequential");
  const credential = randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + validated.credentialTtlMs;
  const allowedOrigins = new Set(options.allowedOrigins);
  const pending = new Map<string, Deferred.Deferred<AttachedResult, AttachedGatewayError>>();
  const pairing = yield* Deferred.make<AttachedGatewayPairing, AttachedGatewayError>();
  let activePeer: ActivePeer | undefined;
  let closed = false;
  let credentialExpired = false;
  let credentialUsed = false;
  let listeningPort = 0;

  const gatewayError = (code: AttachedGatewayError["code"], message: string) =>
    AttachedGatewayError.make({ code, message });

  const failPending = (error: AttachedGatewayError) =>
    Effect.sync(() => {
      for (const deferred of pending.values()) {
        Deferred.doneUnsafe(deferred, Effect.fail(error));
      }
      pending.clear();
    });

  const verifyClient = (info: VerifyClientInfo, callback: VerifyClientCallback) => {
    const expectedHost = `${loopbackHost}:${listeningPort}`;
    if (info.req.headers.host !== expectedHost) {
      callback(false, 403, "host-rejected");
      return;
    }
    if (!allowedOrigins.has(info.origin)) {
      callback(false, 403, "origin-rejected");
      return;
    }
    callback(true);
  };

  const server = yield* NodeSocketServer.makeWebSocket({
    host: loopbackHost,
    maxPayload: maximumAttachedMessageBytes,
    path: gatewayPath,
    perMessageDeflate: false,
    port: 0,
    verifyClient,
  }).pipe(
    Scope.provide(gatewayScope),
    Effect.mapError((cause) =>
      AttachedGatewayError.make({
        cause,
        code: "transport",
        message: "Unable to start the attached gateway",
      }),
    ),
  );

  if (server.address._tag === "UnixPathAddress") {
    yield* Scope.close(gatewayScope, Exit.void);
    return yield* Effect.fail(
      gatewayError("transport", "Attached gateway did not receive a TCP address"),
    );
  }
  listeningPort = server.address.port;

  yield* Effect.sleep(validated.credentialTtlMs).pipe(
    Effect.andThen(
      Effect.sync(() => {
        if (!credentialUsed && !closed) {
          credentialExpired = true;
          Deferred.doneUnsafe(
            pairing,
            Effect.fail(gatewayError("credential-expired", "The pairing credential has expired")),
          );
        }
      }),
    ),
    Effect.forkIn(gatewayScope),
  );

  const closeConnection = (write: SocketWriter, code: number, reason: string) =>
    write(new Socket.CloseEvent(code, reason)).pipe(
      Effect.catchTag("SocketError", () => Effect.void),
    );

  const encodeWireMessage = Effect.fn("AttachedGateway.encodeWire")(function* (
    message: AttachedWireMessage,
  ) {
    return yield* Effect.try({
      try: () => {
        const encoded = JSON.stringify(message);
        if (encoded === undefined) {
          throw new Error("Wire message is not JSON serializable");
        }
        return encoded;
      },
      catch: () => gatewayError("transport", "Unable to encode attached message"),
    });
  });

  const writeWireMessage = Effect.fn("AttachedGateway.writeWire")(function* (
    write: SocketWriter,
    message: AttachedWireMessage,
  ) {
    const encoded = yield* encodeWireMessage(message);
    yield* write(encoded).pipe(
      Effect.mapError(() => gatewayError("disconnected", "Studio disconnected")),
    );
  });

  const rejectPairing = Effect.fn("AttachedGateway.rejectPairing")(function* (
    write: SocketWriter,
    code: PairRejectionCode,
    message: string,
  ) {
    yield* writeWireMessage(write, {
      code,
      message,
      protocolVersion: AttachedProtocolVersion,
      type: "pair-rejected",
    }).pipe(Effect.catch(() => Effect.void));
    yield* closeConnection(write, 1008, code);
  });

  const closeForInvalidMessage = Effect.fn("AttachedGateway.closeForInvalidMessage")(function* (
    peer: ActivePeer | undefined,
    write: SocketWriter,
  ) {
    if (peer !== undefined && activePeer?.connectionId === peer.connectionId) {
      yield* failPending(gatewayError("disconnected", "Studio sent an invalid message"));
    }
    yield* closeConnection(write, 1008, "invalid-message");
  });

  const decodeWireMessage = Effect.fn("AttachedGateway.decodeWire")(function* (frame: string) {
    if (Buffer.byteLength(frame, "utf8") > maximumAttachedMessageBytes) {
      return yield* Effect.fail(
        gatewayError("transport", "Attached message exceeds the size limit"),
      );
    }
    const json = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
      frame,
    ).pipe(Effect.mapError(() => gatewayError("transport", "Attached message is not valid JSON")));
    return yield* Schema.decodeUnknownEffect(AttachedWireMessageSchema)(
      json,
      strictDecodeOptions,
    ).pipe(
      Effect.mapError(() =>
        gatewayError("transport", "Attached message does not match the protocol"),
      ),
    );
  });

  const handleConnection = Effect.fn("AttachedGateway.handleConnection")(function* (
    socket: Socket.Socket,
  ) {
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const { write } = yield* socket.writer;
        const connectionId = randomBytes(18).toString("base64url");
        let pairedPeer: ActivePeer | undefined;
        const remainingCredentialTtlMs = expiresAt - Date.now();
        const pairingFrameTimeoutMs =
          remainingCredentialTtlMs > 0
            ? Math.max(1, Math.min(defaultPairingFrameTimeoutMs, remainingCredentialTtlMs))
            : defaultPairingFrameTimeoutMs;
        yield* Effect.sleep(pairingFrameTimeoutMs).pipe(
          Effect.andThen(
            Effect.suspend(() =>
              pairedPeer === undefined
                ? closeConnection(write, 1008, "pairing-timeout")
                : Effect.void,
            ),
          ),
          Effect.forkScoped,
        );

        const handleFrame = Effect.fn("AttachedGateway.handleFrame")(function* (frame: string) {
          const decoded = yield* decodeWireMessage(frame).pipe(Effect.option);
          if (decoded._tag === "None") {
            yield* closeForInvalidMessage(pairedPeer, write);
            return;
          }
          const message = decoded.value;

          if (pairedPeer === undefined) {
            if (activePeer !== undefined) {
              yield* rejectPairing(write, "session-busy", "Another Studio is already paired");
              return;
            }
            const hello = yield* Schema.decodeUnknownEffect(AttachedPairHelloSchema)(
              message,
              strictDecodeOptions,
            ).pipe(Effect.option);
            if (hello._tag === "None") {
              yield* rejectPairing(
                write,
                "credential-invalid",
                "The first message must be a valid pairing request",
              );
              return;
            }
            if (credentialUsed) {
              yield* rejectPairing(
                write,
                "credential-used",
                "The pairing credential has already been used",
              );
              return;
            }
            if (credentialExpired || Date.now() >= expiresAt) {
              credentialExpired = true;
              Deferred.doneUnsafe(
                pairing,
                Effect.fail(
                  gatewayError("credential-expired", "The pairing credential has expired"),
                ),
              );
              yield* rejectPairing(
                write,
                "credential-expired",
                "The pairing credential has expired",
              );
              return;
            }
            if (!credentialsEqual(hello.value.credential, credential)) {
              yield* rejectPairing(
                write,
                "credential-invalid",
                "The pairing credential is invalid",
              );
              return;
            }

            const peer = { connectionId, write };
            const sessionId = randomBytes(18).toString("base64url");
            activePeer = peer;
            pairedPeer = peer;
            credentialUsed = true;
            yield* writeWireMessage(write, {
              agent: validated.agent,
              permissions: hello.value.permissions,
              protocolVersion: AttachedProtocolVersion,
              sessionId,
              type: "paired",
            });
            Deferred.doneUnsafe(
              pairing,
              Effect.succeed({
                permissions: hello.value.permissions,
                sessionId,
                studio: hello.value.studio,
              }),
            );
            return;
          }

          if (message.type !== "response") {
            yield* closeForInvalidMessage(pairedPeer, write);
            return;
          }
          const deferred = pending.get(message.id);
          if (deferred !== undefined) {
            Deferred.doneUnsafe(
              deferred,
              message.ok
                ? Effect.succeed(message.result)
                : Effect.fail(
                    AttachedGatewayError.make({
                      ...(message.error.actualGeneration === undefined
                        ? {}
                        : {
                            actualGeneration: message.error.actualGeneration,
                          }),
                      ...(message.error.actualRevision === undefined
                        ? {}
                        : {
                            actualRevision: message.error.actualRevision,
                          }),
                      code: message.error.code,
                      ...(message.error.expectedGeneration === undefined
                        ? {}
                        : {
                            expectedGeneration: message.error.expectedGeneration,
                          }),
                      ...(message.error.expectedRevision === undefined
                        ? {}
                        : {
                            expectedRevision: message.error.expectedRevision,
                          }),
                      message: message.error.message,
                      ...(message.error.proposalId === undefined
                        ? {}
                        : {
                            proposalId: message.error.proposalId,
                          }),
                    }),
                  ),
            );
          }
        });

        // Every close, a clean one included, ends the reader with a SocketError.
        yield* Effect.gen(function* () {
          const pull = yield* Socket.readerString(socket);
          while (true) yield* Effect.forEach(yield* pull, handleFrame, { discard: true });
        }).pipe(
          Effect.catchTag("SocketError", () => Effect.void),
          Effect.ensuring(
            Effect.gen(function* () {
              if (
                pairedPeer !== undefined &&
                activePeer?.connectionId === pairedPeer.connectionId
              ) {
                activePeer = undefined;
                Deferred.doneUnsafe(
                  pairing,
                  Effect.fail(
                    closed
                      ? gatewayError("closed", "Attached gateway is closed")
                      : gatewayError("disconnected", "Studio disconnected"),
                  ),
                );
                yield* failPending(
                  closed
                    ? gatewayError("closed", "Attached gateway is closed")
                    : gatewayError("disconnected", "Studio disconnected"),
                );
              }
            }),
          ),
        );
      }),
    );
  });

  yield* server.run(handleConnection).pipe(
    Effect.catchTag("SocketServerError", () =>
      Effect.gen(function* () {
        const error = gatewayError("disconnected", "Attached gateway stopped");
        Deferred.doneUnsafe(pairing, Effect.fail(error));
        yield* failPending(error);
      }),
    ),
    Effect.forkIn(gatewayScope),
  );

  const request = Effect.fn("AttachedGateway.request")(function* (
    requestInput: AttachedGatewayRequest,
  ) {
    if (closed) {
      return yield* Effect.fail(gatewayError("closed", "Attached gateway is closed"));
    }
    const peer = activePeer;
    if (peer === undefined) {
      return yield* Effect.fail(
        credentialUsed
          ? gatewayError("disconnected", "Studio is disconnected")
          : gatewayError("not-paired", "No Studio is paired"),
      );
    }
    if (pending.size >= maximumPendingRequests) {
      return yield* Effect.fail(
        gatewayError("busy", "Too many attached requests are already in flight"),
      );
    }
    const requestId = nextRequestId(pending);
    const request = yield* Schema.decodeUnknownEffect(AttachedRequestSchema)(
      {
        ...requestInput,
        deadlineAt: mutationSafeDeadline(validated.requestTimeoutMs),
        id: requestId,
        type: "request",
      },
      strictDecodeOptions,
    ).pipe(
      Effect.mapError(() =>
        gatewayError("invalid-request", "Attached request does not match the protocol"),
      ),
    );
    const deferred = yield* Deferred.make<AttachedResult, AttachedGatewayError>();
    pending.set(request.id, deferred);

    return yield* writeWireMessage(peer.write, request).pipe(
      Effect.andThen(Deferred.await(deferred)),
      Effect.timeoutOrElse({
        duration: validated.requestTimeoutMs,
        orElse: () => Effect.fail(gatewayError("timeout", `Request ${request.id} timed out`)),
      }),
      Effect.ensuring(
        Effect.sync(() => {
          if (pending.get(request.id) === deferred) {
            pending.delete(request.id);
          }
        }),
      ),
    );
  });

  const close = Effect.suspend(() => {
    if (closed) {
      return Effect.void;
    }
    closed = true;
    const peer = activePeer;
    return Effect.gen(function* () {
      Deferred.doneUnsafe(
        pairing,
        Effect.fail(gatewayError("closed", "Attached gateway is closed")),
      );
      yield* failPending(gatewayError("closed", "Attached gateway is closed"));
      if (peer !== undefined) {
        yield* closeConnection(peer.write, 1000, "gateway-closed");
      }
      yield* Scope.close(gatewayScope, Exit.void);
    });
  });

  return {
    awaitPairing: Deferred.await(pairing),
    close,
    descriptor: {
      credential,
      endpoint: `ws://${loopbackHost}:${listeningPort}${gatewayPath}`,
      expiresAt,
      protocolVersion: AttachedProtocolVersion,
    },
    request,
  } satisfies AttachedGateway;
});

function credentialsEqual(received: string, expected: string) {
  const receivedBytes = Buffer.from(received, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  return (
    receivedBytes.length === expectedBytes.length && timingSafeEqual(receivedBytes, expectedBytes)
  );
}

function nextRequestId(pending: ReadonlyMap<string, unknown>) {
  let id = "";
  do {
    id = `request-${randomBytes(18).toString("base64url")}`;
  } while (pending.has(id));
  return id;
}

function mutationSafeDeadline(requestTimeoutMs: number) {
  const responseReserveMs = Math.min(250, Math.max(1, Math.floor(requestTimeoutMs / 2)));
  return Date.now() + Math.max(1, requestTimeoutMs - responseReserveMs);
}

function validateOptions(options: StartAttachedGatewayOptions) {
  return Effect.gen(function* () {
    const credentialTtlMs = options.credentialTtlMs ?? defaultCredentialTtlMs;
    const requestTimeoutMs = options.requestTimeoutMs ?? defaultRequestTimeoutMs;
    if (
      !Number.isSafeInteger(credentialTtlMs) ||
      credentialTtlMs < 1 ||
      credentialTtlMs > maximumCredentialTtlMs
    ) {
      return yield* invalidOptions(
        `credentialTtlMs must be an integer between 1 and ${maximumCredentialTtlMs}`,
      );
    }
    if (
      !Number.isSafeInteger(requestTimeoutMs) ||
      requestTimeoutMs < 1 ||
      requestTimeoutMs > maximumRequestTimeoutMs
    ) {
      return yield* invalidOptions(
        `requestTimeoutMs must be an integer between 1 and ${maximumRequestTimeoutMs}`,
      );
    }
    if (options.allowedOrigins.length === 0) {
      return yield* invalidOptions("At least one allowed Studio origin is required");
    }
    for (const origin of options.allowedOrigins) {
      const parsed = yield* Effect.try({
        try: () => new URL(origin),
        catch: () =>
          AttachedGatewayError.make({
            code: "invalid-options",
            message: `Invalid allowed origin: ${origin}`,
          }),
      });
      if (
        parsed.origin !== origin ||
        (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      ) {
        return yield* invalidOptions(`Allowed origin must be an exact HTTP(S) origin: ${origin}`);
      }
    }
    const agent = yield* Schema.decodeUnknownEffect(AttachedClientIdentitySchema)(
      options.agent ?? {
        name: "Lupinum Shape",
        version,
      },
      strictDecodeOptions,
    ).pipe(
      Effect.mapError(() =>
        AttachedGatewayError.make({
          code: "invalid-options",
          message: "Agent identity is malformed",
        }),
      ),
    );
    return {
      agent,
      credentialTtlMs,
      requestTimeoutMs,
    };
  });
}

function invalidOptions(message: string) {
  return Effect.fail(
    AttachedGatewayError.make({
      code: "invalid-options",
      message,
    }),
  );
}
