import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import {
  EditBlockedByFixedDiagnostic,
  EditBlockedByLockDiagnostic,
  LockDiagnosticSchema,
} from "./lockDiagnostics";

describe("lock diagnostics", () => {
  it.effect("decodes blocked_by_lock with a node kind", () =>
    Effect.gen(function* () {
      const value = yield* Schema.decodeUnknownEffect(LockDiagnosticSchema)({
        _tag: "edit.blocked_by_lock",
        entityId: "e1",
        node: "end",
        message: "Endpoint is locked",
      });

      expect(value._tag).toBe("edit.blocked_by_lock");
      if (value._tag === "edit.blocked_by_lock") {
        expect(value.node).toBe("end");
      }
    }),
  );

  it.effect("decodes blocked_by_fixed with a constraint ref", () =>
    Effect.gen(function* () {
      const value = yield* Schema.decodeUnknownEffect(LockDiagnosticSchema)({
        _tag: "edit.blocked_by_fixed",
        entityId: "e2",
        constraintId: "c7",
        message: "Entity is fixed by constraint",
      });

      expect(value._tag).toBe("edit.blocked_by_fixed");
      if (value._tag === "edit.blocked_by_fixed") {
        expect(value.constraintId).toBe("c7");
      }
    }),
  );

  it.effect("rejects an unknown tag", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        Schema.decodeUnknownEffect(LockDiagnosticSchema)({
          _tag: "edit.blocked_for_lulz",
          entityId: "e1",
          message: "bogus",
        }),
      );

      expect(exit._tag).toBe("Failure");
    }),
  );

  it.effect("constructs diagnostics through the schema class", () =>
    Effect.sync(() => {
      const fixed = new EditBlockedByFixedDiagnostic({
        entityId: "e1" as never,
        message: "Fixed",
      });
      const locked = new EditBlockedByLockDiagnostic({
        entityId: "e1" as never,
        message: "Locked",
      });

      expect(fixed._tag).toBe("edit.blocked_by_fixed");
      expect(locked._tag).toBe("edit.blocked_by_lock");
    }),
  );
});
