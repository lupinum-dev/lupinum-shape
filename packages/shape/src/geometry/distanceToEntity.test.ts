import { describe, expect, it } from "vitest";
import { entityId } from "../test/idHelpers";
import { resolvedFixture } from "../test/sketchFixture";
import { unsafeBrandPointId } from "../model/ids";
import type { ResolvedSketchEntity } from "../model/entity";
import { distanceToPiece, distanceToResolvedEntity } from "./distanceToEntity";

describe("distanceToResolvedEntity", () => {
  it("measures Lines and Circles exactly", () => {
    const line = resolvedFixture({
      construction: false,
      end: { x: 10, y: 0 },
      id: entityId("distance-line"),
      kind: "line",
      start: { x: 0, y: 0 },
    });
    const circle = resolvedFixture({
      center: { x: 0, y: 0 },
      construction: false,
      id: entityId("distance-circle"),
      kind: "circle",
      radius: 5,
    });

    expect(distanceToResolvedEntity({ x: 5, y: 3 }, line)).toBe(3);
    expect(distanceToResolvedEntity({ x: 8, y: 0 }, circle)).toBe(3);
  });

  it.each([
    ["on the drawn side", { x: -100, y: 0 }, 0],
    ["on the missing quarter", { x: 100 * Math.SQRT1_2, y: 100 * Math.SQRT1_2 }, 76.5366864730179],
  ])("follows the direction of an Arc: %s", (_, point, distance) => {
    const arc = {
      center: { x: 0, y: 0 },
      construction: false,
      end: { x: 0, y: 100 },
      endAngle: Math.PI / 2,
      endPointId: unsafeBrandPointId("b"),
      id: entityId("arc"),
      kind: "arc",
      radius: 100,
      start: { x: 100, y: 0 },
      startAngle: 0,
      startPointId: unsafeBrandPointId("a"),
      sweepDirection: "negative",
    } as const satisfies Partial<ResolvedSketchEntity>;
    expect(distanceToResolvedEntity(point, arc as unknown as ResolvedSketchEntity)).toBeCloseTo(
      distance,
      9,
    );
  });

  it("measures to the curve itself, not to samples of it", () => {
    const ellipse = resolvedFixture({
      center: { x: 0, y: 0 },
      construction: false,
      id: entityId("distance-ellipse"),
      kind: "ellipse",
      radiusX: 5,
      radiusY: 10,
    });
    // 3 outwards along the normal of the point at 40°.
    const at = { x: 5 * Math.cos(0.7), y: 10 * Math.sin(0.7) };
    const normal = { x: Math.cos(0.7) / 5, y: Math.sin(0.7) / 10 };
    const length = Math.hypot(normal.x, normal.y);
    const outside = { x: at.x + (3 * normal.x) / length, y: at.y + (3 * normal.y) / length };
    expect(distanceToResolvedEntity(outside, ellipse)).toBeCloseTo(3, 9);
    expect(distanceToResolvedEntity({ x: 0, y: 0 }, ellipse)).toBeCloseTo(5, 9);

    const curve = {
      control1: { x: 0, y: 30 },
      control2: { x: 100, y: 30 },
      end: { x: 100, y: 0 },
      kind: "bezier",
      start: { x: 0, y: 0 },
    } as const;
    expect(distanceToPiece({ x: 50, y: 40 }, curve)).toBeCloseTo(17.5, 9);
  });
});
