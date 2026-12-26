import { describe, expect, it } from "vitest";
import type {
  ResolvedArcEntity,
  ResolvedBezierEntity,
  ResolvedCircleEntity,
  ResolvedLineEntity,
} from "../model/entity";
import { entityId, pointId } from "../test/idHelpers";
import { planLineModification } from "./lineModificationPlanner";

describe("Line modification planning", () => {
  it("removes the picked middle interval between deterministically ordered boundaries", () => {
    const result = planLineModification(
      line("target", 0, 10, 0),
      [vertical("right", 8), vertical("left", 2)],
      "trim",
      0.5,
    );

    expect(result).toEqual({
      kind: "planned",
      plan: {
        candidates: [
          { boundaryEntityId: "left", point: { x: 2, y: 0 }, targetParameter: 0.2 },
          { boundaryEntityId: "right", point: { x: 8, y: 0 }, targetParameter: 0.8 },
        ],
        kind: "trim",
        removedRange: [0.2, 0.8],
        retainedRanges: [
          [0, 0.2],
          [0.8, 1],
        ],
      },
    });
  });

  it("trims an endpoint interval with Circle and Bezier boundaries", () => {
    const circleResult = planLineModification(
      line("target", -5, 5, 0),
      [circle("circle", 0, 0, 2)],
      "trim",
      0.1,
    );
    expect(circleResult).toMatchObject({
      kind: "planned",
      plan: { removedRange: [0, 0.3], retainedRanges: [[0.3, 1]] },
    });

    const bezierResult = planLineModification(
      line("target", 0, 10, 0),
      [bezier("curve", 4)],
      "trim",
      0.1,
    );
    expect(bezierResult).toMatchObject({
      kind: "planned",
      plan: { removedRange: [0, 0.4], retainedRanges: [[0.4, 1]] },
    });
  });

  it("ignores tangent boundaries and rejects overlap and boundary picks", () => {
    expect(
      planLineModification(line("target", -5, 5, 0), [circle("tangent", 0, 2, 2)], "trim", 0.5),
    ).toEqual({ kind: "rejected", message: "Trim target has no cutting boundary" });
    expect(
      planLineModification(line("target", 0, 10, 0), [line("overlap", 2, 8, 0)], "trim", 0.5),
    ).toEqual({ kind: "rejected", message: "Boundary overlap overlaps the Trim target" });
    expect(
      planLineModification(line("target", 0, 10, 0), [vertical("cut", 5)], "trim", 0.5),
    ).toEqual({ kind: "rejected", message: "Trim pick is ambiguous at a cutting boundary" });
  });

  it("plans removal of a complete edge bounded at both durable endpoints", () => {
    const result = planLineModification(
      line("target", 0, 10, 0),
      [vertical("start-neighbor", 0), vertical("end-neighbor", 10)],
      "trim",
      0.5,
    );
    expect(result).toMatchObject({
      kind: "planned",
      plan: { removedRange: [0, 1], retainedRanges: [] },
    });
  });

  it("extends the selected side to the nearest bounded Line with an ID tie-breaker", () => {
    const target = line("target", 0, 4, 0);
    expect(
      planLineModification(
        target,
        [vertical("far", 10), vertical("z-near", 6), vertical("a-near", 6)],
        "extend",
        0.9,
      ),
    ).toEqual({
      kind: "planned",
      plan: {
        candidate: { boundaryEntityId: "a-near", point: { x: 6, y: 0 }, targetParameter: 1.5 },
        endpoint: "end",
        kind: "extend",
      },
    });
    expect(
      planLineModification(target, [vertical("start-boundary", -3)], "extend", 0.1),
    ).toMatchObject({
      kind: "planned",
      plan: { candidate: { targetParameter: -0.75 }, endpoint: "start" },
    });
  });

  it("extends exactly to Circle, tangent Circle, Arc, and Bezier boundaries", () => {
    const target = line("target", 0, 4, 0);
    const cases = [
      { boundary: circle("circle", 8, 0, 1), expectedX: 7 },
      { boundary: circle("tangent-circle", 6, 1, 1), expectedX: 6 },
      { boundary: arc("arc", 8, 0, 1), expectedX: 7 },
      { boundary: bezier("bezier", 6), expectedX: 6 },
    ];
    for (const { boundary, expectedX } of cases) {
      const result = planLineModification(target, [boundary], "extend", 0.9);
      expect(result).toMatchObject({
        kind: "planned",
        plan: { candidate: { point: { x: expectedX, y: 0 } }, endpoint: "end" },
      });
    }
  });

  it("rejects malformed, midpoint, parallel, and wrong-ray extension requests", () => {
    const target = line("target", 0, 4, 0);
    expect(planLineModification(target, [], "trim", Number.NaN)).toMatchObject({
      kind: "rejected",
      message: "Modification pick parameter must be finite",
    });
    expect(planLineModification(target, [], "extend", 0.5)).toMatchObject({
      kind: "rejected",
      message: "Extend pick must identify the start or end side",
    });
    expect(planLineModification(target, [line("parallel", 0, 4, 2)], "extend", 0.9)).toMatchObject({
      kind: "rejected",
    });
    expect(planLineModification(target, [vertical("behind", -2)], "extend", 0.9)).toMatchObject({
      kind: "rejected",
    });
  });
});

function line(id: string, startX: number, endX: number, y: number): ResolvedLineEntity {
  return {
    construction: false,
    end: { x: endX, y },
    endPointId: pointId(`${id}-end`),
    id: entityId(id),
    kind: "line",
    start: { x: startX, y },
    startPointId: pointId(`${id}-start`),
  };
}

function vertical(id: string, x: number): ResolvedLineEntity {
  return {
    construction: false,
    end: { x, y: 2 },
    endPointId: pointId(`${id}-end`),
    id: entityId(id),
    kind: "line",
    start: { x, y: -2 },
    startPointId: pointId(`${id}-start`),
  };
}

function circle(id: string, x: number, y: number, radius: number): ResolvedCircleEntity {
  return {
    center: { x, y },
    centerPointId: pointId(`${id}-center`),
    construction: false,
    id: entityId(id),
    kind: "circle",
    radius,
  };
}

function bezier(id: string, x: number): ResolvedBezierEntity {
  return {
    construction: false,
    control1: { x, y: -1 },
    control1PointId: pointId(`${id}-control1`),
    control2: { x, y: 1 },
    control2PointId: pointId(`${id}-control2`),
    end: { x, y: 2 },
    endPointId: pointId(`${id}-end`),
    id: entityId(id),
    kind: "bezier",
    start: { x, y: -2 },
    startPointId: pointId(`${id}-start`),
  };
}

function arc(id: string, x: number, y: number, radius: number): ResolvedArcEntity {
  return {
    center: { x, y },
    centerPointId: pointId(`${id}-center`),
    construction: false,
    end: { x: x + radius, y },
    endAngle: Math.PI * 2,
    endPointId: pointId(`${id}-end`),
    id: entityId(id),
    kind: "arc",
    radius,
    start: { x: x - radius, y },
    startAngle: Math.PI,
    startPointId: pointId(`${id}-start`),
    sweepDirection: "positive",
  };
}
