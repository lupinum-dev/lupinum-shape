import { describe, expect, it } from "vitest";
import type { PointId, SketchPoint } from "@lupinum/shape/model";
import { createStudio } from "../../state/studio";
import { PenTool } from "./penTool";
import type { Pointer } from "./types";

/** A pointer at a model point; one model unit is one screen pixel here. */
function pointer(world: SketchPoint, pointId?: PointId, alt = false, mod = false): Pointer {
  return {
    alt,
    hit: null,
    mod,
    screen: world,
    shift: false,
    snap: {
      guides: [],
      kind: pointId ? "endpoint" : "free",
      label: "",
      point: world,
      ...(pointId ? { pointId } : {}),
    },
    world,
  };
}

describe("pen", () => {
  it("closes a smooth outline with a plain click on the first point, joined without kinks", () => {
    const studio = createStudio();
    studio.newDocument();
    const pen = new PenTool(studio.host);
    const dragPoint = (at: SketchPoint, handle: SketchPoint, pointId?: PointId) => {
      pen.down(pointer(at, pointId));
      pen.move(pointer(handle));
      pen.up(pointer(handle));
    };
    dragPoint({ x: 0, y: -40 }, { x: 24, y: -40 });
    dragPoint({ x: 40, y: 0 }, { x: 40, y: 24 });
    dragPoint({ x: 0, y: 40 }, { x: -24, y: 40 });
    dragPoint({ x: -40, y: 0 }, { x: -40, y: -24 });
    const start = studio.doc.value.sketch.points.find((point) => point.x === 0 && point.y === -40)!;
    pen.down(pointer({ x: 0, y: -40 }, start.id));
    pen.up(pointer({ x: 0, y: -40 }, start.id));

    const scene = studio.scene.value;
    expect(scene.entities.map((entity) => entity.kind)).toEqual([
      "bezier",
      "bezier",
      "bezier",
      "bezier",
    ]);
    expect(scene.loops).toHaveLength(1);
    expect(
      scene.doc.sketch.constraints.filter((constraint) => constraint.type === "tangent"),
    ).toHaveLength(4);
  });

  it("draws a straight edge after a plain click, also on a smooth point clicked again", () => {
    const studio = createStudio();
    studio.newDocument();
    const pen = new PenTool(studio.host);
    const click = (at: SketchPoint) => {
      pen.down(pointer(at));
      pen.up(pointer(at));
    };
    click({ x: 0, y: 0 });
    click({ x: 30, y: 0 });
    pen.down(pointer({ x: 60, y: 30 }));
    pen.move(pointer({ x: 60, y: 50 }));
    pen.up(pointer({ x: 60, y: 50 }));
    click({ x: 60, y: 30 });
    click({ x: 90, y: 30 });
    // A tiny segment, three pixels long, is a segment, not a click on the last point.
    click({ x: 90 + 3 * studio.host.unitsPerPixel(), y: 30 });
    expect(studio.scene.value.entities.map((entity) => entity.kind)).toEqual([
      "line",
      "bezier",
      "line",
      "line",
    ]);
  });

  it("keeps the incoming edge straight and the point a corner on an ⌥-drag", () => {
    const studio = createStudio();
    studio.newDocument();
    const pen = new PenTool(studio.host);
    pen.down(pointer({ x: 0, y: 0 }));
    pen.up(pointer({ x: 0, y: 0 }));
    pen.down(pointer({ x: 30, y: 0 }, undefined, true));
    pen.move(pointer({ x: 30, y: 20 }, undefined, true));
    pen.up(pointer({ x: 30, y: 20 }, undefined, true));
    pen.down(pointer({ x: 60, y: 30 }));
    pen.up(pointer({ x: 60, y: 30 }));

    expect(studio.scene.value.entities.map((entity) => entity.kind)).toEqual(["line", "bezier"]);
    expect(studio.doc.value.sketch.constraints.some((c) => c.type === "tangent")).toBe(false);
  });

  it("closes on a click on the first point with snapping off, past another point there", () => {
    const studio = createStudio();
    studio.newDocument();
    // Another shape's corner on the same spot as the path's first point.
    studio.run({
      payload: {
        construction: false,
        end: { kind: "new", point: { x: -30, y: 0 } },
        start: { kind: "new", point: { x: 0, y: 0 } },
      },
      type: "createLine",
    });
    const pen = new PenTool(studio.host);
    for (const at of [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 20, y: 30 },
    ]) {
      pen.down(pointer(at));
      pen.up(pointer(at));
    }
    // Snapping off, so the snap is free; a click a little off the first point closes.
    const close = pointer({ x: 0.5 * studio.host.unitsPerPixel(), y: 0 });
    pen.down(close);
    pen.up(close);

    expect(studio.scene.value.loops).toHaveLength(1);
  });

  it("with ⌘ held places a point a few pixels from the start instead of closing", () => {
    const studio = createStudio();
    studio.newDocument();
    const pen = new PenTool(studio.host);
    const near = 4 * studio.host.unitsPerPixel();
    for (const at of [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 20, y: 30 },
      // Four pixels from the start, off the first edge.
      { x: near * 0.6, y: -near * 0.8 },
    ]) {
      pen.down(pointer(at, undefined, false, true));
      pen.up(pointer(at, undefined, false, true));
    }

    expect(studio.scene.value.loops).toHaveLength(0);
    expect(studio.scene.value.entities).toHaveLength(3);
  });
});
