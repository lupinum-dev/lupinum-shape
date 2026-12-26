import { describe, expect, it } from "vitest";
import { modelCoordinateEnvelope } from "../../geometry/numericPolicy";
import type { SketchState } from "../../model/sketch";
import type { SketchConstraint } from "../../model/constraint";
import { solverGroundTruthFixtures } from "../../test/solverGroundTruthFixtures";
import { productionSolverStressSketch } from "../../test/solverExperimentSketch";
import { constraintId, dimensionId, dimensionalConstraintId, entityId } from "../../test/idHelpers";
import { pointIdForFixtureNode, sketchFixture } from "../../test/sketchFixture";
import { analyzeSketchConstraints } from "../analyzeSketchConstraints";
import { isSolverParameterFixed, mapSketchSolverParameters } from "../solverMapping";
import { compileSolverEquations } from "./compileEquations";
import { solveSketchConstraints } from "./solveSketchConstraints";

describe("solveSketchConstraints", () => {
  it("solves the retained 250-entity connected component with 100 active DoF deterministically", () => {
    const sketch = productionSolverStressSketch();
    const before = JSON.stringify(sketch);
    const compilation = compileSolverEquations(sketch);
    const activeParameterCount = mapSketchSolverParameters(sketch).filter(
      (parameter) => !isSolverParameterFixed(parameter),
    ).length;

    expect(sketch.entities).toHaveLength(250);
    expect(sketch.points).toHaveLength(251);
    expect(sketch.points.filter((point) => point.locked)).toHaveLength(176);
    expect(compilation.blocked).toBe(false);
    expect(compilation.equations).toHaveLength(50);
    expect(activeParameterCount).toBe(150);

    const first = solveSketchConstraints(sketch);
    expect(first.status).toBe("solved");
    if (first.status !== "solved") return;
    expect(first.components).toHaveLength(1);
    expect(first.solveEvidence).toHaveLength(1);
    const component = first.components[0];
    expect(component).toBeDefined();
    expect(
      component?.parameters.filter((parameter) => !isSolverParameterFixed(parameter)),
    ).toHaveLength(150);
    expect(component?.equations).toHaveLength(50);
    expect(component?.rank).toBe(50);
    expect(component?.degreesOfFreedom).toBe(100);
    expect(component?.equationResiduals.every((residual) => residual.satisfied)).toBe(true);
    expect(Number.isFinite(component?.maximumResidual)).toBe(true);
    expect(JSON.stringify(sketch)).toBe(before);
    expect(analyzeSketchConstraints(sketch)).toMatchObject({
      conflictConstraintIds: [],
      degreesOfFreedom: 100,
      locallyRedundantConstraintIds: [],
      status: "under-constrained",
    });

    const evidence = JSON.stringify(first);
    for (let repetition = 0; repetition < 10; repetition += 1) {
      expect(JSON.stringify(solveSketchConstraints(sketch))).toBe(evidence);
    }
  });

  it("solves every accepted ground-truth fixture and reports its exact DoF", () => {
    for (const fixture of solverGroundTruthFixtures) {
      if (fixture.expectation.status !== "solvable") continue;

      const result = solveSketchConstraints(fixture.sketch);

      expect(result.status, fixture.id).toBe("solved");
      if (result.status !== "solved") continue;
      expect(
        result.components.reduce(
          (total, component) => total + (component.degreesOfFreedom ?? 0),
          0,
        ),
        fixture.id,
      ).toBe(fixture.expectation.degreesOfFreedom);
      expect(
        result.components.every((component) =>
          component.equationResiduals.every((equation) => equation.satisfied),
        ),
        fixture.id,
      ).toBe(true);
    }
  });

  it("returns the registered exact conflict pair without mutating the sketch", () => {
    for (const fixture of solverGroundTruthFixtures) {
      if (fixture.expectation.status !== "conflicting") continue;

      const result = solveSketchConstraints(fixture.sketch);

      expect(result.status, fixture.id).toBe("proven-inconsistent");
      expect(result.state, fixture.id).toBe(fixture.sketch);
      expect(
        result.preflight.conflicts.map((conflict) => conflict.constraintIds),
        fixture.id,
      ).toContainEqual(fixture.expectation.minimalConflictConstraintIds);
    }
  });

  it("is deterministic and preserves unconstrained geometry exactly", () => {
    const fixture = solverGroundTruthFixtures.find(
      (candidate) => candidate.id === "free-line-4-dof",
    );
    expect(fixture).toBeDefined();
    if (!fixture) return;

    const first = solveSketchConstraints(fixture.sketch);
    const second = solveSketchConstraints(fixture.sketch);

    expect(first).toEqual(second);
    expect(first.status).toBe("solved");
    if (first.status !== "solved") return;
    expect(first.state.points).toEqual(fixture.sketch.points);
    expect(first.state.entities).toEqual(fixture.sketch.entities);
    expect(first.solveEvidence).toHaveLength(1);
    expect(first.components).toHaveLength(1);
    expect(first.components[0]?.parameters).toHaveLength(4);
  });

  it("reports a violated fixed-only equation as proven inconsistent", () => {
    const fixture = solverGroundTruthFixtures.find(
      (candidate) => candidate.id === "free-line-4-dof",
    );
    expect(fixture).toBeDefined();
    const line = fixture?.sketch.entities[0];
    if (!fixture || !line || line.kind !== "line") return;
    const sketch: SketchState = {
      ...fixture.sketch,
      constraints: [
        {
          id: constraintId("locked-horizontal"),
          targets: [{ entityId: line.id, kind: "entity" }],
          type: "horizontal",
        },
      ],
      entities: fixture.sketch.entities.map((entity) =>
        entity.id === line.id ? { ...line, locked: true } : entity,
      ),
    };

    const result = solveSketchConstraints(sketch, {
      maxIterations: 1_000_000,
      maxJacobianAttempts: 1_000_000,
      maxLineSearchSteps: 1_000_000,
    });

    expect(result.status).toBe("proven-inconsistent");
    expect(result.state).toBe(sketch);
    if (result.status !== "proven-inconsistent") return;
    expect(result.result?.reason).toBe("no-free-parameters");
    expect(result.conflictAnalysis).toMatchObject({
      minimal: true,
      sources: [
        { constraintId: constraintId("locked-horizontal"), kind: "constraint" },
        { entityId: line.id, kind: "entityLock" },
      ],
      status: "certified",
    });
    expect(result.conflictAnalysis?.evaluations).toBeLessThanOrEqual(10_000);
  });

  it("certifies a fixed relation and a geometric relation as separate conflict sources", () => {
    const lineId = entityId("fixed-slanted-line");
    const fixedId = constraintId("fixed-relation");
    const horizontalId = constraintId("horizontal-relation");
    const sketch = sketchFixture({
      constraints: [
        { id: fixedId, targets: [{ entityId: lineId, kind: "entity" }], type: "fixed" },
        {
          id: horizontalId,
          targets: [{ entityId: lineId, kind: "entity" }],
          type: "horizontal",
        },
      ],
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: 4, y: 1 },
          id: lineId,
          kind: "line",
          start: { x: 0, y: 0 },
        },
      ],
    });

    const result = solveSketchConstraints(sketch);

    expect(result.status).toBe("proven-inconsistent");
    if (result.status !== "proven-inconsistent") return;
    expect(result.conflictAnalysis).toMatchObject({
      minimal: true,
      sources: [
        { constraintId: fixedId, kind: "constraint" },
        { constraintId: horizontalId, kind: "constraint" },
      ],
      status: "certified",
    });
  });

  it("certifies both point locks required by a fixed-only line conflict", () => {
    const lineId = entityId("point-locked-line");
    const horizontalId = constraintId("point-locked-horizontal");
    const sketch = sketchFixture({
      constraints: [
        {
          id: horizontalId,
          targets: [{ entityId: lineId, kind: "entity" }],
          type: "horizontal",
        },
      ],
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: 4, y: 1 },
          id: lineId,
          kind: "line",
          start: { x: 0, y: 0 },
        },
      ],
    });
    const startId = pointIdForFixtureNode(sketch, lineId, "start");
    const endId = pointIdForFixtureNode(sketch, lineId, "end");
    const locked = {
      ...sketch,
      points: sketch.points.map((point) =>
        point.id === startId || point.id === endId ? { ...point, locked: true } : point,
      ),
    };

    const result = solveSketchConstraints(locked);

    expect(result.status).toBe("proven-inconsistent");
    if (result.status !== "proven-inconsistent") return;
    expect(result.conflictAnalysis).toMatchObject({
      sources: [
        { constraintId: horizontalId, kind: "constraint" },
        { kind: "pointLock", pointId: endId },
        { kind: "pointLock", pointId: startId },
      ],
      status: "certified",
    });
  });

  it("removes redundant fixed owners from the certified conflict", () => {
    const lineId = entityId("overlap-locked-line");
    const horizontalId = constraintId("overlap-horizontal");
    const sketch = sketchFixture({
      constraints: [
        {
          id: horizontalId,
          targets: [{ entityId: lineId, kind: "entity" }],
          type: "horizontal",
        },
      ],
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: 4, y: 1 },
          id: lineId,
          kind: "line",
          locked: true,
          start: { x: 0, y: 0 },
        },
      ],
    });
    const firstPoint = sketch.points[0];
    if (!firstPoint) throw new Error("Expected line point");
    const overlap = {
      ...sketch,
      points: sketch.points.map((point) =>
        point.id === firstPoint.id ? { ...point, locked: true } : point,
      ),
    };

    const result = solveSketchConstraints(overlap);

    expect(result.status).toBe("proven-inconsistent");
    if (result.status !== "proven-inconsistent") return;
    expect(result.conflictAnalysis).toMatchObject({
      sources: [
        { constraintId: horizontalId, kind: "constraint" },
        { entityId: lineId, kind: "entityLock" },
      ],
      status: "certified",
    });
  });

  it("returns explicit indeterminate evidence when the deterministic source cap is exceeded", () => {
    const lineId = entityId("source-cap-line");
    const constraints: SketchConstraint[] = Array.from({ length: 24 }, (_, index) => ({
      id: constraintId(`source-cap-fixed-${index.toString().padStart(2, "0")}`),
      targets: [{ entityId: lineId, kind: "entity" }],
      type: "fixed",
    }));
    constraints.push({
      id: constraintId("source-cap-horizontal"),
      targets: [{ entityId: lineId, kind: "entity" }],
      type: "horizontal",
    });
    const sketch = sketchFixture({
      constraints,
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: 4, y: 1 },
          id: lineId,
          kind: "line",
          locked: true,
          start: { x: 0, y: 0 },
        },
      ],
    });

    const first = solveSketchConstraints(sketch);
    const second = solveSketchConstraints(sketch);

    expect(first).toEqual(second);
    expect(first.status).toBe("proven-inconsistent");
    if (first.status !== "proven-inconsistent") return;
    expect(first.conflictAnalysis).toEqual({
      checks: 0,
      evaluations: 0,
      reason: "source-limit",
      status: "indeterminate",
    });
  });

  it("numerically returns an off-manifold rectangle to its driving dimensions", () => {
    const fixture = solverGroundTruthFixtures.find(
      (candidate) => candidate.id === "dimensioned-rectangle-2-dof",
    );
    expect(fixture).toBeDefined();
    if (!fixture) return;
    const changedPoint = fixture.sketch.points.find((point) => point.x === 6 && point.y === 0);
    expect(changedPoint).toBeDefined();
    if (!changedPoint) return;
    const sketch: SketchState = {
      ...fixture.sketch,
      points: fixture.sketch.points.map((point) =>
        point.id === changedPoint.id ? { ...point, x: 7, y: 0.5 } : point,
      ),
    };

    const result = solveSketchConstraints(sketch);

    expect(result.status).toBe("solved");
    if (result.status !== "solved") return;
    expect(
      result.components.every((component) =>
        component.equationResiduals.every((equation) => equation.satisfied),
      ),
    ).toBe(true);
    expect(result.state.points).not.toEqual(sketch.points);
    expect(result.components.every((component) => component.status === "solvable")).toBe(true);
  });

  it("blocks unsupported durable intent without solving a partial equation set", () => {
    const radiusConstraintId = dimensionalConstraintId("ellipse-radius");
    const sketch = sketchFixture({
      constraints: [
        {
          id: radiusConstraintId,
          mode: "driving",
          targets: [{ entityId: entityId("ellipse"), kind: "entity" }],
          type: "radius",
          value: 3,
        },
      ],
      dimensions: [{ constraintId: radiusConstraintId, id: dimensionId("ellipse-radius") }],
      entities: [
        {
          center: { x: 0, y: 0 },
          construction: false,
          id: entityId("ellipse"),
          kind: "ellipse",
          radiusX: 3,
          radiusY: 2,
        },
      ],
    });

    const result = solveSketchConstraints(sketch);

    expect(result.status).toBe("blocked");
    expect(result.state).toBe(sketch);
    if (result.status !== "blocked") return;
    expect(result.compilation.blocked).toBe(true);
    expect(result.compilation.equations).toEqual([]);
    expect(result.compilation.diagnostics).toMatchObject([
      { code: "unsupported-semantic", severity: "blocking" },
    ]);
  });

  it("solves and verifies two disconnected constrained components atomically", () => {
    const firstId = entityId("first-line");
    const secondId = entityId("second-line");
    const sketch = sketchFixture({
      constraints: [
        {
          id: constraintId("first-horizontal"),
          targets: [{ entityId: firstId, kind: "entity" }],
          type: "horizontal",
        },
        {
          id: constraintId("second-horizontal"),
          targets: [{ entityId: secondId, kind: "entity" }],
          type: "horizontal",
        },
      ],
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: 4, y: 1 },
          id: firstId,
          kind: "line",
          start: { x: 0, y: 0 },
        },
        {
          construction: false,
          end: { x: 14, y: 3 },
          id: secondId,
          kind: "line",
          start: { x: 10, y: 2 },
        },
      ],
    });

    const result = solveSketchConstraints(sketch);

    expect(result.status).toBe("solved");
    if (result.status !== "solved") return;
    expect(result.solveEvidence).toHaveLength(2);
    expect(result.components).toHaveLength(2);
    expect(
      result.components.every((component) =>
        component.equationResiduals.every((equation) => equation.satisfied),
      ),
    ).toBe(true);

    const firstStartId = pointIdForFixtureNode(result.state, firstId, "start");
    const untouchedBefore = result.state.points.filter((point) =>
      [
        pointIdForFixtureNode(result.state, secondId, "start"),
        pointIdForFixtureNode(result.state, secondId, "end"),
      ].includes(point.id),
    );
    const edited = solveSketchConstraints(result.state, {
      editGoals: [
        {
          acceptanceTolerance: 1e-8,
          id: "move-first-component",
          objectiveScale: 5,
          parameterId: `point:${firstStartId}:y`,
          target: 5,
        },
      ],
    });
    expect(edited.status).toBe("solved");
    if (edited.status !== "solved") return;
    expect(edited.solveEvidence).toHaveLength(1);
    expect(
      edited.state.points.filter((point) =>
        untouchedBefore.some((before) => before.id === point.id),
      ),
    ).toEqual(untouchedBefore);
  });

  it("returns the original document when a later disconnected component cannot solve", () => {
    const movableId = entityId("a-movable-line");
    const lockedId = entityId("z-locked-line");
    const sketch = sketchFixture({
      constraints: [
        {
          id: constraintId("a-horizontal"),
          targets: [{ entityId: movableId, kind: "entity" }],
          type: "horizontal",
        },
        {
          id: constraintId("z-horizontal"),
          targets: [{ entityId: lockedId, kind: "entity" }],
          type: "horizontal",
        },
      ],
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: 4, y: 1 },
          id: movableId,
          kind: "line",
          start: { x: 0, y: 0 },
        },
        {
          construction: false,
          end: { x: 14, y: 3 },
          id: lockedId,
          kind: "line",
          locked: true,
          start: { x: 10, y: 2 },
        },
      ],
    });
    const before = JSON.stringify(sketch);

    const result = solveSketchConstraints(sketch);

    expect(result.status).toBe("proven-inconsistent");
    expect(result.state).toBe(sketch);
    expect(JSON.stringify(sketch)).toBe(before);
    if (result.status !== "proven-inconsistent") return;
    expect(result.componentId).toBe("constraint:z-horizontal");
    expect(result.result?.reason).toBe("no-free-parameters");
    expect(result.conflictAnalysis).toMatchObject({
      sources: [
        { constraintId: constraintId("z-horizontal"), kind: "constraint" },
        { entityId: lockedId, kind: "entityLock" },
      ],
      status: "certified",
    });
  });

  it("uses transient edit goals to choose the manipulated side of an under-constrained relation", () => {
    const lineId = entityId("editable-line");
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
    const startId = pointIdForFixtureNode(sketch, lineId, "start");
    const endId = pointIdForFixtureNode(sketch, lineId, "end");
    const startEdit = solveSketchConstraints(sketch, {
      editGoals: [
        {
          acceptanceTolerance: 1e-8,
          id: "move-start-y",
          objectiveScale: 1,
          parameterId: `point:${startId}:y`,
          target: 5,
        },
      ],
    });
    const endEdit = solveSketchConstraints(sketch, {
      editGoals: [
        {
          acceptanceTolerance: 1e-8,
          id: "move-end-y",
          objectiveScale: 1,
          parameterId: `point:${endId}:y`,
          target: -3,
        },
      ],
    });

    expect(startEdit.status).toBe("solved");
    expect(endEdit.status).toBe("solved");
    if (startEdit.status !== "solved" || endEdit.status !== "solved") return;
    expect(startEdit.state.points.find((point) => point.id === startId)?.y).toBeCloseTo(5, 7);
    expect(startEdit.state.points.find((point) => point.id === endId)?.y).toBeCloseTo(5, 7);
    expect(endEdit.state.points.find((point) => point.id === startId)?.y).toBeCloseTo(-3, 7);
    expect(endEdit.state.points.find((point) => point.id === endId)?.y).toBeCloseTo(-3, 7);
  });

  it("rejects a fixed-parameter edit before extraction without fabricating a core", () => {
    const lineId = entityId("goal-locked-line");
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
    const startId = pointIdForFixtureNode(sketch, lineId, "start");
    const result = solveSketchConstraints(sketch, {
      editGoals: [
        {
          acceptanceTolerance: 1e-8,
          id: "move-locked-start",
          objectiveScale: 1,
          parameterId: `point:${startId}:x`,
          target: 2,
        },
      ],
    });

    expect(result.status).toBe("failed");
    expect("conflictAnalysis" in result).toBe(false);
  });

  it("certifies the registered Parallel and Perpendicular contradiction", () => {
    const firstId = entityId("parallel-perpendicular-a");
    const secondId = entityId("parallel-perpendicular-b");
    const sketch = sketchFixture({
      constraints: [
        {
          id: constraintId("parallel"),
          targets: [
            { entityId: firstId, kind: "entity" },
            { entityId: secondId, kind: "entity" },
          ],
          type: "parallel",
        },
        {
          id: constraintId("perpendicular"),
          targets: [
            { entityId: firstId, kind: "entity" },
            { entityId: secondId, kind: "entity" },
          ],
          type: "perpendicular",
        },
      ],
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
          end: { x: 4, y: 2 },
          id: secondId,
          kind: "line",
          start: { x: 0, y: 2 },
        },
      ],
    });

    const result = solveSketchConstraints(sketch);

    expect(result.status).toBe("proven-inconsistent");
    if (result.status !== "proven-inconsistent") return;
    expect(result.conflictAnalysis).toMatchObject({
      minimal: true,
      sources: [
        { constraintId: constraintId("parallel"), kind: "constraint" },
        { constraintId: constraintId("perpendicular"), kind: "constraint" },
      ],
      status: "certified",
    });
  });

  it("rejects equation-free fixed geometry outside the canonical scalar domain", () => {
    const lineSketch = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: modelCoordinateEnvelope + 1, y: 0 },
          id: entityId("outside-line"),
          kind: "line",
          locked: true,
          start: { x: modelCoordinateEnvelope, y: 0 },
        },
      ],
    });
    const circleSketch = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          center: { x: 0, y: 0 },
          construction: false,
          id: entityId("outside-circle"),
          kind: "circle",
          locked: true,
          radius: modelCoordinateEnvelope + 1,
        },
      ],
    });

    expect(solveSketchConstraints(lineSketch)).toMatchObject({
      state: lineSketch,
      status: "failed",
    });
    expect(solveSketchConstraints(circleSketch)).toMatchObject({
      state: circleSketch,
      status: "failed",
    });
  });

  it("solves a coordinated endpoint swap as one Line domain component", () => {
    const lineId = entityId("swap-line");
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
    const endId = pointIdForFixtureNode(sketch, lineId, "end");

    const result = solveSketchConstraints(sketch, {
      editGoals: [
        {
          acceptanceTolerance: 1e-8,
          id: "swap-start",
          objectiveScale: 1,
          parameterId: `point:${startId}:x`,
          target: 4,
        },
        {
          acceptanceTolerance: 1e-8,
          id: "swap-end",
          objectiveScale: 1,
          parameterId: `point:${endId}:x`,
          target: 0,
        },
      ],
    });

    expect(result.status).toBe("solved");
    if (result.status !== "solved") return;
    expect(result.solveEvidence).toHaveLength(1);
    expect(result.components).toHaveLength(1);
    expect(result.state.points.find((point) => point.id === startId)?.x).toBeCloseTo(4, 7);
    expect(result.state.points.find((point) => point.id === endId)?.x).toBeCloseTo(0, 7);
  });

  it("rejects a transient edit goal owned by fixed equation-free geometry", () => {
    const lineId = entityId("fixed-edit-line");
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
    const startId = pointIdForFixtureNode(sketch, lineId, "start");

    const result = solveSketchConstraints(sketch, {
      editGoals: [
        {
          acceptanceTolerance: 1e-8,
          id: "move-fixed-start",
          objectiveScale: 1,
          parameterId: `point:${startId}:x`,
          target: 2,
        },
      ],
    });

    expect(result.status).toBe("failed");
    expect(result.state).toBe(sketch);
    if (result.status !== "failed") return;
    expect(result.result?.reason).toBe("invalid-input");
  });
});
