import { describe, expect, it } from "vitest";
import { createStudio } from "../state/studio";
import { handleOf, handlePoint } from "./handles";

describe("curve handles", () => {
  it("reads and sets a handle by length and an angle counter-clockwise on screen", () => {
    const studio = createStudio();
    studio.newDocument();
    studio.run({
      payload: {
        construction: false,
        control1: { kind: "new", point: { x: 40, y: 0 } },
        control2: { kind: "new", point: { x: 100, y: 20 } },
        end: { kind: "new", point: { x: 100, y: 60 } },
        start: { kind: "new", point: { x: 0, y: 0 } },
      },
      type: "createBezier",
    });
    const control = studio.doc.value.sketch.points.find((point) => point.x === 40)!;
    const handle = handleOf(studio.scene.value, control.id)!;
    expect(handle.length).toBeCloseTo(40, 9);
    expect(handle.angle).toBeCloseTo(0, 9);

    // 90° points up on screen: model y gets smaller.
    const up = handlePoint(handle, 30, 90);
    expect(up.x).toBeCloseTo(0, 9);
    expect(up.y).toBeCloseTo(-30, 9);
  });
});
