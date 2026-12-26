import { describe, expect, it } from "vitest";
import { modelCoordinateEnvelope } from "../geometry/numericPolicy";
import { adoptedMetamorphicTransforms } from "./adoptedMetamorphicTransforms";

describe("adopted metamorphic transforms", () => {
  it("places every retained fixture entirely inside the coordinate envelope", () => {
    const fixture = [
      { x: -2, y: -1 },
      { x: 2, y: 1 },
    ];
    const transforms = adoptedMetamorphicTransforms(fixture);
    expect(transforms.length).toBeGreaterThan(0);
    expect(transforms.some((transform) => transform.id.includes("scale=0.0001"))).toBe(true);
    expect(transforms.some((transform) => transform.id.includes("placement=ne"))).toBe(true);
    for (const transform of transforms) {
      for (const point of fixture.map(transform.map)) {
        expect(Math.abs(point.x), transform.id).toBeLessThanOrEqual(modelCoordinateEnvelope);
        expect(Math.abs(point.y), transform.id).toBeLessThanOrEqual(modelCoordinateEnvelope);
      }
    }
  });
});
