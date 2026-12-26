import { describe, expect, it } from "vitest";
import { solverGroundTruthFixtures } from "../test/solverGroundTruthFixtures";
import { constraintId, dimensionalConstraintId, dimensionId, entityId } from "../test/idHelpers";
import { sketchFixture } from "../test/sketchFixture";
import type { SketchState } from "../model/sketch";
import { analyzeSketchConstraints } from "./analyzeSketchConstraints";

describe("analyzeSketchConstraints", () => {
  it("reproduces every hand-checked DoF and conflict fixture through the canonical solver", () => {
    for (const fixture of solverGroundTruthFixtures) {
      const analysis = analyzeSketchConstraints(fixture.sketch);
      if (fixture.expectation.status === "conflicting") {
        expect(analysis.status, fixture.id).toBe("conflicting");
        if (analysis.status !== "conflicting") continue;
        expect(analysis.conflictConstraintIds, fixture.id).toEqual(
          fixture.expectation.minimalConflictConstraintIds,
        );
        continue;
      }

      expect(analysis.status, fixture.id).toBe(
        fixture.expectation.degreesOfFreedom === 0 ? "fully-constrained" : "under-constrained",
      );
      expect(analysis.degreesOfFreedom, fixture.id).toBe(fixture.expectation.degreesOfFreedom);
    }
  });

  it("reports an empty sketch separately from a fully constrained sketch", () => {
    expect(
      analyzeSketchConstraints(sketchFixture({ constraints: [], dimensions: [], entities: [] }))
        .status,
    ).toBe("empty");
  });

  it("does not let a reference dimension reduce degrees of freedom", () => {
    const baseline = solverGroundTruthFixtures.find((fixture) => fixture.id === "free-line-4-dof");
    if (!baseline) throw new Error("Expected free-line ground-truth fixture");
    const line = baseline.sketch.entities[0];
    if (!line || line.kind !== "line") throw new Error("Expected line fixture");
    const constraintId = dimensionalConstraintId("reference-length");
    const sketch: SketchState = {
      ...baseline.sketch,
      constraints: [
        ...baseline.sketch.constraints,
        {
          id: constraintId,
          mode: "reference" as const,
          targets: [
            { kind: "point" as const, pointId: line.startPointId },
            { kind: "point" as const, pointId: line.endPointId },
          ] as const,
          type: "distance" as const,
        },
      ],
      dimensions: [
        ...baseline.sketch.dimensions,
        { constraintId, id: dimensionId("reference-length") },
      ],
    };

    expect(analyzeSketchConstraints(sketch)).toMatchObject({
      degreesOfFreedom: 4,
      locallyRedundantConstraintIds: [],
      status: "under-constrained",
    });
  });

  it("is deterministic and leaves the canonical sketch unchanged", () => {
    const fixture = solverGroundTruthFixtures[1];
    if (!fixture) throw new Error("Expected solver ground-truth fixture");
    const before = JSON.stringify(fixture.sketch);
    const first = analyzeSketchConstraints(fixture.sketch);
    const second = analyzeSketchConstraints(fixture.sketch);

    expect(second).toEqual(first);
    expect(JSON.stringify(fixture.sketch)).toBe(before);
  });

  it("projects certified non-preflight constraint participants without exposing lock internals", () => {
    const lineId = entityId("analysis-locked-line");
    const horizontalId = constraintId("analysis-horizontal");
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
          end: { x: 5, y: 1 },
          id: lineId,
          kind: "line",
          locked: true,
          start: { x: 0, y: 0 },
        },
      ],
    });

    expect(analyzeSketchConstraints(sketch)).toMatchObject({
      conflictAnalysis: {
        sources: [
          { constraintId: horizontalId, kind: "constraint" },
          { entityId: lineId, kind: "entityLock" },
        ],
        status: "certified",
      },
      conflictConstraintIds: [horizontalId],
      status: "conflicting",
    });
  });
});
