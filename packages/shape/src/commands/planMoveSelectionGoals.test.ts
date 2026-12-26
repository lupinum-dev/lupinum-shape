import { describe, expect, it } from "vitest";
import { entityId } from "../test/idHelpers";
import { pointIdForFixtureNode, sketchFixture } from "../test/sketchFixture";
import { constraintId } from "../test/idHelpers";
import { dimensionId } from "../test/idHelpers";
import { solveCommandCandidate } from "../constraints/solver/solveCommandCandidate";
import type { SketchConstraint } from "../model/constraint";
import { planMoveSelectionGoals } from "./planMoveSelectionGoals";
import { anchorPersistentMirrorGoals } from "./anchorPersistentMirrorGoals";

describe("planMoveSelectionGoals", () => {
  it("translates an entity into one deterministic goal per canonical coordinate", () => {
    const lineId = entityId("line");
    const sketch = sketchFixture({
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

    const plan = planMoveSelectionGoals(sketch, [{ entityId: lineId, kind: "entity" }], {
      x: 3,
      y: -2,
    });

    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(Object.fromEntries(plan.goals.map((goal) => [goal.parameterId, goal.target]))).toEqual({
      [`point:${pointIdForFixtureNode(sketch, lineId, "end")}:x`]: 7,
      [`point:${pointIdForFixtureNode(sketch, lineId, "end")}:y`]: 0,
      [`point:${pointIdForFixtureNode(sketch, lineId, "start")}:x`]: 4,
      [`point:${pointIdForFixtureNode(sketch, lineId, "start")}:y`]: -1,
    });
  });

  it("deduplicates overlapping entity and point selection targets", () => {
    const lineId = entityId("line");
    const sketch = sketchFixture({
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
    const startId = pointIdForFixtureNode(sketch, lineId, "start");

    const plan = planMoveSelectionGoals(
      sketch,
      [
        { entityId: lineId, kind: "entity" },
        { kind: "point", pointId: startId },
      ],
      { x: 1, y: 1 },
    );

    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.goals).toHaveLength(4);
    expect(new Set(plan.goals.map((goal) => goal.parameterId)).size).toBe(4);
  });

  it("rejects any target coordinate with canonical fixed ownership", () => {
    const lineId = entityId("locked-line");
    const sketch = sketchFixture({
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

    expect(
      planMoveSelectionGoals(sketch, [{ entityId: lineId, kind: "entity" }], { x: 1, y: 0 }),
    ).toMatchObject({
      diagnostics: [{ code: "fixed-geometry" }],
      goals: [],
      ok: false,
    });
  });

  it("maps Circle and Ellipse radius handles to their canonical scalars", () => {
    const circleId = entityId("circle");
    const ellipseId = entityId("ellipse");
    const sketch = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          center: { x: 0, y: 0 },
          construction: false,
          id: circleId,
          kind: "circle",
          radius: 3,
        },
        {
          center: { x: 10, y: 10 },
          construction: false,
          id: ellipseId,
          kind: "ellipse",
          radiusX: 4,
          radiusY: 2,
        },
      ],
    });

    const circle = planMoveSelectionGoals(
      sketch,
      [{ entityId: circleId, handle: "radius", kind: "handle" }],
      { x: 0, y: 4 },
    );
    const ellipse = planMoveSelectionGoals(
      sketch,
      [{ entityId: ellipseId, handle: "radiusX", kind: "handle" }],
      { x: -6, y: 99 },
    );

    expect(circle.ok).toBe(true);
    expect(ellipse.ok).toBe(true);
    if (!circle.ok || !ellipse.ok) return;
    expect(circle.goals).toMatchObject([{ parameterId: `entity:${circleId}:radius`, target: 5 }]);
    expect(ellipse.goals).toMatchObject([
      { parameterId: `entity:${ellipseId}:radiusX`, target: 2 },
    ]);
  });

  it("turns an Arc radius drag into coordinated start/end point goals", () => {
    const arcId = entityId("arc");
    const sketch = sketchFixture({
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
      ],
    });

    const plan = planMoveSelectionGoals(
      sketch,
      [{ entityId: arcId, handle: "radius", kind: "handle" }],
      { x: 2, y: 0 },
    );

    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.goals).toHaveLength(4);
    const values = Object.fromEntries(plan.goals.map((goal) => [goal.parameterId, goal.target]));
    expect(values[`point:${pointIdForFixtureNode(sketch, arcId, "arcStart")}:x`]).toBeCloseTo(
      3.6955,
      3,
    );
    expect(values[`point:${pointIdForFixtureNode(sketch, arcId, "arcEnd")}:y`]).toBeCloseTo(
      3.6955,
      3,
    );
  });

  it("keeps the exact moved endpoint target and lets the solver move its related endpoint", () => {
    const lineId = entityId("horizontal-line");
    const sketch = sketchFixture({
      constraints: [
        {
          id: constraintId("horizontal"),
          targets: [{ entityId: lineId, kind: "entity" }],
          type: "horizontal",
        },
      ],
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
    const endId = pointIdForFixtureNode(sketch, lineId, "end");
    const startId = pointIdForFixtureNode(sketch, lineId, "start");
    const plan = planMoveSelectionGoals(sketch, [{ kind: "point", pointId: endId }], {
      x: 0,
      y: 2,
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;

    const solved = solveCommandCandidate(sketch, { editGoals: plan.goals });

    expect(solved.status).toBe("solved");
    if (solved.status !== "solved") return;
    expect(solved.state.points.find((point) => point.id === endId)?.y).toBe(2);
    expect(solved.state.points.find((point) => point.id === startId)?.y).toBeCloseTo(2, 9);
  });

  it("anchors the edited mirror side and frame while leaving its counterpart solver-driven", () => {
    const firstId = entityId("mirror-first");
    const secondId = entityId("mirror-second");
    const axisId = entityId("mirror-axis");
    const base = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: -1, y: 2 },
          id: firstId,
          kind: "line",
          start: { x: -2, y: 0 },
        },
        {
          construction: false,
          end: { x: 1, y: 2 },
          id: secondId,
          kind: "line",
          start: { x: 2, y: 0 },
        },
        {
          construction: true,
          end: { x: 0, y: 3 },
          id: axisId,
          kind: "line",
          start: { x: 0, y: -1 },
        },
      ],
    });
    const constraints: SketchConstraint[] = [
      {
        axis: { entityId: axisId, kind: "entity" },
        counterparts: [
          { entityId: firstId, kind: "entity" },
          { entityId: secondId, kind: "entity" },
        ],
        id: constraintId("mirror"),
        type: "mirror",
      },
    ];
    const sketch = {
      ...base,
      constraints,
    };
    const firstStart = pointIdForFixtureNode(sketch, firstId, "start");
    const firstEnd = pointIdForFixtureNode(sketch, firstId, "end");
    const secondStart = pointIdForFixtureNode(sketch, secondId, "start");
    const axisStart = pointIdForFixtureNode(sketch, axisId, "start");
    const axisEnd = pointIdForFixtureNode(sketch, axisId, "end");

    const plan = planMoveSelectionGoals(sketch, [{ kind: "point", pointId: firstStart }], {
      x: -1,
      y: 1,
    });

    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const goals = anchorPersistentMirrorGoals(sketch, plan.goals);
    const targets = Object.fromEntries(goals.map((goal) => [goal.parameterId, goal.target]));
    expect(targets).toMatchObject({
      [`point:${axisEnd}:x`]: 0,
      [`point:${axisEnd}:y`]: 3,
      [`point:${axisStart}:x`]: 0,
      [`point:${axisStart}:y`]: -1,
      [`point:${firstEnd}:x`]: -1,
      [`point:${firstEnd}:y`]: 2,
      [`point:${firstStart}:x`]: -3,
      [`point:${firstStart}:y`]: 1,
    });
    expect(Object.keys(targets).some((key) => key.includes(secondStart))).toBe(false);

    const lockedAxisSketch = {
      ...sketch,
      entities: sketch.entities.map((entity) =>
        entity.id === axisId ? { ...entity, locked: true } : entity,
      ),
    };
    const lockedPlan = planMoveSelectionGoals(
      lockedAxisSketch,
      [{ kind: "point", pointId: firstStart }],
      { x: -1, y: 1 },
    );
    expect(lockedPlan.ok).toBe(true);
    if (!lockedPlan.ok) return;
    const lockedGoals = anchorPersistentMirrorGoals(lockedAxisSketch, lockedPlan.goals);
    expect(lockedGoals.some((candidate) => candidate.parameterId.includes(axisStart))).toBe(false);
    expect(solveCommandCandidate(lockedAxisSketch, { editGoals: lockedGoals }).status).toBe(
      "solved",
    );
  });

  it("rejects unsupported or empty move selections instead of hiding a no-op", () => {
    const sketch = sketchFixture({ constraints: [], dimensions: [], entities: [] });

    expect(planMoveSelectionGoals(sketch, [], { x: 1, y: 0 })).toMatchObject({
      diagnostics: [{ code: "edit-blocked" }],
      ok: false,
    });
    expect(
      planMoveSelectionGoals(
        sketch,
        [{ dimensionId: dimensionId("unsupported"), kind: "dimension" }],
        { x: 1, y: 0 },
      ),
    ).toMatchObject({ diagnostics: [{ code: "edit-blocked" }], ok: false });
  });
});
