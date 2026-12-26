import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Effect, Schema } from "effect";
import { strictDecodeOptions } from "@lupinum/shape/schema";
import { AgentPreviewExpiredError, AgentPreviewTokenError, PreviewTokenPayload } from "../protocol";

export type PreviewTokenSigner = {
  readonly decode: (
    token: string,
  ) => Effect.Effect<PreviewTokenPayload, AgentPreviewExpiredError | AgentPreviewTokenError>;
  readonly encode: (payload: PreviewTokenPayload) => string;
};

export function createPreviewTokenSigner(input?: {
  readonly now?: () => number;
  readonly secret?: Uint8Array;
}): PreviewTokenSigner {
  const now = input?.now ?? Date.now;
  const secret = input?.secret ?? randomBytes(32);

  return {
    decode: Effect.fn("Agent.decodePreviewToken")(function* (token: string) {
      const parts = token.split(".");
      const prefix = parts[0];
      const encoded = parts[1];
      const signature = parts[2];
      if (
        parts.length !== 3 ||
        prefix !== "lupinum-preview-v1" ||
        encoded === undefined ||
        signature === undefined ||
        !validSignature(encoded, signature, secret)
      ) {
        return yield* Effect.fail(
          AgentPreviewTokenError.make({
            message: "Preview token is malformed or has an invalid signature",
          }),
        );
      }

      const parsed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
        Buffer.from(encoded, "base64url").toString("utf8"),
        strictDecodeOptions,
      ).pipe(
        Effect.mapError(() =>
          AgentPreviewTokenError.make({
            message: "Preview token payload is invalid",
          }),
        ),
      );
      const payload = yield* Schema.decodeUnknownEffect(PreviewTokenPayload)(
        parsed,
        strictDecodeOptions,
      ).pipe(
        Effect.mapError(() =>
          AgentPreviewTokenError.make({
            message: "Preview token payload is invalid",
          }),
        ),
      );
      if (payload.expiresAt <= now()) {
        return yield* Effect.fail(
          AgentPreviewExpiredError.make({
            expiredAt: payload.expiresAt,
            message: "Preview token has expired; inspect and preview the current document again",
          }),
        );
      }
      return payload;
    }),
    encode: (payload) => {
      const encodedPayload = Schema.encodeUnknownSync(PreviewTokenPayload)(payload);
      const encoded = Buffer.from(JSON.stringify(encodedPayload), "utf8").toString("base64url");
      return `lupinum-preview-v1.${encoded}.${sign(encoded, secret)}`;
    },
  };
}

function validSignature(encoded: string, signature: string, secret: Uint8Array) {
  const expected = Buffer.from(sign(encoded, secret));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function sign(encoded: string, secret: Uint8Array) {
  return createHmac("sha256", secret).update(encoded).digest("base64url");
}
