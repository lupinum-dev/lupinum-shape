import {
  AttachedProtocolVersion,
  maximumAttachedMessageBytes,
} from "@lupinum/shape-mcp/attached-protocol";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { decodeAttachedFrame, encodeAttachedFrame } from "./attachedTransport";

describe("attached transport boundaries", () => {
  it.effect("strictly decodes protocol frames and rejects excess fields", () =>
    Effect.gen(function* () {
      const message = yield* decodeAttachedFrame(
        JSON.stringify({
          id: "snapshot-1",
          operation: "snapshot",
          payload: {
            proposalId: "snapshot-proposal",
            scope: "inspectWorkspace",
          },
          deadlineAt: Number.MAX_SAFE_INTEGER,
          type: "request",
        }),
      );
      expect(message.type).toBe("request");

      const error = yield* Effect.flip(
        decodeAttachedFrame(
          JSON.stringify({
            extra: true,
            id: "snapshot-2",
            operation: "snapshot",
            payload: {
              proposalId: "snapshot-proposal",
              scope: "inspectWorkspace",
            },
            deadlineAt: Number.MAX_SAFE_INTEGER,
            type: "request",
          }),
        ),
      );
      expect(error).toMatchObject({
        _tag: "AttachedTransportError",
        code: "frame-invalid",
      });
    }),
  );

  it.effect("enforces the configured frame bound before parsing", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        decodeAttachedFrame("x".repeat(maximumAttachedMessageBytes + 1)),
      );
      expect(error).toMatchObject({
        code: "frame-too-large",
      });
    }),
  );

  it.effect("round-trips a valid first-frame pairing hello", () =>
    Effect.gen(function* () {
      const frame = yield* encodeAttachedFrame({
        credential: "a".repeat(43),
        permissions: {
          destructive: "ask",
          file: "deny",
          importExport: "ask",
          read: "allow",
          selection: "allow",
          viewport: "allow",
          write: "ask",
        },
        protocolVersion: AttachedProtocolVersion,
        type: "pair",
        studio: {
          name: "Shape Studio",
          version: "test",
        },
      });
      const decoded = yield* decodeAttachedFrame(frame);
      expect(decoded).toMatchObject({
        credential: "a".repeat(43),
        type: "pair",
      });
    }),
  );
});
