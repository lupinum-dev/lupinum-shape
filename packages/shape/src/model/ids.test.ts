import { sketchFixture } from "../test/sketchFixture";
import {
  entityId,
  constraintId,
  dimensionalConstraintId,
  dimensionId,
  pointId,
} from "../test/idHelpers";
import { describe, expect, it } from "vitest";
import {
  createIdSerial,
  nextConstraintId,
  nextDimensionId,
  nextEntityId,
  parseEntityId,
  unsafeBrandConstraintId,
  unsafeBrandDimensionId,
  unsafeBrandDimensionalConstraintId,
  unsafeBrandEntityId,
} from "./ids";
import type { SketchState } from "./sketch";

function state(): SketchState {
  return sketchFixture({
    constraints: [
      {
        id: constraintId("c1"),
        targets: [{ entityId: entityId("l1"), kind: "entity" }],
        type: "fixed",
      },
      {
        id: constraintId("dc1"),
        mode: "driving",
        targets: [
          { kind: "point", pointId: pointId("l1:0:start") },
          { kind: "point", pointId: pointId("l1:0:end") },
        ],
        type: "distance",
        value: 10,
      },
    ],
    dimensions: [{ id: dimensionId("d1"), constraintId: dimensionalConstraintId("dc1") }],
    entities: [
      {
        construction: false,
        end: { x: 10, y: 0 },
        id: entityId("l1"),
        kind: "line",
        start: { x: 0, y: 0 },
      },
    ],
  });
}

describe("kernel id parsers", () => {
  it("parses existing entity ids", () => {
    const doc = state();
    expect(parseEntityId("l1", doc)).toEqual({ ok: true, id: entityId("l1") });
  });

  it("rejects ids that do not exist in the document", () => {
    const doc = state();
    const entity = parseEntityId("missing", doc);
    expect(entity.ok).toBe(false);
    if (!entity.ok) expect(entity.error.code).toBe("missing-entity");
  });

  it("rejects empty or non-string ids", () => {
    const doc = state();
    const empty = parseEntityId("", doc);
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error.code).toBe("invalid-id");
  });

  it("brands raw strings via unsafe helpers without runtime cost", () => {
    expect(unsafeBrandEntityId("e7")).toBe("e7");
    expect(unsafeBrandConstraintId("c7")).toBe("c7");
    expect(unsafeBrandDimensionalConstraintId("dc7")).toBe("dc7");
    expect(unsafeBrandDimensionId("d7")).toBe("d7");
  });

  it("increments serial-based id factories with per-kind prefixes", () => {
    const serial = createIdSerial(5);
    expect(nextEntityId(serial)).toBe("e5");
    expect(nextConstraintId(serial)).toBe("c6");
    expect(nextDimensionId(serial)).toBe("d7");
    expect(serial.next).toBe(8);
  });
});
