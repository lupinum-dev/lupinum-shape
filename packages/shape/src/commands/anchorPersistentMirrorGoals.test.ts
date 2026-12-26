import { describe, expect, it } from "vitest";
import type { SketchConstraint } from "../model/constraint";
import type { SolverEditGoal } from "../constraints/solver/numericalKernel";
import { constraintId, entityId } from "../test/idHelpers";
import {
  pointIdForFixtureNode,
  sketchFixture,
  type FixtureResolvedLineEntity,
} from "../test/sketchFixture";
import { anchorPersistentMirrorGoals } from "./anchorPersistentMirrorGoals";
import { solveCommandCandidate } from "../constraints/solver/solveCommandCandidate";

describe("anchorPersistentMirrorGoals", () => {
  it("is an identity for edits outside every durable Mirror relation", () => {
    const lineId = entityId("ordinary-line");
    const sketch = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [line(lineId, 0, 2)],
    });
    const goals: SolverEditGoal[] = [
      {
        acceptanceTolerance: 1e-6,
        id: "ordinary-edit",
        objectiveScale: 1,
        parameterId: `point:${pointIdForFixtureNode(sketch, lineId, "start")}:x`,
        target: 1,
      },
    ];

    expect(anchorPersistentMirrorGoals(sketch, goals)).toBe(goals);
  });

  it("anchors every untouched frame through a deterministic Mirror chain", () => {
    const firstId = entityId("chain-first");
    const middleId = entityId("chain-middle");
    const lastId = entityId("chain-last");
    const firstAxisId = entityId("chain-axis-first");
    const secondAxisId = entityId("chain-axis-second");
    const base = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        line(firstId, -4, -3),
        line(middleId, 0, -1),
        line(lastId, 4, 5),
        verticalAxis(firstAxisId, -2),
        verticalAxis(secondAxisId, 2),
      ],
    });
    const firstMirror = mirror("chain-mirror-first", firstId, middleId, firstAxisId);
    const secondMirror = mirror("chain-mirror-second", middleId, lastId, secondAxisId);
    const sketch = { ...base, constraints: [firstMirror, secondMirror] };
    const direct: SolverEditGoal[] = [
      {
        acceptanceTolerance: 1e-6,
        id: "direct-chain-edit",
        objectiveScale: 1,
        parameterId: `point:${pointIdForFixtureNode(sketch, firstId, "start")}:x`,
        target: -5,
      },
    ];

    const goals = anchorPersistentMirrorGoals(sketch, direct);
    const goalIds = goals.map((goal) => goal.parameterId);
    for (const axisId of [firstAxisId, secondAxisId]) {
      for (const node of ["start", "end"] satisfies readonly ("start" | "end")[]) {
        const pointId = pointIdForFixtureNode(sketch, axisId, node);
        expect(goalIds).toContain(`point:${pointId}:x`);
        expect(goalIds).toContain(`point:${pointId}:y`);
      }
    }
    expect(
      anchorPersistentMirrorGoals({ ...sketch, constraints: [secondMirror, firstMirror] }, direct),
    ).toEqual(goals);
    expect(solveCommandCandidate(sketch, { editGoals: goals }).status).toBe("solved");

    const bothCounterparts: SolverEditGoal[] = [
      ...direct,
      {
        acceptanceTolerance: 1e-6,
        id: "direct-middle-edit",
        objectiveScale: 1,
        parameterId: `point:${pointIdForFixtureNode(sketch, middleId, "start")}:x`,
        target: 1,
      },
    ];
    const bothGoals = anchorPersistentMirrorGoals(
      { ...sketch, constraints: [firstMirror] },
      bothCounterparts,
    );
    expect(bothGoals.slice(0, 2)).toEqual(bothCounterparts);
    expect(
      solveCommandCandidate({ ...sketch, constraints: [firstMirror] }, { editGoals: bothGoals })
        .status,
    ).toBe("solved");
  });

  it("matches scalar ownership structurally when entity IDs share a colon prefix", () => {
    const axisId = entityId("a");
    const firstId = entityId("a:b");
    const secondId = entityId("c");
    const base = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          center: { x: -2, y: 0 },
          construction: false,
          id: firstId,
          kind: "circle",
          radius: 1,
        },
        {
          center: { x: 2, y: 0 },
          construction: false,
          id: secondId,
          kind: "circle",
          radius: 1,
        },
        verticalAxis(axisId, 0),
      ],
    });
    const sketch = {
      ...base,
      constraints: [mirror("colon-mirror", firstId, secondId, axisId)],
    };
    const goals = anchorPersistentMirrorGoals(sketch, [
      {
        acceptanceTolerance: 1e-6,
        id: "circle-radius-edit",
        objectiveScale: 2,
        parameterId: `entity:${firstId}:radius`,
        target: 2,
      },
    ]);
    const goalIds = goals.map((goal) => goal.parameterId);
    for (const node of ["start", "end"] satisfies readonly ("start" | "end")[]) {
      const pointId = pointIdForFixtureNode(sketch, axisId, node);
      expect(goalIds).toContain(`point:${pointId}:x`);
      expect(goalIds).toContain(`point:${pointId}:y`);
    }
  });
});

function line(
  id: ReturnType<typeof entityId>,
  startX: number,
  endX: number,
): FixtureResolvedLineEntity {
  return {
    construction: false,
    end: { x: endX, y: 1 },
    id,
    kind: "line",
    start: { x: startX, y: -1 },
  };
}

function verticalAxis(id: ReturnType<typeof entityId>, x: number): FixtureResolvedLineEntity {
  return {
    construction: true,
    end: { x, y: 3 },
    id,
    kind: "line",
    start: { x, y: -3 },
  };
}

function mirror(
  id: string,
  firstId: ReturnType<typeof entityId>,
  secondId: ReturnType<typeof entityId>,
  axisId: ReturnType<typeof entityId>,
): SketchConstraint {
  return {
    axis: { entityId: axisId, kind: "entity" },
    counterparts: [
      { entityId: firstId, kind: "entity" },
      { entityId: secondId, kind: "entity" },
    ],
    id: constraintId(id),
    type: "mirror",
  };
}
