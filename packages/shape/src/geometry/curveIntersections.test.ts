import { describe, expect, it } from "vitest";
import type { CubicBezierCurve } from "./bezierLineIntersections";
import { cubicBezierPointAt, splitCubicBezier } from "./bezierLineIntersections";
import {
  intersectCubicBezierArc,
  intersectCubicBezierCircle,
  intersectCubicBeziers,
} from "./curveIntersections";

const parabola: CubicBezierCurve = {
  start: { x: -1, y: 1 },
  control1: { x: -1 / 3, y: -1 / 3 },
  control2: { x: 1 / 3, y: -1 / 3 },
  end: { x: 1, y: 1 },
};
const horizontal: CubicBezierCurve = {
  start: { x: -2, y: 0 },
  control1: { x: -2 / 3, y: 0 },
  control2: { x: 2 / 3, y: 0 },
  end: { x: 2, y: 0 },
};
function shift(curve: CubicBezierCurve, y: number): CubicBezierCurve {
  const p = (point: { x: number; y: number }) => ({ x: point.x, y: point.y + y });
  return {
    start: p(curve.start),
    control1: p(curve.control1),
    control2: p(curve.control2),
    end: p(curve.end),
  };
}

describe("cubic intersections", () => {
  // Wrong behavior: subdivision misses a crossing, duplicates a tangency, or accepts a near miss.
  it.each([
    {
      name: "two transverse crossings",
      a: parabola,
      b: shift(horizontal, 0.25),
      expected: [0.25, 0.75],
    },
    { name: "one tangential touch", a: parabola, b: horizontal, expected: [0.5] },
    { name: "shared endpoints", a: parabola, b: shift(horizontal, 1), expected: [0, 1] },
    { name: "near miss", a: parabola, b: shift(horizontal, -1e-5), expected: [] },
    {
      name: "two shallow crossings at large scale",
      a: {
        start: { x: -10000, y: 10000 },
        control1: { x: -10000 / 3, y: -10000 / 3 },
        control2: { x: 10000 / 3, y: -10000 / 3 },
        end: { x: 10000, y: 10000 },
      },
      b: {
        start: { x: -20000, y: 1e-6 },
        control1: { x: -20000 / 3, y: 1e-6 },
        control2: { x: 20000 / 3, y: 1e-6 },
        end: { x: 20000, y: 1e-6 },
      },
      expected: [0.499995, 0.500005],
    },
    {
      name: "opposite curvatures touch",
      a: parabola,
      b: {
        start: { x: -1, y: -1 },
        control1: { x: -1 / 3, y: 1 / 3 },
        control2: { x: 1 / 3, y: 1 / 3 },
        end: { x: 1, y: -1 },
      },
      expected: [0.5],
    },
  ])("refines $name once", ({ a, b, expected }) => {
    const result = intersectCubicBeziers(a, b);
    if (!expected.length) {
      expect(result.kind).toBe("miss");
      return;
    }
    expect(result.kind).toBe("intersections");
    if (result.kind !== "intersections") throw new Error("Expected hits");
    expect(result.hits).toHaveLength(expected.length);
    result.hits.forEach((hit, i) => {
      expect(hit.firstParameter).toBeCloseTo(expected[i]!, 8);
      const p = cubicBezierPointAt(a, hit.firstParameter),
        q = cubicBezierPointAt(b, hit.secondParameter);
      expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeLessThan(2e-9);
    });
    const swapped = intersectCubicBeziers(b, a);
    expect(swapped.kind).toBe(result.kind);
    if (swapped.kind === "intersections") expect(swapped.hits).toHaveLength(expected.length);
  });

  // Wrong behavior: a circle touch is reported twice or a bounded arc keeps an excluded root.
  it.each([
    { name: "two circle crossings", y: 0, count: 2 },
    { name: "circle tangent", y: 1, count: 1 },
    { name: "circle near miss", y: 1.00001, count: 0 },
  ])("finds $name", ({ y, count }) => {
    const curve = shift(horizontal, y);
    const result = intersectCubicBezierCircle(curve, { center: { x: 0, y: 0 }, radius: 1 });
    expect(result.kind === "intersections" ? result.hits.length : 0).toBe(count);
    if (result.kind === "intersections")
      for (const hit of result.hits) expect(Math.hypot(hit.point.x, hit.point.y)).toBeCloseTo(1, 9);
    const arc = intersectCubicBezierArc(curve, {
      center: { x: 0, y: 0 },
      radius: 1,
      startAngle: -Math.PI / 2,
      endAngle: Math.PI / 2,
      sweepDirection: "positive",
    });
    expect(arc.kind === "intersections" ? arc.hits.length : 0).toBe(count === 2 ? 1 : count);
  });

  // Wrong behavior: identical curves exhaust subdivision instead of reporting a coincident boundary.
  it("reports coincident cubics", () => {
    expect(intersectCubicBeziers(parabola, parabola).kind).toBe("overlap");
    expect(
      intersectCubicBeziers(parabola, {
        start: parabola.end,
        control1: parabola.control2,
        control2: parabola.control1,
        end: parabola.start,
      }).kind,
    ).toBe("overlap");
    const first = splitCubicBezier(parabola, 0.75)[0];
    const second = splitCubicBezier(parabola, 0.25)[1];
    expect(intersectCubicBeziers(first, second).kind).toBe("overlap");
  });
});
