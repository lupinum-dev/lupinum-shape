import type {
  AttachedPairHello,
  AttachedRequest,
  AttachedResponse,
  AttachedWireMessage,
} from "@lupinum/shape-mcp/attached-protocol";
import {
  AttachedWireMessageSchema,
  maximumAttachedMessageBytes,
} from "@lupinum/shape-mcp/attached-protocol";
import { Effect, Schema, FiberSet } from "effect";
import * as Socket from "effect/socket/Socket";
import { strictDecodeOptions } from "@lupinum/shape/schema";

const utf8Encoder = new TextEncoder();
type AttachedPairAccepted = Extract<AttachedWireMessage, { readonly type: "paired" }>;

export class AttachedTransportError extends Schema.TaggedError<AttachedTransportError>()(
  "AttachedTransportError",
  {
    cause: Schema.optionalKey(Schema.Defect()),
    code: Schema.Literals([
      "connection-failed",
      "frame-invalid",
      "frame-too-large",
      "pair-rejected",
      "protocol-violation",
    ]),
    message: Schema.String,
  },
) {}

export const decodeAttachedFrame = Effect.fn("AttachedTransport.decodeFrame")(function* (
  frame: string,
) {
  const byteLength = utf8Encoder.encode(frame).byteLength;
  if (byteLength > maximumAttachedMessageBytes) {
    return yield* AttachedTransportError.make({
      code: "frame-too-large",
      message: `Attached frame exceeds ${maximumAttachedMessageBytes} bytes`,
    });
  }

  const parsed = yield* Effect.try({
    try: (): unknown => JSON.parse(frame),
    catch: (cause) =>
      AttachedTransportError.make({
        cause,
        code: "frame-invalid",
        message: "Attached frame is not valid JSON",
      }),
  });

  return yield* Schema.decodeUnknownEffect(AttachedWireMessageSchema)(
    parsed,
    strictDecodeOptions,
  ).pipe(
    Effect.mapError((cause) =>
      AttachedTransportError.make({
        cause,
        code: "frame-invalid",
        message: "Attached frame does not match the protocol",
      }),
    ),
  );
});

export const encodeAttachedFrame = Effect.fn("AttachedTransport.encodeFrame")(function* (
  message: AttachedWireMessage,
) {
  const encoded = yield* Schema.encodeUnknownEffect(AttachedWireMessageSchema)(message).pipe(
    Effect.mapError((cause) =>
      AttachedTransportError.make({
        cause,
        code: "protocol-violation",
        message: "Outgoing attached message does not match the protocol",
      }),
    ),
  );
  const frame = yield* Effect.try({
    try: () => JSON.stringify(encoded),
    catch: (cause) =>
      AttachedTransportError.make({
        cause,
        code: "protocol-violation",
        message: "Outgoing attached message could not be encoded",
      }),
  });
  if (utf8Encoder.encode(frame).byteLength > maximumAttachedMessageBytes) {
    return yield* AttachedTransportError.make({
      code: "frame-too-large",
      message: `Outgoing attached frame exceeds ${maximumAttachedMessageBytes} bytes`,
    });
  }
  return frame;
});

const isNormalClose = (error: unknown) =>
  Socket.isSocketError(error) &&
  error.reason._tag === "SocketCloseError" &&
  error.reason.code === 1000;

export type AttachedSocketCallbacks<R, E> = {
  readonly handleRequest: (request: AttachedRequest) => Effect.Effect<AttachedResponse, E, R>;
  readonly onPaired: (accepted: AttachedPairAccepted) => Effect.Effect<void, E, R>;
};

export const runAttachedSocket = Effect.fn("AttachedTransport.runSocket")(function* <R, E>(
  endpoint: string,
  hello: AttachedPairHello,
  callbacks: AttachedSocketCallbacks<R, E>,
) {
  const socket = yield* Socket.makeWebSocket(endpoint, { openTimeout: 10_000 });
  const helloFrame = yield* encodeAttachedFrame(hello);

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const { write } = yield* socket.writer;
      let paired = false;

      const send = Effect.fn("AttachedTransport.send")(function* (message: AttachedWireMessage) {
        const frame = yield* encodeAttachedFrame(message);
        yield* write(frame);
      });

      // A request may wait for the person at the Studio, so each one runs beside the reader.
      const requests = yield* FiberSet.make<
        void,
        AttachedTransportError | E | Socket.SocketError
      >();

      const receive = Effect.fn("AttachedTransport.receive")(function* (frame: string) {
        const message = yield* decodeAttachedFrame(frame);
        switch (message.type) {
          case "paired": {
            if (paired) {
              return yield* AttachedTransportError.make({
                code: "protocol-violation",
                message: "Gateway sent more than one pairing acceptance",
              });
            }
            paired = true;
            yield* callbacks.onPaired(message);
            return;
          }
          case "pair-rejected":
            return yield* AttachedTransportError.make({
              code: "pair-rejected",
              message: message.message,
            });
          case "request": {
            if (!paired) {
              return yield* AttachedTransportError.make({
                code: "protocol-violation",
                message: "Gateway sent a request before pairing completed",
              });
            }
            yield* FiberSet.run(
              requests,
              callbacks.handleRequest(message).pipe(Effect.flatMap(send)),
            );
            return;
          }
          case "pair":
          case "response":
            return yield* AttachedTransportError.make({
              code: "protocol-violation",
              message: `Gateway sent unexpected "${message.type}" message`,
            });
        }
      });

      const pull = yield* Socket.readerString(socket);
      yield* write(helloFrame);
      yield* pull.pipe(
        Effect.flatMap((frames) => Effect.forEach(frames, receive, { discard: true })),
        Effect.forever,
        Effect.raceFirst(FiberSet.join(requests)),
      );
    }),
  ).pipe(
    // Every close ends the reader with an error; 1000 is the gateway saying goodbye.
    Effect.catchIf(isNormalClose, () => Effect.void),
    Effect.mapError((error) =>
      Socket.isSocketError(error)
        ? AttachedTransportError.make({
            cause: error,
            code: "connection-failed",
            message: error.message,
          })
        : error,
    ),
  );
});
