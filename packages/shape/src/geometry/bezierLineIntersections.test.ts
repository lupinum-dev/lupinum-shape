import { describe, expect, it } from "vitest";
import {
  intersectionExperimentFixtures,
  intersectionMetamorphisms,
  type ExperimentBezier,
  type ExperimentLine,
  type ExperimentPoint,
} from "../test/intersectionExperimentFixtures";
import {
  cubicBezierPointAt,
  intersectCubicBezierInfiniteLine,
  intersectCubicBezierLine,
  splitCubicBezier,
  type CubicBezierCurve,
} from "./bezierLineIntersections";
import { modelCoordinateTolerance } from "./numericPolicy";
import { collectBezierLineIntersectionEvidence } from "../test/bezierLineIntersectionEvidence";

const bezierFixtures = intersectionExperimentFixtures.filter(
  (fixture) => fixture.kind === "bezier-line",
);

describe("bounded cubic Bezier / line intersections", () => {
  it("retains carrier-Line hits outside the authored segment for Extend", () => {
    const curve: CubicBezierCurve = {
      start: { x: 4, y: -2 },
      control1: { x: 4, y: -1 },
      control2: { x: 4, y: 1 },
      end: { x: 4, y: 2 },
    };
    expect(
      intersectCubicBezierInfiniteLine(curve, {
        start: { x: 0, y: 0 },
        end: { x: 2, y: 0 },
      }),
    ).toMatchObject({
      hits: [{ lineParameter: 2, point: { x: 4, y: 0 } }],
      kind: "intersections",
    });
  });

  it("retains endpoint, repeated tangent, three-root, and logo fixtures", () => {
    const endpoint = resultFor("bezier-line-endpoint-root");
    expect(endpoint).toMatchObject({
      kind: "intersections",
      hits: [{ bezierParameter: 0, lineParameter: 0.5, root: "simple" }],
    });

    const tangent = resultFor("bezier-line-tangent-root");
    expect(tangent).toMatchObject({
      kind: "tangent",
      hits: [{ bezierParameter: 0.5, root: "repeated" }],
    });

    expect(parameters(resultFor("bezier-line-three-roots"))).toEqual([0.2, 0.5, 0.8]);
    const logo = resultFor("logo-ribbon-three-crossings");
    expect(logo.kind).toBe("intersections");
    if (logo.kind !== "intersections") return;
    expect(logo.hits).toHaveLength(3);
    expect(logo.hits.map((hit) => hit.bezierParameter)).toEqual(
      logo.hits.map((hit) => hit.bezierParameter).sort((a, b) => a - b),
    );
  });

  it("deduplicates a repeated root and keeps canonical sorted parameters", () => {
    const fixture = fixtureFor("bezier-line-tangent-root");
    const first = intersectCubicBezierLine(fixture.bezier, fixture.line);
    const second = intersectCubicBezierLine(fixture.bezier, fixture.line);
    expect(first).toEqual(second);
    expect(parameters(first)).toEqual([0.5]);
  });

  it("classifies both sides of the package-owned near-tangent band", () => {
    const fixture = fixtureFor("bezier-line-tangent-root");
    const tolerance = modelCoordinateTolerance([
      fixture.bezier.start,
      fixture.bezier.control1,
      fixture.bezier.control2,
      fixture.bezier.end,
      fixture.line.start,
      fixture.line.end,
    ]);
    const resultAt = (height: number) =>
      intersectCubicBezierLine(fixture.bezier, {
        start: { x: fixture.line.start.x, y: height },
        end: { x: fixture.line.end.x, y: height },
      });

    expect(resultAt(-2 * tolerance)).toEqual({ kind: "miss" });
    expect(resultAt(-0.5 * tolerance).kind).toBe("tangent");
    expect(resultAt(0).kind).toBe("tangent");
    expect(resultAt(0.5 * tolerance).kind).toBe("tangent");
    expect(resultAt(2 * tolerance)).toMatchObject({ hits: [{}, {}], kind: "intersections" });
  });

  it("classifies a collapsed cubic and two collapsed inputs deterministically", () => {
    const point = { x: 4, y: -3 };
    const curve: CubicBezierCurve = {
      start: point,
      control1: point,
      control2: point,
      end: point,
    };
    const line = { start: { x: 0, y: 0 }, end: { x: 1, y: 0 } };
    expect(intersectCubicBezierLine(curve, line)).toEqual({
      geometry: "bezier",
      kind: "degenerate",
    });
    expect(intersectCubicBezierLine(curve, { start: point, end: point })).toEqual({
      geometry: "both",
      kind: "degenerate",
    });
  });

  it("keeps sorted deduplicated hits through every combined adopted transform", () => {
    const evidence = collectBezierLineIntersectionEvidence();
    expect(evidence.transformed).toHaveLength(60);
    for (const { id, result } of evidence.transformed) {
      expect(result.kind, id).toBe("intersections");
      if (result.kind !== "intersections") continue;
      expect(result.hits, id).toHaveLength(3);
      const parameters = result.hits.map((hit) => rounded(hit.bezierParameter));
      expect(parameters[0]).toBeCloseTo(0.2, 4);
      expect(parameters[1]).toBeCloseTo(0.5, 4);
      expect(parameters[2]).toBeCloseTo(0.8, 4);
      expect(new Set(parameters).size).toBe(parameters.length);
      expect(parameters).toEqual([...parameters].sort((first, second) => first - second));
    }
    expect(collectBezierLineIntersectionEvidence().serializedResult).toBe(
      evidence.serializedResult,
    );
  });

  it("preserves curve parameters under adopted translations, scales, rotations, and reflections", () => {
    const fixture = fixtureFor("bezier-line-three-roots");
    const expected = [0.2, 0.5, 0.8];
    for (const translation of intersectionMetamorphisms.translations) {
      expect(
        parameters(
          intersectCubicBezierLine(
            mapBezier(fixture.bezier, (point) => add(point, translation)),
            mapLine(fixture.line, (point) => add(point, translation)),
          ),
        ),
      ).toEqual(expected);
    }
    for (const scale of intersectionMetamorphisms.scales) {
      expect(
        parameters(
          intersectCubicBezierLine(
            mapBezier(fixture.bezier, (point) => multiply(point, scale)),
            mapLine(fixture.line, (point) => multiply(point, scale)),
          ),
        ),
      ).toEqual(expected);
    }
    for (const angle of intersectionMetamorphisms.rotations) {
      expect(
        parameters(
          intersectCubicBezierLine(
            mapBezier(fixture.bezier, (point) => rotate(point, angle)),
            mapLine(fixture.line, (point) => rotate(point, angle)),
          ),
        ),
      ).toEqual(expected);
    }
    expect(
      parameters(
        intersectCubicBezierLine(
          mapBezier(fixture.bezier, (point) => ({ x: -point.x, y: point.y })),
          mapLine(fixture.line, (point) => ({ x: -point.x, y: point.y })),
        ),
      ),
    ).toEqual(expected);
  });

  it("evaluates and splits with exact de Casteljau continuity", () => {
    const fixture = fixtureFor("logo-ribbon-three-crossings");
    const [left, right] = splitCubicBezier(fixture.bezier, 0.35);
    const split = cubicBezierPointAt(fixture.bezier, 0.35);
    expect(left.end).toEqual(split);
    expect(right.start).toEqual(split);
    expect(cubicBezierPointAt(left, 1)).toEqual(cubicBezierPointAt(right, 0));
    expect(cubicBezierPointAt(fixture.bezier, 0)).toEqual(fixture.bezier.start);
    expect(cubicBezierPointAt(fixture.bezier, 1)).toEqual(fixture.bezier.end);
  });

  it("classifies bounded misses, collinear overlap, and degeneracy without caller epsilon", () => {
    const curve: CubicBezierCurve = {
      start: { x: 0, y: 0 },
      control1: { x: 1, y: 0 },
      control2: { x: 2, y: 0 },
      end: { x: 3, y: 0 },
    };
    expect(intersectCubicBezierLine(curve, { start: { x: 0, y: 0 }, end: { x: 3, y: 0 } })).toEqual(
      { kind: "overlap" },
    );
    expect(intersectCubicBezierLine(curve, { start: { x: 0, y: 2 }, end: { x: 3, y: 2 } })).toEqual(
      { kind: "miss" },
    );
    expect(intersectCubicBezierLine(curve, { start: { x: 4, y: 0 }, end: { x: 7, y: 0 } })).toEqual(
      { kind: "miss" },
    );
    expect(intersectCubicBezierLine(curve, { start: { x: 1, y: 1 }, end: { x: 1, y: 1 } })).toEqual(
      { geometry: "line", kind: "degenerate" },
    );
  });

  it("rejects intersections that exist only on the line segment extension", () => {
    const curve: CubicBezierCurve = {
      start: { x: 0, y: -2 },
      control1: { x: 0, y: -1 },
      control2: { x: 0, y: 1 },
      end: { x: 0, y: 2 },
    };
    expect(intersectCubicBezierLine(curve, { start: { x: 2, y: 0 }, end: { x: 4, y: 0 } })).toEqual(
      { kind: "miss" },
    );
  });
});

