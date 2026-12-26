import { describe, expect, it } from "vitest";
import { createShapeDocument } from "@lupinum/shape/model";
import { sketchFixture } from "../../../../packages/shape/src/test/sketchFixture";
import { entityId } from "../../../../packages/shape/src/test/idHelpers";
import { buildScene } from "./scene";
import { resolveSnap } from "./snapping";

describe("construction line snapping", () => {
  it.each([true, false])("intersects beyond helper endpoints only when infinite=%s", (infinite) => {
    const scene = buildScene(
      createShapeDocument(
        sketchFixture({
          constraints: [],
          dimensions: [],
          entities: [
            {
              id: entityId("helper"),
              kind: "line",
              construction: true,
              ...(infinite ? { infinite: true as const } : {}),
              start: { x: 20, y: 30 },
              end: { x: 30, y: 30 },
            },
            {
              id: entityId("crossing"),
              kind: "line",
              construction: false,
              start: { x: 60, y: 10 },
              end: { x: 60, y: 60 },
            },
          ],
        }),
      ),
    );
    const snap = resolveSnap({
      scene,
      cursor: { x: 60.05, y: 30.05 },
      unitsPerPixel: 0.1,
      settings: { snap: true, tracking: false, grid: false },
      tracked: [],
      gridStep: 1,
    });
    expect(snap.kind).toBe(infinite ? "intersection" : "edge");
    const onHelper = resolveSnap({
      scene,
      cursor: { x: 45, y: 30.05 },
      unitsPerPixel: 0.1,
      settings: { snap: true, tracking: false, grid: false },
      tracked: [],
      gridStep: 1,
    });
    expect(onHelper.kind).toBe(infinite ? "helper" : "free");
  });
});
