import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  type CoreCommand,
  createDocument,
  createDocumentEffect,
  DocumentDecodeError,
  executeCommand,
  serializeShapeDocumentEffect,
  validateDocument,
} from "./index";
import * as model from "./model";

describe("public package API", () => {
  it("creates, validates, and executes a command without an application runtime", () => {
    const before = createDocument({ title: "Public API" });
    const command: CoreCommand = {
      type: "createLine",
      payload: {
        construction: false,
        end: { kind: "new", point: { x: 100, y: 0 } },
        start: { kind: "new", point: { x: 0, y: 0 } },
      },
    };

    expect(validateDocument(before)).toEqual({ valid: true, diagnostics: [] });

    const result = executeCommand(before, command, {
      commandId: "public-api-create-line",
      idSerialInitial: 1,
    });

    expect(result.status).toBe("committed");
    expect(result.after.sketch.entities).toHaveLength(1);
    expect(validateDocument(result.after).valid).toBe(true);
  });

  it("rejects invalid document constructor options close to the boundary", () => {
    expect(() => createDocument({ title: "   " })).toThrow(/title/i);
    expect(() => createDocument({ exportSettings: { precision: 13 } })).toThrow(/precision/i);
  });

  it.effect("exposes typed Effect document construction and encoding", () =>
    Effect.gen(function* () {
      const document = yield* createDocumentEffect({ title: "Typed boundary" });
      const json = yield* serializeShapeDocumentEffect(document);
      const error = yield* Effect.flip(createDocumentEffect({ title: "   " }));

      expect(json).toContain('"title": "Typed boundary"');
      expect(error).toBeInstanceOf(DocumentDecodeError);
    }),
  );

  it("does not expose unsafe ID branding or mutable ID generators", () => {
    expect(model).not.toHaveProperty("unsafeBrandEntityId");
    expect(model).not.toHaveProperty("unsafeBrandConstraintId");
    expect(model).not.toHaveProperty("createIdSerial");
    expect(model).not.toHaveProperty("nextEntityId");
  });
});
