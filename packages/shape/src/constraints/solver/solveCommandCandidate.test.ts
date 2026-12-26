import { describe, expect, it } from "vitest";
import { applyPatchSet } from "../../transactions/patchApplier";
import { solverGroundTruthFixtures } from "../../test/solverGroundTruthFixtures";
import { dimensionId, dimensionalConstraintId, entityId } from "../../test/idHelpers";
import { sketchFixture } from "../../test/sketchFixture";
import type { SketchState } from "../../model/sketch";
import { solveCommandCandidate } from "./solveCommandCandidate";

describe("solveCommandCandidate", () => {
  it("emits only canonical solver-parameter patches that replay to the solved state", () => {
    const fixture = solverGroundTruthFixtures.find(
      (candidate) => candidate.id === "dimensioned-rectangle-2-dof",
    );
    expect(fixture).toBeDefined();
    if (!fixture) return;
    const changedPoint = fixture.sketch.points.find((point) => point.x === 6 && point.y === 0);
    expect(changedPoint).toBeDefined();
    if (!changedPoint) return;
    const candidate: SketchState = {
      ...fixture.sketch,
      points: fixture.sketch.points.map((point) =>
        point.id === changedPoint.id ? { ...point, x: 7, y: 0.5 } : point,
      ),
    };

    const solved = solveCommandCandidate(candidate);

    expect(solved.status).toBe("solved");
    if (solved.status !== "solved") return;
    expect(solved.patches.length).toBeGreaterThan(0);
    expect(solved.patches.every((patch) => patch.kind === "pointReplace")).toBe(true);
    expect(applyPatchSet(candidate, solved.patches)).toEqual(solved.state);
    expect(solved.state.constraints).toEqual(candidate.constraints);
    expect(solved.state.dimensions).toEqual(candidate.dimensions);
  });

  it("emits an entity scalar replacement for a driven Circle radius", () => {
    const radiusConstraintId = dimensionalConstraintId("radius-8");
    const candidate = sketchFixture({
      constraints: [
        {
          id: radiusConstraintId,
          mode: "driving",
          targets: [{ entityId: entityId("circle"), kind: "entity" }],
          type: "radius",
          value: 8,
        },
      ],
      dimensions: [{ constraintId: radiusConstraintId, id: dimensionId("radius-8") }],
      entities: [
        {
          center: { x: 0, y: 0 },
          construction: false,
          id: entityId("circle"),
          kind: "circle",
          radius: 5,
        },
      ],
    });

    const solved = solveCommandCandidate(candidate);

    expect(solved.status).toBe("solved");
    if (solved.status !== "solved") return;
    expect(solved.patches).toMatchObject([{ entityId: entityId("circle"), kind: "entityReplace" }]);
    expect(applyPatchSet(candidate, solved.patches)).toEqual(solved.state);
    const circle = solved.state.entities[0];
    expect(circle?.kind).toBe("circle");
    if (circle?.kind !== "circle") return;
    expect(circle.radius).toBeCloseTo(8, 9);
  });

  it("returns no patches and preserves the candidate for a proven conflict", () => {
    const fixture = solverGroundTruthFixtures.find(
      (candidate) => candidate.id === "incompatible-circle-radius-conflict",
    );
    expect(fixture).toBeDefined();
    if (!fixture) return;

    const rejected = solveCommandCandidate(fixture.sketch);

    expect(rejected.status).toBe("rejected");
    expect(rejected.patches).toEqual([]);
    expect(rejected.state).toBe(fixture.sketch);
    expect(rejected.result.status).toBe("proven-inconsistent");
  });
});
