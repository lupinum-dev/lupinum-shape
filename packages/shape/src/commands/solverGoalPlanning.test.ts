import { describe, expect, it } from "vitest";
import { entityId } from "../test/idHelpers";
import { pointIdForFixtureNode, sketchFixture } from "../test/sketchFixture";
import {
  currentEntityTargets,
  currentPointTargets,
  planSolverGoals,
  pointTargets,
} from "./solverGoalPlanning";

describe("solverGoalPlanning", () => {
  it("deduplicates identical welded targets and sorts goals by parameter identity", () => {
    const lineId = entityId("line");
    const state = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: 4, y: 2 },
          id: lineId,
          kind: "line",
          start: { x: 1, y: 1 },
        },
      ],
    });
    const startId = pointIdForFixtureNode(state, lineId, "start");
    const repeated = [
      ...currentPointTargets(state, startId),
      ...currentPointTargets(state, startId),
    ];

    const plan = planSolverGoals(state, "anchor", repeated);

    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.goals.map((goal) => goal.parameterId)).toEqual([
      `point:${startId}:x`,
      `point:${startId}:y`,
    ]);
  });

  it("omits unchanged fixed anchors and rejects changed fixed targets", () => {
    const lineId = entityId("locked-line");
    const state = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: 4, y: 0 },
          id: lineId,
          kind: "line",
          locked: true,
          start: { x: 0, y: 0 },
        },
      ],
    });
    const startId = pointIdForFixtureNode(state, lineId, "start");

    expect(planSolverGoals(state, "anchor", currentPointTargets(state, startId))).toEqual({
      diagnostics: [],
      goals: [],
      ok: true,
    });
    expect(planSolverGoals(state, "move", pointTargets(startId, { x: 1, y: 0 }))).toMatchObject({
      diagnostics: [{ code: "fixed-geometry" }],
      goals: [],
      ok: false,
    });
  });

  it("rejects contradictory targets for one canonical parameter", () => {
    const lineId = entityId("line");
    const state = sketchFixture({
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
    const startId = pointIdForFixtureNode(state, lineId, "start");

    expect(
      planSolverGoals(state, "conflict", [
        { parameterId: `point:${startId}:x`, target: 1 },
        { parameterId: `point:${startId}:x`, target: 2 },
      ]),
    ).toMatchObject({ diagnostics: [{ code: "edit-blocked" }], ok: false });
  });

  it("normalizes edit objectives by the requested delta rather than world position", () => {
    const lineId = entityId("translated-line");
    const state = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: 104, y: 100 },
          id: lineId,
          kind: "line",
          start: { x: 100, y: 100 },
        },
      ],
    });
    const startId = pointIdForFixtureNode(state, lineId, "start");
    const plan = planSolverGoals(state, "move", pointTargets(startId, { x: 101, y: 100 }));

    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(
      plan.goals.map(({ objectiveScale, parameterId }) => ({ objectiveScale, parameterId })),
    ).toEqual([
      { objectiveScale: 1, parameterId: `point:${startId}:x` },
      { objectiveScale: 100, parameterId: `point:${startId}:y` },
    ]);
  });

  it("enumerates point-owned Arc geometry and Circle-owned radius exactly once", () => {
    const arcId = entityId("arc");
    const circleId = entityId("circle");
    const state = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          center: { x: 0, y: 0 },
          construction: false,
          endAngle: Math.PI / 2,
          id: arcId,
          kind: "arc",
          radius: 2,
          startAngle: 0,
        },
        {
          center: { x: 10, y: 10 },
          construction: false,
          id: circleId,
          kind: "circle",
          radius: 3,
        },
      ],
    });

    expect(currentEntityTargets(state, arcId)).toHaveLength(6);
    expect(currentEntityTargets(state, circleId)).toHaveLength(3);
    expect(currentEntityTargets(state, circleId)).toContainEqual({
      parameterId: `entity:${circleId}:radius`,
      target: 3,
    });
  });
});
