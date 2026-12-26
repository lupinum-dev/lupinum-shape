import { entityId } from "../test/idHelpers";
import type { ResolvedArcEntity } from "../model/entity";
import { unsafeBrandPointId } from "../model/ids";
import { resolvedFixture } from "../test/sketchFixture";
import { describe, expect, it } from "vitest";
import { computeEntitiesBounds, computeEntityBounds, paddedBounds } from "./bounds";

describe("geometry bounds", () => {
  it("computes primitive entity bounds", () => {
    expect(
      computeEntityBounds(
        resolvedFixture({
          id: entityId("l1"),
          kind: "line",
          construction: false,
          start: { x: -2, y: 5 },
          end: { x: 4, y: -1 },
        }),
      ),
    ).toEqual({ minX: -2, minY: -1, maxX: 4, maxY: 5 });

    expect(
      computeEntityBounds(
        resolvedFixture({
          id: entityId("c1"),
          kind: "circle",
          construction: false,
          center: { x: 10, y: 20 },
          radius: 3,
        }),
      ),
    ).toEqual({ minX: 7, minY: 17, maxX: 13, maxY: 23 });
  });

  it("includes arc cardinal extrema inside the sweep", () => {
    const bounds = computeEntityBounds(
      resolvedFixture({
        id: entityId("a1"),
        kind: "arc",
        construction: false,
        center: { x: 0, y: 0 },
        radius: 10,
        startAngle: 0,
        endAngle: Math.PI,
      }),
    );

    expect(bounds.minX).toBeCloseTo(-10);
    expect(bounds.minY).toBeCloseTo(0);
    expect(bounds.maxX).toBeCloseTo(10);
    expect(bounds.maxY).toBeCloseTo(10);
  });

  it("uses direction for a major arc across the ±π branch", () => {
    const startAngle = (170 * Math.PI) / 180;
    const endAngle = (-170 * Math.PI) / 180;
    const arc: ResolvedArcEntity = {
      center: { x: 0, y: 0 },
      centerPointId: unsafeBrandPointId("center"),
      construction: false,
      end: { x: Math.cos(endAngle) * 10, y: Math.sin(endAngle) * 10 },
      endAngle,
      endPointId: unsafeBrandPointId("end"),
      id: entityId("branch-crossing-major"),
      kind: "arc",
      radius: 10,
      start: { x: Math.cos(startAngle) * 10, y: Math.sin(startAngle) * 10 },
      startAngle,
      startPointId: unsafeBrandPointId("start"),
      sweepDirection: "negative",
    };
    const bounds = computeEntityBounds(arc);

    expect(bounds.minX).toBeCloseTo(Math.cos(startAngle) * 10);
    expect(bounds.minY).toBeCloseTo(-10);
    expect(bounds.maxX).toBeCloseTo(10);
    expect(bounds.maxY).toBeCloseTo(10);
  });

  it("computes cubic bezier extrema and merged padded bounds", () => {
    const bezier = resolvedFixture({
      id: entityId("b1"),
      kind: "bezier" as const,
      construction: false,
      start: { x: 0, y: 0 },
      control1: { x: 10, y: 40 },
      control2: { x: 20, y: -40 },
      end: { x: 30, y: 0 },
    });

    const bounds = computeEntityBounds(bezier);

    expect(bounds.minX).toBe(0);
    expect(bounds.maxX).toBe(30);
    expect(bounds.minY).toBeLessThan(0);
    expect(bounds.maxY).toBeGreaterThan(0);
    expect(paddedBounds(computeEntitiesBounds([bezier])!, 2)).toEqual({
      minX: bounds.minX - 2,
      minY: bounds.minY - 2,
      maxX: bounds.maxX + 2,
      maxY: bounds.maxY + 2,
    });
  });
});
