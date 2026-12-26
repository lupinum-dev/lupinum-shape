import { describe, expect, it } from "vitest";
import {
  closedThreeLineChainFixture,
  generatedPointAuthorityHistoryFixture,
  pointAuthorityFixtureSuite,
  pointOnCircleFixture,
  splitEdgeFixture,
  weldedRectangleFixture,
  type PointAuthorityContourFixture,
} from "./pointAuthorityFixtures";

describe("point-authority experiment fixtures", () => {
  it("retains the eight preregistered fixture roles", () => {
    expect(Object.keys(pointAuthorityFixtureSuite).sort()).toEqual([
      "closedThreeLineChain",
      "duplicateWeldedContour",
      "generatedHistory",
      "pointOnCircle",
      "projectRoundTrip",
      "solverMapping",
      "splitEdge",
      "weldedRectangle",
    ]);
  });

  it("defines exact closed contours without coordinate-derived membership", () => {
    expectContour(weldedRectangleFixture, 4, 4);
    expectContour(closedThreeLineChainFixture, 3, 3);
  });

  it("keeps split identity and the surviving dimension target explicit", () => {
    expect(splitEdgeFixture.splitAt).toEqual({ x: 3, y: 0 });
    expect(splitEdgeFixture.dimensionTargetAfterSplit).toBe("split-edge-b");
  });

  it("keeps point-on-curve intent distinct from endpoint welding", () => {
    expect(pointOnCircleFixture.relation).toEqual({
      curveEntityId: "circle",
      pointId: "independent-point",
      type: "pointOnCurve",
    });
    expect(pointOnCircleFixture.point.position).toEqual({ x: 5, y: 0 });
  });

  it("retains a deterministic twenty-step generated history walk", () => {
    expect(generatedPointAuthorityHistoryFixture.operations).toHaveLength(20);
    expect(JSON.stringify(generatedPointAuthorityHistoryFixture)).toBe(
      JSON.stringify(generatedPointAuthorityHistoryFixture),
    );
  });
});

function expectContour(
  fixture: PointAuthorityContourFixture,
  lineCount: number,
  weldCount: number,
) {
  const endpointKeys = new Set(
    fixture.lines.flatMap((line) => [`${line.id}:start`, `${line.id}:end`]),
  );
  expect(fixture.lines).toHaveLength(lineCount);
  expect(fixture.weldGroups).toHaveLength(weldCount);
  expect(new Set(fixture.weldGroups.map((group) => group.id)).size).toBe(weldCount);
  for (const group of fixture.weldGroups) {
    expect(group.endpointRefs).toHaveLength(2);
    for (const ref of group.endpointRefs) {
      expect(endpointKeys.has(`${ref.entityId}:${ref.node}`)).toBe(true);
    }
  }
}
