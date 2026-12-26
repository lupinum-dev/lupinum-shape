import { describe, expect, it } from "vitest";
import { Effect, Schema } from "effect";
import { DiagnosticSchema, diagnosticCodes } from "./diagnostic";

function diagnostic(code: (typeof diagnosticCodes)[number]) {
  return {
    code,
    message: "Diagnostic message",
    severity: "error",
  };
}

describe("diagnostic schema", () => {
  it("round-trips every supported diagnostic code", async () =>
    Effect.runPromise(
      Effect.gen(function* () {
        for (const code of diagnosticCodes) {
          const input = diagnostic(code);
          const decoded = yield* Schema.decodeUnknownEffect(DiagnosticSchema)(input);
          const encoded = yield* Schema.encodeUnknownEffect(DiagnosticSchema)(decoded);

          expect(decoded.code).toBe(code);
          expect(encoded).toEqual(input);
        }
      }),
    ));

  it("decodes branded id refs and repair hints without changing JSON", async () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const input = {
          code: "fixed-geometry",
          constraintId: "c1",
          entityId: "e1",
          message: "Entity is fixed",
          repair: {
            command: {
              kind: "deleteSelection",
              selection: [{ entityId: "e1", kind: "entity" }],
            },
            label: "Delete fixed entity",
            tone: "danger",
          },
          severity: "warning",
        };

        const decoded = yield* Schema.decodeUnknownEffect(DiagnosticSchema)(input);
        const encoded = yield* Schema.encodeUnknownEffect(DiagnosticSchema)(decoded);

        expect(decoded.code).toBe("fixed-geometry");
        expect(decoded.repair).toEqual(input.repair);
        expect(encoded).toEqual(input);
      }),
    ));

  it("rejects malformed diagnostic references", async () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          Schema.decodeUnknownEffect(DiagnosticSchema)({
            code: "fixed-geometry",
            entityId: "",
            message: "Entity is fixed",
            severity: "error",
          }),
        );

        expect(exit._tag).toBe("Failure");
      }),
    ));
});
