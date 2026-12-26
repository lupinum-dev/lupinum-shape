import { describe, expect, it } from "vitest";
import { entityId } from "../test/idHelpers";
import { pointIdForFixtureNode, sketchFixture } from "../test/sketchFixture";
import { planEntityTransformGoals, transformPoint } from "./planEntityTransformGoals";

describe("planEntityTransformGoals", () => {
  it("rotates every canonical entity point around the explicit base point", () => {
    const lineId = entityId("line");
    const sketch = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: 12, y: 10 },
          id: lineId,
          kind: "line",
          start: { x: 10, y: 10 },
        },
      ],
    });

    const plan = planEntityTransformGoals(sketch, [lineId], {
      angleRadians: Math.PI / 2,
      basePoint: { x: 10, y: 10 },
      kind: "rotate",
    });

    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const targets = Object.fromEntries(plan.goals.map((goal) => [goal.parameterId, goal.target]));
    const start = pointIdForFixtureNode(sketch, lineId, "start");
    const end = pointIdForFixtureNode(sketch, lineId, "end");
    expect(targets[`point:${start}:x`]).toBeCloseTo(10, 12);
    expect(targets[`point:${start}:y`]).toBeCloseTo(10, 12);
    expect(targets[`point:${end}:x`]).toBeCloseTo(10, 12);
    expect(targets[`point:${end}:y`]).toBeCloseTo(12, 12);
  });

  it("uniformly scales coordinates and intrinsic Circle/Ellipse radii", () => {
    const circleId = entityId("circle");
    const ellipseId = entityId("ellipse");
    const sketch = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          center: { x: 3, y: 2 },
          construction: false,
          id: circleId,
          kind: "circle",
          radius: 4,
        },
        {
          center: { x: -1, y: 4 },
          construction: false,
          id: ellipseId,
          kind: "ellipse",
          radiusX: 5,
          radiusY: 2,
        },
      ],
    });

    const plan = planEntityTransformGoals(sketch, [circleId, ellipseId], {
      basePoint: { x: 1, y: 2 },
      factor: 2,
      kind: "scale",
    });

    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const targets = Object.fromEntries(plan.goals.map((goal) => [goal.parameterId, goal.target]));
    expect(targets[`entity:${circleId}:radius`]).toBe(8);
    expect(targets[`entity:${ellipseId}:radiusX`]).toBe(10);
    expect(targets[`entity:${ellipseId}:radiusY`]).toBe(4);
    const center = pointIdForFixtureNode(sketch, circleId, "center");
    expect(targets[`point:${center}:x`]).toBe(5);
    expect(targets[`point:${center}:y`]).toBe(2);
  });

  it("rejects missing, locked, unsupported, and invalid transforms atomically", () => {
    const lockedId = entityId("locked");
    const ellipseId = entityId("ellipse");
    const sketch = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: 2, y: 0 },
          id: lockedId,
          kind: "line",
          locked: true,
          start: { x: 0, y: 0 },
        },
        {
          center: { x: 0, y: 0 },
          construction: false,
          id: ellipseId,
          kind: "ellipse",
          radiusX: 2,
          radiusY: 1,
        },
      ],
    });

    expect(
      planEntityTransformGoals(sketch, [lockedId], {
        angleRadians: 1,
        basePoint: { x: 0, y: 0 },
        kind: "rotate",
      }),
    ).toMatchObject({ diagnostics: [{ code: "fixed-geometry" }], goals: [], ok: false });
    expect(
      planEntityTransformGoals(sketch, [ellipseId], {
        angleRadians: 1,
        basePoint: { x: 0, y: 0 },
        kind: "rotate",
      }),
    ).toMatchObject({ diagnostics: [{ message: expect.stringContaining("rotated-ellipse") }] });
    expect(
      planEntityTransformGoals(sketch, [entityId("missing")], {
        basePoint: { x: 0, y: 0 },
        factor: 2,
        kind: "scale",
      }),
    ).toMatchObject({ diagnostics: [{ code: "invalid-constraint-target" }] });
    expect(
      planEntityTransformGoals(sketch, [ellipseId], {
        basePoint: { x: 0, y: 0 },
        factor: 0,
        kind: "scale",
      }),
    ).toMatchObject({ diagnostics: [{ message: "Scale factor must be greater than 0" }] });
  });

  it("keeps the pure point transform deterministic", () => {
    expect(
      transformPoint({ x: 3, y: 5 }, { basePoint: { x: 1, y: 1 }, factor: 0.5, kind: "scale" }),
    ).toEqual({ x: 2, y: 3 });
  });
});
