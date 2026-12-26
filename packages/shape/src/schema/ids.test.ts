import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import {
  ConstraintIdSchema,
  DimensionIdSchema,
  DimensionalConstraintIdSchema,
  EntityIdSchema,
} from "./ids";
import type { ConstraintId, DimensionId, DimensionalConstraintId, EntityId } from "../model/ids";

function acceptEntityId(id: EntityId) {
  return id;
}

function acceptConstraintId(id: ConstraintId) {
  return id;
}

function acceptDimensionalConstraintId(id: DimensionalConstraintId) {
  return id;
}

function acceptDimensionId(id: DimensionId) {
  return id;
}

describe("branded id schemas", () => {
  it.effect("decodes generated and durable entity ids", () =>
    Effect.gen(function* () {
      const generated = yield* Schema.decodeUnknownEffect(EntityIdSchema)("e42");
      const durable = yield* Schema.decodeUnknownEffect(EntityIdSchema)("line-1");
      const encoded = yield* Schema.encodeUnknownEffect(EntityIdSchema)(durable);

      expect(generated).toBe("e42");
      expect(durable).toBe("line-1");
      expect(acceptEntityId(generated)).toBe("e42");
      expect(acceptEntityId(durable)).toBe("line-1");
      expect(encoded).toBe("line-1");
    }),
  );

  it.effect("rejects an empty entity id", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(Schema.decodeUnknownEffect(EntityIdSchema)(""));
      expect(exit._tag).toBe("Failure");
    }),
  );

  it.effect("decodes durable constraint and dimensional constraint ids", () =>
    Effect.gen(function* () {
      const constraintId = yield* Schema.decodeUnknownEffect(ConstraintIdSchema)("horizontal-main");
      const dimensionalConstraintId = yield* Schema.decodeUnknownEffect(
        DimensionalConstraintIdSchema,
      )("dimension-main");

      expect(constraintId).toBe("horizontal-main");
      expect(dimensionalConstraintId).toBe("dimension-main");
      expect(acceptConstraintId(constraintId)).toBe("horizontal-main");
      expect(acceptDimensionalConstraintId(dimensionalConstraintId)).toBe("dimension-main");
    }),
  );

  it.effect("decodes a durable dimension id", () =>
    Effect.gen(function* () {
      const id = yield* Schema.decodeUnknownEffect(DimensionIdSchema)("height-label");
      expect(id).toBe("height-label");
      expect(acceptDimensionId(id)).toBe("height-label");
    }),
  );
});
