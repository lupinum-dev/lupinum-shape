import { describe, expect, it } from "vitest";
import type { PointConstraintTarget } from "../model/constraint";
import type { SketchState } from "../model/sketch";
import { dimensionId, dimensionalConstraintId, entityId } from "../test/idHelpers";
import { pointIdForFixtureNode, sketchFixture } from "../test/sketchFixture";
import { solveCommandCandidate } from "../constraints/solver/solveCommandCandidate";
import { planDimensionEdit } from "./planDimensionEdit";

describe("planDimensionEdit", () => {
  it("replaces only the driving value and plans the deterministic moving point", () => {
    const state = linearDimensionState("driving");
    const id = dimensionId("length");
    const endId = pointIdForFixtureNode(state, entityId("line"), "end");
    const startId = pointIdForFixtureNode(state, entityId("line"), "start");

    const plan = planDimensionEdit(state, id, 16);

    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.candidate.points).toBe(state.points);
    expect(plan.candidate.constraints[0]).toMatchObject({ mode: "driving", value: 16 });
    expect(Object.fromEntries(plan.goals.map((goal) => [goal.parameterId, goal.target]))).toEqual({
      [`point:${endId}:x`]: 16,
      [`point:${endId}:y`]: 0,
      [`point:${startId}:x`]: 0,
      [`point:${startId}:y`]: 0,
    });

    const solved = solveCommandCandidate(plan.candidate, { editGoals: plan.goals });
    expect(solved.status).toBe("solved");
    if (solved.status !== "solved") return;
    expect(solved.state.points.find((point) => point.id === endId)?.x).toBeCloseTo(16, 8);
  });

  it("solves the history-matrix ten-to-sixteen distance edit", () => {
    const base = linearDimensionState("driving");
    const endId = pointIdForFixtureNode(base, entityId("line"), "end");
    const state: SketchState = {
      ...base,
      constraints: base.constraints.map((constraint) =>
        "value" in constraint ? { ...constraint, value: 10 } : constraint,
      ),
      points: base.points.map((point) => (point.id === endId ? { ...point, x: 10 } : point)),
    };
    const plan = planDimensionEdit(state, dimensionId("length"), 16);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(solveCommandCandidate(plan.candidate, { editGoals: plan.goals }).status).toBe("solved");
  });

  it("preserves the preferred endpoint and moves the opposite point", () => {
    const state = linearDimensionState("driving");
    const lineId = entityId("line");
    const startId = pointIdForFixtureNode(state, lineId, "start");
    const endId = pointIdForFixtureNode(state, lineId, "end");

    const plan = planDimensionEdit(state, dimensionId("length"), 6, {
      entityId: lineId,
      kind: "node",
      node: "end",
    });

    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const targets = Object.fromEntries(plan.goals.map((goal) => [goal.parameterId, goal.target]));
    expect(targets).toEqual({
      [`point:${endId}:x`]: 4,
      [`point:${endId}:y`]: 0,
      [`point:${startId}:x`]: -2,
      [`point:${startId}:y`]: 0,
    });
  });

  it("targets only the measured axis for horizontal and vertical dimensions", () => {
    const horizontal = linearDimensionState("driving", "horizontalDistance");
    const vertical = linearDimensionState("driving", "verticalDistance");

    const horizontalPlan = planDimensionEdit(horizontal, dimensionId("length"), 6);
    const verticalPlan = planDimensionEdit(vertical, dimensionId("length"), 6);

    expect(horizontalPlan.ok).toBe(true);
    expect(verticalPlan.ok).toBe(true);
    if (!horizontalPlan.ok || !verticalPlan.ok) return;
    expect(horizontalPlan.goals.map((goal) => goal.parameterId)).toEqual([
      `point:${pointIdForFixtureNode(horizontal, entityId("line"), "end")}:x`,
      `point:${pointIdForFixtureNode(horizontal, entityId("line"), "start")}:x`,
    ]);
    expect(verticalPlan.goals.map((goal) => goal.parameterId)).toEqual([
      `point:${pointIdForFixtureNode(vertical, entityId("line"), "end")}:y`,
      `point:${pointIdForFixtureNode(vertical, entityId("line"), "start")}:y`,
    ]);
  });

  it("switches to the free endpoint when the default moving side is fixed", () => {
    const base = linearDimensionState("driving", "horizontalDistance");
    const lineId = entityId("line");
    const startId = pointIdForFixtureNode(base, lineId, "start");
    const endId = pointIdForFixtureNode(base, lineId, "end");
    const state: SketchState = {
      ...base,
      points: base.points.map((point) => (point.id === endId ? { ...point, locked: true } : point)),
    };

    const plan = planDimensionEdit(state, dimensionId("length"), 6);

    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.goals).toEqual([
      expect.objectContaining({ parameterId: `point:${startId}:x`, target: -2 }),
    ]);
  });

  it("does not violate an explicit preferred anchor when its opposite side is fixed", () => {
    const base = linearDimensionState("driving", "horizontalDistance");
    const lineId = entityId("line");
    const startId = pointIdForFixtureNode(base, lineId, "start");
    const state: SketchState = {
      ...base,
      points: base.points.map((point) =>
        point.id === startId ? { ...point, locked: true } : point,
      ),
    };

    expect(
      planDimensionEdit(state, dimensionId("length"), 6, {
        entityId: lineId,
        kind: "node",
        node: "end",
      }),
    ).toMatchObject({ diagnostics: [{ code: "fixed-geometry" }], goals: [], ok: false });
  });

  it("plans Circle radius and diameter edits through the canonical scalar", () => {
    const circleId = entityId("circle");
    const constraintId = dimensionalConstraintId("radius");
    const state = sketchFixture({
      constraints: [
        {
          id: constraintId,
          mode: "driving",
          targets: [{ entityId: circleId, kind: "entity" }],
          type: "radius",
          value: 3,
        },
      ],
      dimensions: [{ constraintId, id: dimensionId("radius") }],
      entities: [
        {
          center: { x: 0, y: 0 },
          construction: false,
          id: circleId,
          kind: "circle",
          radius: 3,
        },
      ],
    });

    const plan = planDimensionEdit(state, dimensionId("radius"), 7);

    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.goals).toMatchObject([{ parameterId: `entity:${circleId}:radius`, target: 7 }]);
    const solved = solveCommandCandidate(plan.candidate, { editGoals: plan.goals });
    expect(solved.status).toBe("solved");
    if (solved.status !== "solved") return;
    const circle = solved.state.entities[0];
    expect(circle?.kind).toBe("circle");
    if (circle?.kind === "circle") expect(circle.radius).toBeCloseTo(7, 8);

    const locked: SketchState = {
      ...state,
      entities: state.entities.map((entity) =>
        entity.id === circleId ? { ...entity, locked: true } : entity,
      ),
    };
    expect(planDimensionEdit(locked, dimensionId("radius"), 9)).toMatchObject({
      diagnostics: [{ code: "fixed-geometry" }],
      ok: false,
    });
  });

  it("plans an angle edit by rotating only the second Line's free endpoint", () => {
    const firstId = entityId("first");
    const secondId = entityId("second");
    const base = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: 4, y: 0 },
          id: firstId,
          kind: "line",
          start: { x: 0, y: 0 },
        },
        {
          construction: false,
          end: { x: 0, y: 3 },
          id: secondId,
          kind: "line",
          start: { x: 0, y: 0 },
        },
      ],
      weldByCoordinate: true,
    });
    const constraintId = dimensionalConstraintId("angle");
    const state: SketchState = {
      ...base,
      constraints: [
        {
          id: constraintId,
          mode: "driving",
          targets: [
            { entityId: firstId, kind: "entity" },
            { entityId: secondId, kind: "entity" },
          ],
          type: "angle",
          value: Math.PI / 2,
        },
      ],
      dimensions: [{ constraintId, id: dimensionId("angle") }],
    };

    const plan = planDimensionEdit(state, dimensionId("angle"), Math.PI / 4);

    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const endId = pointIdForFixtureNode(state, secondId, "end");
    const targets = Object.fromEntries(plan.goals.map((goal) => [goal.parameterId, goal.target]));
    expect(targets[`point:${endId}:x`]).toBeCloseTo(3 / Math.sqrt(2), 12);
    expect(targets[`point:${endId}:y`]).toBeCloseTo(3 / Math.sqrt(2), 12);
  });

  it("rejects reference and invalid dimension edits locally", () => {
    const reference = linearDimensionState("reference");

    expect(planDimensionEdit(reference, dimensionId("length"), 8)).toMatchObject({
      diagnostics: [{ code: "edit-blocked" }],
      goals: [],
      ok: false,
    });
    expect(planDimensionEdit(reference, dimensionId("length"), 0)).toMatchObject({
      diagnostics: [{ code: "invalid-dimension-value" }],
      ok: false,
    });
  });

  it("rejects an unrelated preferred node and fully fixed dimension targets", () => {
    const base = linearDimensionState("driving");
    const lineId = entityId("line");
    const locked: SketchState = {
      ...base,
      points: base.points.map((point) => ({ ...point, locked: true })),
    };

    expect(
      planDimensionEdit(base, dimensionId("length"), 6, {
        entityId: lineId,
        kind: "node",
        node: "midpoint",
      }),
    ).toMatchObject({ diagnostics: [{ code: "invalid-dimension-constraint" }], ok: false });
    expect(planDimensionEdit(locked, dimensionId("length"), 6)).toMatchObject({
      diagnostics: [{ code: "fixed-geometry" }],
      ok: false,
    });
  });
});

function linearDimensionState(
  mode: "driving" | "reference",
  type: "distance" | "horizontalDistance" | "verticalDistance" = "distance",
): SketchState {
  const lineId = entityId("line");
  const base = sketchFixture({
    constraints: [],
    dimensions: [],
    entities: [
      {
        construction: false,
        end: { x: 4, y: 0 },
        id: lineId,
        kind: "line",
        start: { x: 0, y: 0 },
      },
    ],
  });
  const constraintId = dimensionalConstraintId("length");
  const targets: readonly [PointConstraintTarget, PointConstraintTarget] = [
    { kind: "point", pointId: pointIdForFixtureNode(base, lineId, "start") },
    { kind: "point", pointId: pointIdForFixtureNode(base, lineId, "end") },
  ];
  return {
    ...base,
    constraints: [
      mode === "driving"
        ? { id: constraintId, mode, targets, type, value: 4 }
        : { id: constraintId, mode, targets, type },
    ],
    dimensions: [{ constraintId, id: dimensionId("length") }],
  };
}
