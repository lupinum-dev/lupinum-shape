import { describe, expect, it } from "vitest";
import { modelCoordinateTolerance } from "./numericPolicy";
import {
  intersectionExperimentFixtures,
  type ExperimentCircle,
  type ExperimentLine,
} from "../test/intersectionExperimentFixtures";
import {
  intersectCircles,
  intersectInfiniteLineCircle,
  intersectLineCircle,
  type IntersectionCircle,
} from "./circleIntersections";
import type { LineSegment } from "./segmentIntersections";

describe("bounded line/circle intersections", () => {
  it("retains carrier-Line hits outside the authored segment for Extend", () => {
    expect(
      intersectInfiniteLineCircle(
        { start: { x: 0, y: 0 }, end: { x: 2, y: 0 } },
        { center: { x: 5, y: 0 }, radius: 1 },
      ),
    ).toMatchObject({
      hits: [
        { point: { x: 4, y: 0 }, segmentParameter: 2 },
        { point: { x: 6, y: 0 }, segmentParameter: 3 },
      ],
      kind: "intersections",
    });
  });

  it("returns canonical segment/circle parameters in deterministic segment order", () => {
    expect(
      intersectLineCircle(
        { start: { x: -2, y: 0 }, end: { x: 2, y: 0 } },
        { center: { x: 0, y: 0 }, radius: 1 },
      ),
    ).toEqual({
      hits: [
        { circleParameter: 0.5, point: { x: -1, y: 0 }, segmentParameter: 0.25 },
        { circleParameter: 0, point: { x: 1, y: 0 }, segmentParameter: 0.75 },
      ],
      kind: "intersections",
    });
  });

  it("classifies retained fixtures and bounded single hits", () => {
    const fixtures = intersectionExperimentFixtures.filter(
      (fixture) => fixture.kind === "line-circle",
    );
    expect(fixtures).toHaveLength(4);
    for (const fixture of fixtures) {
      const result = intersectLineCircle(fixture.line, fixture.circle);
      expect(result.kind, fixture.id).toBe(fixture.expectation.kind);
      if (result.kind === "intersections" && fixture.expectation.kind === "intersections") {
        expect(result.hits, fixture.id).toHaveLength(fixture.expectation.hitCount);
      }
    }
    const bounded = intersectLineCircle(
      { start: { x: 0, y: 0 }, end: { x: 2, y: 0 } },
      { center: { x: 0, y: 0 }, radius: 1 },
    );
    expect(bounded.kind).toBe("intersections");
    if (bounded.kind === "intersections") expect(bounded.hits).toHaveLength(1);
  });

  it("uses the package near-tangent band and reports degeneracy explicitly", () => {
    const circle = { center: { x: 0, y: 0 }, radius: 1 };
    const tolerance = modelCoordinateTolerance([circle.center, { x: 0, y: 1 }], circle.radius);
    expect(
      intersectLineCircle(
        { start: { x: -2, y: 1 + tolerance / 2 }, end: { x: 2, y: 1 + tolerance / 2 } },
        circle,
      ).kind,
    ).toBe("tangent");
    expect(
      intersectLineCircle(
        { start: { x: -2, y: 1 + tolerance * 4 }, end: { x: 2, y: 1 + tolerance * 4 } },
        circle,
      ).kind,
    ).toBe("miss");
    expect(
      intersectLineCircle(
        { start: { x: 0, y: 0 }, end: { x: 0, y: 0 } },
        { center: { x: 0, y: 0 }, radius: 0 },
      ),
    ).toEqual({ geometry: "both", kind: "degenerate" });
  });
});

