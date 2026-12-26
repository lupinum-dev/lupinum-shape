import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { strictDecodeOptions } from "@lupinum/shape/schema";
import {
  AttachedPairHelloSchema,
  AttachedProtocolVersion,
  AttachedRequestSchema,
  AttachedResponseSchema,
} from "./attachedProtocol";

describe("attached protocol", () => {
  it.effect("strictly decodes a pairing hello", () =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(AttachedPairHelloSchema)(
        {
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
          studio: { name: "Shape Studio", version: "0.1.0" },
        },
        strictDecodeOptions,
      );
      assert.strictEqual(decoded.type, "pair");
    }),
  );

  it.effect("rejects extra request fields at the wire boundary", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        Schema.decodeUnknownEffect(AttachedRequestSchema)(
          {
            id: "request-1",
            operation: "snapshot",
            payload: {
              proposalId: "snapshot-proposal",
              scope: "inspectWorkspace",
            },
            deadlineAt: Number.MAX_SAFE_INTEGER,
            type: "request",
            unexpected: true,
          },
          strictDecodeOptions,
        ),
      );
      assert.include(String(error), "unexpected");
    }),
  );

  it.effect("roundtrips a structured permission error", () =>
    Effect.gen(function* () {
      const input = {
        error: {
          code: "approval-required",
          message: "User approval is required",
          proposalId: "proposal-1",
        },
        id: "request-1",
        ok: false,
        type: "response",
      } as const;
      const decoded = yield* Schema.decodeUnknownEffect(AttachedResponseSchema)(
        input,
        strictDecodeOptions,
      );
      const encoded = yield* Schema.encodeUnknownEffect(AttachedResponseSchema)(decoded);
      assert.deepStrictEqual(encoded, input);
    }),
  );
});
