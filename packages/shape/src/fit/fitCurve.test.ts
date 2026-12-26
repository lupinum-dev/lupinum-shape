import { describe, expect, it } from "vitest";
import { fitCurve } from "./fitCurve";

const kappa = 0.5522847498;

describe("fitCurve", () => {
  it("reads a design tool's quarter circle as an arc of its radius, ends unmoved", () => {
    // How Figma and Illustrator write a quarter of a circle of radius 60 around (0, 0).
    const fit = fitCurve({
      start: { x: 60, y: 0 },
      control1: { x: 60, y: 60 * kappa },
      control2: { x: 60 * kappa, y: 60 },
      end: { x: 0, y: 60 },
    });
    expect(fit.kind).toBe("arc");
    if (fit.kind !== "arc") return;
    expect(fit.center.x).toBeCloseTo(0, 2);
    expect(fit.center.y).toBeCloseTo(0, 2);
    expect(fit.radius).toBeCloseTo(60, 2);
    // The cubic approximation is off by about 0.03 % of the radius.
    expect(fit.deviation).toBeLessThan(60 * 3e-4);
    expect(fit.sweepDirection).toBe("positive");
  });

  it("reads a nearly straight curve as a line", () => {
    const fit = fitCurve({
      start: { x: 0, y: 0 },
      control1: { x: 30, y: 0.01 },
      control2: { x: 70, y: -0.01 },
      end: { x: 100, y: 0 },
    });
    expect(fit).toMatchObject({ kind: "line" });
    expect(fit.deviation).toBeLessThan(0.01);
  });

  it("reports a free curve as far from any arc", () => {
    // An S-curve bends both ways; no single arc follows it.
    const fit = fitCurve({
      start: { x: 0, y: 0 },
      control1: { x: 50, y: -40 },
      control2: { x: 50, y: 40 },
      end: { x: 100, y: 0 },
    });
    expect(fit.deviation).toBeGreaterThan(5);
  });
});