function fixtureFor(id: string) {
  const fixture = bezierFixtures.find((candidate) => candidate.id === id);
  if (!fixture) throw new Error(`Missing fixture ${id}`);
  return fixture;
}

function resultFor(id: string) {
  const fixture = fixtureFor(id);
  return intersectCubicBezierLine(fixture.bezier, fixture.line);
}

function parameters(result: ReturnType<typeof intersectCubicBezierLine>) {
  if (result.kind !== "intersections" && result.kind !== "tangent") return [];
  return result.hits.map((hit) => rounded(hit.bezierParameter));
}

function rounded(value: number) {
  return Math.round(value * 1e9) / 1e9;
}

function mapBezier(bezier: ExperimentBezier, map: (point: ExperimentPoint) => ExperimentPoint) {
  return {
    start: map(bezier.start),
    control1: map(bezier.control1),
    control2: map(bezier.control2),
    end: map(bezier.end),
  };
}

function mapLine(line: ExperimentLine, map: (point: ExperimentPoint) => ExperimentPoint) {
  return { start: map(line.start), end: map(line.end) };
}

function add(point: ExperimentPoint, offset: ExperimentPoint) {
  return { x: point.x + offset.x, y: point.y + offset.y };
}

function multiply(point: ExperimentPoint, scale: number) {
  return { x: point.x * scale, y: point.y * scale };
}

function rotate(point: ExperimentPoint, angle: number) {
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  return { x: point.x * cosine - point.y * sine, y: point.x * sine + point.y * cosine };
}
