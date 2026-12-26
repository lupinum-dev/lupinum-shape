import { describe, expect, it } from "vitest";
import { solverGroundTruthFixtures } from "../../test/solverGroundTruthFixtures";
import { mapSketchSolverParameters } from "../solverMapping";
import { compileSolverEquations } from "./compileEquations";
import { analyzeSolvedEquationComponents } from "./systemAnalysis";

describe("solver foundation ground truth", () => {
  it("reproduces every hand-checked solvable DoF and conflicting source set", () => {
    for (const fixture of solverGroundTruthFixtures) {
      const compilation = compileSolverEquations(fixture.sketch);
      expect(compilation.diagnostics, fixture.id).toEqual([]);
      expect(compilation.blocked, fixture.id).toBe(false);

      const analysis = analyzeSolvedEquationComponents(
        mapSketchSolverParameters(fixture.sketch),
        compilation.equations,
      );
      expect(analysis.ok, fixture.id).toBe(true);
      if (!analysis.ok) continue;

      if (fixture.expectation.status === "solvable") {
        expect(
          analysis.components.reduce(
            (total, component) => total + (component.degreesOfFreedom ?? 0),
            0,
          ),
          fixture.id,
        ).toBe(fixture.expectation.degreesOfFreedom);
        expect(
          analysis.components.every((component) => component.status === "solvable"),
          fixture.id,
        ).toBe(true);
        continue;
      }

      const conflictingConstraintIds = new Set(
        analysis.components
          .filter((component) => component.status === "conflicting")
          .flatMap((component) =>
            component.equations.flatMap((equation) =>
              equation.source.kind === "constraint" ? [equation.source.constraintId] : [],
            ),
          ),
      );
      for (const constraintId of fixture.expectation.minimalConflictConstraintIds) {
        expect(conflictingConstraintIds.has(constraintId), fixture.id).toBe(true);
      }
    }
  });
});
