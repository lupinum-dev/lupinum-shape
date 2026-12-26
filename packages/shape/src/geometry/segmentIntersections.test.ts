import { describe, expect, it } from "vitest";
import {
  intersectionExperimentFixtures,
  intersectionMetamorphisms,
} from "../test/intersectionExperimentFixtures";
import { intersectLineSegments, type LineSegment } from "./segmentIntersections";

const crossing: readonly [LineSegment, LineSegment] = [
  { start: { x: -1, y: -1 }, end: { x: 1, y: 1 } },
  { start: { x: -1, y: 1 }, end: { x: 1, y: -1 } },
];

describe("bounded line segment intersections", () => {
  it("returns canonical bounded parameters and is symmetric", () => {
    expect(intersectLineSegments(...crossing)).toEqual({
      hits: [{ firstParameter: 0.5, point: { x: 0, y: 0 }, secondParameter: 0.5 }],
      kind: "intersections",
    });
    const forward = intersectLineSegments(...crossing);
    const reverse = intersectLineSegments(crossing[1], crossing[0]);
    expect(reverse.kind).toBe(forward.kind);
    if (forward.kind !== "intersections" || reverse.kind !== "intersections") return;
    expect(reverse.hits[0].point).toEqual(forward.hits[0].point);
    expect(reverse.hits[0].firstParameter).toBe(forward.hits[0].secondParameter);
    expect(reverse.hits[0].secondParameter).toBe(forward.hits[0].firstParameter);
  });

  it("rejects intersections that exist only on infinite extensions", () => {
    expect(
      intersectLineSegments(
        { start: { x: 0, y: 0 }, end: { x: 1, y: 0 } },
        { start: { x: 2, y: -1 }, end: { x: 2, y: 1 } },
      ),
    ).toEqual({ kind: "miss" });
  });

  it("classifies endpoint contact, overlap, parallel miss, and degeneracy explicitly", () => {
    expect(
      intersectLineSegments(
        { start: { x: 0, y: 0 }, end: { x: 1, y: 0 } },
        { start: { x: 1, y: 0 }, end: { x: 1, y: 1 } },
      ),
    ).toEqual({
      hits: [{ firstParameter: 1, point: { x: 1, y: 0 }, secondParameter: 0 }],
      kind: "intersections",
    });
    const firstOverlap = { start: { x: 0, y: 0 }, end: { x: 2, y: 0 } };
    const secondOverlap = { start: { x: 1, y: 0 }, end: { x: 3, y: 0 } };
    const overlap = intersectLineSegments(firstOverlap, secondOverlap);
    expect(overlap).toEqual({
      firstParameters: [0.5, 1],
      kind: "overlap",
      secondParameters: [0, 0.5],
    });
    const reversedOverlap = intersectLineSegments(secondOverlap, firstOverlap);
    expect(reversedOverlap.kind).toBe("overlap");
    if (overlap.kind === "overlap" && reversedOverlap.kind === "overlap") {
      expect(reversedOverlap.firstParameters).toEqual(overlap.secondParameters);
      expect(reversedOverlap.secondParameters).toEqual(overlap.firstParameters);
    }
    expect(
      intersectLineSegments(
        { start: { x: 0, y: 0 }, end: { x: 1, y: 0 } },
        { start: { x: 0, y: 1 }, end: { x: 1, y: 1 } },
      ),
    ).toEqual({ kind: "miss" });
    expect(
      intersectLineSegments(
        { start: { x: 0, y: 0 }, end: { x: 0, y: 0 } },
        { start: { x: 0, y: 1 }, end: { x: 1, y: 1 } },
      ),
    ).toEqual({ kind: "degenerate", segments: "first" });
  });

  it("keeps overlap ranges canonical when either segment direction reverses", () => {
    const forward = { start: { x: 0, y: 0 }, end: { x: 2, y: 0 } };
    const reversed = { start: { x: 3, y: 0 }, end: { x: 1, y: 0 } };

    expect(intersectLineSegments(forward, reversed)).toEqual({
      firstParameters: [0.5, 1],
      kind: "overlap",
      secondParameters: [0.5, 1],
    });
    expect(intersectLineSegments(reverseSegment(forward), reversed)).toEqual({
      firstParameters: [0, 0.5],
      kind: "overlap",
      secondParameters: [0.5, 1],
    });
    expect(intersectLineSegments(reverseSegment(forward), reverseSegment(reversed))).toEqual({
      firstParameters: [0, 0.5],
      kind: "overlap",
      secondParameters: [0, 0.5],
    });
  });

  it("keeps endpoint parameters canonical when segment directions reverse", () => {
    const horizontal = { start: { x: 0, y: 0 }, end: { x: 1, y: 0 } };
    const vertical = { start: { x: 1, y: 0 }, end: { x: 1, y: 1 } };

    expect(intersectLineSegments(reverseSegment(horizontal), vertical)).toEqual({
      hits: [{ firstParameter: 0, point: { x: 1, y: 0 }, secondParameter: 0 }],
      kind: "intersections",
    });
    expect(intersectLineSegments(horizontal, reverseSegment(vertical))).toEqual({
      hits: [{ firstParameter: 1, point: { x: 1, y: 0 }, secondParameter: 1 }],
      kind: "intersections",
    });
    expect(intersectLineSegments(reverseSegment(horizontal), reverseSegment(vertical))).toEqual({
      hits: [{ firstParameter: 0, point: { x: 1, y: 0 }, secondParameter: 1 }],
      kind: "intersections",
    });
  });

  it("preserves every retained line classification throughout the adopted metamorphic envelope", () => {
    const fixtures = intersectionExperimentFixtures.filter(
      (fixture) => fixture.kind === "line-line",
    );
    expect(fixtures).toHaveLength(5);

    for (const fixture of fixtures) {
      for (const scale of intersectionMetamorphisms.scales) {
        for (const rotation of intersectionMetamorphisms.rotations) {
          for (const reflection of intersectionMetamorphisms.reflections) {
            for (const translation of intersectionMetamorphisms.translations) {
              const transform = (segment: LineSegment): LineSegment => ({
                start: transformPoint(segment.start, scale, rotation, reflection, translation),
                end: transformPoint(segment.end, scale, rotation, reflection, translation),
              });
              const first = transform(fixture.first);
              const second = transform(fixture.second);
              const result = intersectLineSegments(first, second);
              expect(result.kind, fixture.id).toBe(fixture.expectation.kind);
              expect(intersectLineSegments(first, second), fixture.id).toEqual(result);
              const reversedArguments = intersectLineSegments(second, first);
              expect(reversedArguments.kind, fixture.id).toBe(result.kind);

              if (result.kind === "intersections") {
                if (fixture.expectation.kind !== "intersections") {
                  throw new Error(`Fixture ${fixture.id} expected ${fixture.expectation.kind}`);
                }
                expect(result.hits, fixture.id).toHaveLength(fixture.expectation.hitCount);
                expect(reversedArguments.kind).toBe("intersections");
                if (reversedArguments.kind !== "intersections") continue;
                expect(reversedArguments.hits[0].point).toEqual(result.hits[0].point);
                expect(reversedArguments.hits[0].firstParameter).toBeCloseTo(
                  result.hits[0].secondParameter,
                  8,
                );
                expect(reversedArguments.hits[0].secondParameter).toBeCloseTo(
                  result.hits[0].firstParameter,
                  8,
                );
              }
            }
          }
        }
      }
    }
  });
});

function transformPoint(
  point: { readonly x: number; readonly y: number },
  scale: number,
  rotation: number,
  reflection: "x" | "y",
  translation: { readonly x: number; readonly y: number },
) {
  const reflected = reflection === "x" ? { x: point.x, y: -point.y } : { x: -point.x, y: point.y };
  const x = reflected.x * scale;
  const y = reflected.y * scale;
  return {
    x: x * Math.cos(rotation) - y * Math.sin(rotation) + translation.x,
    y: x * Math.sin(rotation) + y * Math.cos(rotation) + translation.y,
  };
}

function reverseSegment(segment: LineSegment): LineSegment {
  return { end: segment.start, start: segment.end };
}
