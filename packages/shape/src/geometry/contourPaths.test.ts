import { describe, expect, it } from "vitest";
import type { ResolvedArcEntity, ResolvedCircleEntity, ResolvedLineEntity } from "../model/entity";
import { unsafeBrandPointId } from "../model/ids";
import { entityId } from "../test/idHelpers";
import type { DerivedContour } from "./connectivity";
import { serializeContourPath } from "./contourPaths";

const p1 = unsafeBrandPointId("p1");
const p2 = unsafeBrandPointId("p2");
const arcId = entityId("arc");
const lineId = entityId("line");

describe("contour path serialization", () => {
  it("keeps the large-arc flag across ±π and reverses the directed cycle", () => {
    const start = { x: -9.84807753012208, y: 1.7364817766693033 };
    const end = { x: -9.84807753012208, y: -1.7364817766693033 };
    const arc: ResolvedArcEntity = {
      center: { x: 0, y: 0 },
      centerPointId: unsafeBrandPointId("center"),
      construction: false,
      end,
      endAngle: (-170 * Math.PI) / 180,
      endPointId: p2,
      id: arcId,
      kind: "arc",
      radius: 10,
      start,
      startAngle: (170 * Math.PI) / 180,
      startPointId: p1,
      sweepDirection: "negative",
    };
    const line: ResolvedLineEntity = {
      construction: false,
      end: start,
      endPointId: p1,
      id: lineId,
      kind: "line",
      start: end,
      startPointId: p2,
    };
    const contour: DerivedContour = {
      edges: [
        { direction: "forward", entityId: arcId },
        { direction: "forward", entityId: lineId },
      ],
      entityIds: [arcId, lineId],
      id: "branch-crossing",
      kind: "cycle",
      pointIds: [p1, p2],
    };

    expect(serializeContourPath(contour, [arc, line])).toContain("A 10 10 0 1 0");
    expect(serializeContourPath(contour, [arc, line], String, true)).toContain("A 10 10 0 1 1");
  });

  it("reverses the intrinsic Circle sweep", () => {
    const circleId = entityId("circle");
    const circle: ResolvedCircleEntity = {
      center: { x: 0, y: 0 },
      centerPointId: unsafeBrandPointId("center"),
      construction: false,
      id: circleId,
      kind: "circle",
      radius: 4,
    };
    const contour: DerivedContour = {
      edges: [{ direction: "forward", entityId: circleId }],
      entityIds: [circleId],
      id: "circle",
      kind: "intrinsic",
      pointIds: [],
    };

    expect(serializeContourPath(contour, [circle], String, true)).toBe(
      "M 4 0 A 4 4 0 0 0 -4 0 A 4 4 0 0 0 4 0 Z",
    );
  });
});
