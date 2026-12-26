import { describe, expect, it } from "vitest";
import { topologyToleranceMatrix } from "./topologyToleranceMatrix";

describe("topology tolerance result matrix", () => {
  it("keeps every adopted and deferred GW-16 case explicit and unique", () => {
    const ids = topologyToleranceMatrix.map((entry) => entry.caseId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([
      "zero-length-line",
      "coordinate-coincident-distinct-points",
      "overlapping-line-segments",
      "self-intersecting-region",
      "line-split-endpoint-band",
      "line-split-supported-interior",
      "near-tangent-supported-pairs",
      "bezier-arc-and-bezier-bezier",
      "excessive-fillet",
      "collapsing-offset",
    ]);
    expect(topologyToleranceMatrix.filter((entry) => entry.status === "deferred")).toHaveLength(1);
    for (const entry of topologyToleranceMatrix) {
      expect(entry.operation.trim(), entry.caseId).not.toBe("");
      expect(entry.result.trim(), entry.caseId).not.toBe("");
    }
  });
});
