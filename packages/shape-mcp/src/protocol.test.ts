import { assert, describe, it } from "@effect/vitest";
import { Schema } from "effect";
import { strictDecodeOptions } from "@lupinum/shape/schema";
import { QueryGeometryInput } from "./protocol";

describe("agent geometry query protocol", () => {
  it("strictly decodes semantic geometry searches", () => {
    const queries: readonly unknown[] = [
      { kind: "nearest", point: { x: 1, y: 2 } },
      { direction: "leftmost", kind: "extreme" },
      { direction: "rightmost", kind: "extreme" },
      { direction: "topmost", kind: "extreme" },
      { direction: "bottommost", kind: "extreme" },
      { kind: "regionMembership", point: { x: 1, y: 2 }, regionId: "region-1" },
    ];
    for (const query of queries) {
      const decoded = Schema.decodeUnknownSync(QueryGeometryInput)({ query }, strictDecodeOptions);
      assert.strictEqual(JSON.stringify(decoded.query), JSON.stringify(query));
    }
  });

  it("rejects malformed or open-ended search input", () => {
    for (const input of [
      { query: { kind: "nearest", point: { x: Number.NaN, y: 0 } } },
      { query: { direction: "center", kind: "extreme" } },
      { query: { kind: "regionMembership", point: { x: 0, y: 0 }, regionId: "" } },
      { query: { extra: true, kind: "nearest", point: { x: 0, y: 0 } } },
    ]) {
      assert.throws(() => Schema.decodeUnknownSync(QueryGeometryInput)(input, strictDecodeOptions));
    }
  });
});
