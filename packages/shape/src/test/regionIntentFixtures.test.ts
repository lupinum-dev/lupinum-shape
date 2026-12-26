import { describe, expect, it } from "vitest";
import {
  rejectedRegionContours,
  regionIntentFixtures,
  regionRepairFixture,
} from "./regionIntentFixtures";

describe("region intent fixtures", () => {
  it("retains outer, hole, disjoint, nested-island, mixed-curve, and fill-rule cases", () => {
    expect(regionIntentFixtures.map((fixture) => fixture.id)).toEqual([
      "single-outer",
      "outer-with-hole-evenodd",
      "outer-with-hole-nonzero",
      "two-disjoint-regions",
      "nested-island",
      "mixed-line-arc-bezier",
    ]);
  });

  it("retains explicit invalid topology and repair evidence", () => {
    expect(rejectedRegionContours.map((contour) => contour.id)).toEqual([
      "open",
      "zero-area",
      "self-intersecting",
      "shared-edge",
    ]);
    expect(regionRepairFixture.replacementEntityIds).toHaveLength(2);
  });

  it("uses entity identity only as a contour seed input, not a coordinate copy", () => {
    for (const fixture of regionIntentFixtures) {
      expect(JSON.stringify(fixture)).not.toContain('"x"');
      expect(JSON.stringify(fixture)).not.toContain('"y"');
      expect(fixture.intent).toHaveLength(fixture.expectedRegionCount);
    }
  });
});