describe("circle/circle intersections", () => {
  it("classifies retained fixtures with deterministic point ordering", () => {
    const fixtures = intersectionExperimentFixtures.filter(
      (fixture) => fixture.kind === "circle-circle",
    );
    expect(fixtures).toHaveLength(4);
    for (const fixture of fixtures) {
      const result = intersectCircles(fixture.first, fixture.second);
      expect(result.kind, fixture.id).toBe(fixture.expectation.kind);
      if (result.kind === "intersections" && fixture.expectation.kind === "intersections") {
        expect(result.hits, fixture.id).toHaveLength(fixture.expectation.hitCount);
        expect(result.hits[0]!.point.y).toBeLessThan(result.hits[1]!.point.y);
      }
    }
  });

  it("is symmetric under argument reversal, including canonical parameters", () => {
    const first = { center: { x: 0, y: 0 }, radius: 2 };
    const second = { center: { x: 2, y: 0 }, radius: 2 };
    const forward = intersectCircles(first, second);
    const reverse = intersectCircles(second, first);
    expect(reverse.kind).toBe(forward.kind);
    if (forward.kind !== "intersections" || reverse.kind !== "intersections") return;
    for (let index = 0; index < forward.hits.length; index += 1) {
      expectPointClose(reverse.hits[index]!.point, forward.hits[index]!.point);
      expect(reverse.hits[index]!.firstCircleParameter).toBeCloseTo(
        forward.hits[index]!.secondCircleParameter,
        12,
      );
      expect(reverse.hits[index]!.secondCircleParameter).toBeCloseTo(
        forward.hits[index]!.firstCircleParameter,
        12,
      );
    }
  });

  it("classifies external/internal tangent bands, overlap, and degeneracy", () => {
    const first = { center: { x: 0, y: 0 }, radius: 2 };
    const tolerance = modelCoordinateTolerance([first.center, { x: 3, y: 0 }], 2);
    expect(
      intersectCircles(first, { center: { x: 3 + tolerance / 2, y: 0 }, radius: 1 }).kind,
    ).toBe("tangent");
    expect(
      intersectCircles(first, { center: { x: 1 + tolerance / 2, y: 0 }, radius: 1 }).kind,
    ).toBe("tangent");
    expect(intersectCircles(first, first)).toEqual({ kind: "overlap" });
    expect(intersectCircles({ ...first, radius: 0 }, { ...first, radius: -1 })).toEqual({
      circles: "both",
      kind: "degenerate",
    });
  });
});

describe("circle intersection metamorphisms", () => {
  it("preserves all retained line/circle and circle/circle classifications over 300 transforms", () => {
    const fixtures = intersectionExperimentFixtures.filter(
      (fixture) => fixture.kind === "line-circle" || fixture.kind === "circle-circle",
    );
    const transforms = generatedTransforms(300);
    expect(transforms).toHaveLength(300);
    for (const fixture of fixtures) {
      for (const transform of transforms) {
        if (fixture.kind === "line-circle") {
          const result = intersectLineCircle(
            transformLine(fixture.line, transform),
            transformCircle(fixture.circle, transform),
          );
          expect(result.kind, `${fixture.id}:${transform.id}`).toBe(fixture.expectation.kind);
        } else {
          const first = transformCircle(fixture.first, transform);
          const second = transformCircle(fixture.second, transform);
          const result = intersectCircles(first, second);
          expect(result.kind, `${fixture.id}:${transform.id}`).toBe(fixture.expectation.kind);
          expect(
            intersectCircles(second, first).kind,
            `${fixture.id}:${transform.id}:reverse`,
          ).toBe(result.kind);
        }
      }
    }
  });
});

type Transform = {
  readonly cosine: number;
  readonly id: number;
  readonly reflect: boolean;
  readonly scale: number;
  readonly sine: number;
  readonly translation: { readonly x: number; readonly y: number };
};

function generatedTransforms(count: number): readonly Transform[] {
  let state = 0x5eed_2026;
  const random = () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
  return Array.from({ length: count }, (_, id) => {
    const angle = random() * Math.PI * 2;
    return {
      cosine: Math.cos(angle),
      id,
      reflect: id % 2 === 0,
      scale: 10 ** (-4 + random() * 10),
      sine: Math.sin(angle),
      translation: { x: (random() * 2 - 1) * 1e6, y: (random() * 2 - 1) * 1e6 },
    };
  });
}

function transformLine(line: ExperimentLine, transform: Transform): LineSegment {
  return { start: transformPoint(line.start, transform), end: transformPoint(line.end, transform) };
}

function transformCircle(circle: ExperimentCircle, transform: Transform): IntersectionCircle {
  return {
    center: transformPoint(circle.center, transform),
    radius: circle.radius * transform.scale,
  };
}

function transformPoint(point: { readonly x: number; readonly y: number }, transform: Transform) {
  const reflectedX = transform.reflect ? -point.x : point.x;
  const x = reflectedX * transform.scale;
  const y = point.y * transform.scale;
  return {
    x: x * transform.cosine - y * transform.sine + transform.translation.x,
    y: x * transform.sine + y * transform.cosine + transform.translation.y,
  };
}

function expectPointClose(
  actual: { readonly x: number; readonly y: number },
  expected: { readonly x: number; readonly y: number },
) {
  expect(actual.x).toBeCloseTo(expected.x, 12);
  expect(actual.y).toBeCloseTo(expected.y, 12);
}
