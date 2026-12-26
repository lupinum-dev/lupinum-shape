import { unsafeBrandEntityId, unsafeBrandPointId } from "../model/ids";
import type { MutableSketchState } from "../model/mutableSketch";

/** Two faces with areas 40 and 60, sharing the downward-directed middle edge. */
export function splitSquareFixture(): MutableSketchState {
  return {
    constraints: [],
    dimensions: [],
    regions: [],
    points: [
      { id: unsafeBrandPointId("a"), x: 0, y: 0 },
      { id: unsafeBrandPointId("b"), x: 4, y: 0 },
      { id: unsafeBrandPointId("c"), x: 10, y: 0 },
      { id: unsafeBrandPointId("d"), x: 10, y: 10 },
      { id: unsafeBrandPointId("e"), x: 4, y: 10 },
      { id: unsafeBrandPointId("f"), x: 0, y: 10 },
    ],
    entities: [
      ["top-left", "a", "b"],
      ["top-right", "b", "c"],
      ["right", "c", "d"],
      ["bottom-right", "d", "e"],
      ["bottom-left", "e", "f"],
      ["left", "f", "a"],
      ["middle", "b", "e"],
    ].map(([id, start, end]) => ({
      id: unsafeBrandEntityId(id!),
      kind: "line",
      startPointId: unsafeBrandPointId(start!),
      endPointId: unsafeBrandPointId(end!),
      construction: false,
    })),
  };
}
