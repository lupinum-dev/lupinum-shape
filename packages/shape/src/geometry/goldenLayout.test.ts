import { describe, expect, it } from "vitest";
import { distance as dist } from "./vector";
import { goldenLayout } from "./goldenLayout";

const phi = (1 + Math.sqrt(5)) / 2;

describe("golden rectangle", () => {
  it.each([
    { name: "down and right", toward: { x: 1, y: 1 } as const },
    { name: "flipped up and left", toward: { x: -1, y: -1 } as const },
  ])(
    "cuts squares that shrink by phi and joins their arcs into one spiral ($name)",
    ({ toward }) => {
      const { arcs, lines } = goldenLayout({ x: 10, y: 20 }, 100, toward, 6);
      expect(dist(lines[1]![0], lines[1]![1])).toBeCloseTo(100 / phi, 9);
      const radii = arcs.map((arc) => dist(arc.center, arc.start));
      radii.forEach((radius, index) => {
        expect(dist(arcs[index]!.center, arcs[index]!.end)).toBeCloseTo(radius, 9);
        if (index > 0) {
          expect(radii[index - 1]! / radius).toBeCloseTo(phi, 6);
          expect(dist(arcs[index - 1]!.end, arcs[index]!.start)).toBeCloseTo(0, 9);
        }
      });
      // A spiral turns one way throughout.
      expect(new Set(arcs.map((arc) => arc.sweep)).size).toBe(1);
    },
  );
});
