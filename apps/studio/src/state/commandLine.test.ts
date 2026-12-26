import { describe, expect, it } from "vitest";
import { typedPoint } from "./commandLine";

describe("typed point input", () => {
  const anchor = { x: 10, y: 20 };
  it.each([
    ["30,40", { x: 30, y: 40 }],
    ["@36,0", { x: 46, y: 20 }],
    // Model y points down, so a polar angle of 90° goes up on screen.
    ["@36<90", { x: 10, y: -16 }],
    ["@10<180", { x: 0, y: 20 }],
  ])("%s", (text, expected) => {
    const point = typedPoint(text, anchor);
    expect(point).not.toBe("no-anchor");
    expect(point).not.toBeNull();
    const { x, y } = point as { x: number; y: number };
    expect(x).toBeCloseTo(expected.x, 9);
    expect(y).toBeCloseTo(expected.y, 9);
  });

  it("asks for a first point before a relative one", () => {
    expect(typedPoint("@36,0", undefined)).toBe("no-anchor");
  });
});
