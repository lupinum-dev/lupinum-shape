import { isSolverParameterFixed, mapSketchSolverParameters } from "../constraints/solverMapping";
import { solveSketchConstraints } from "../constraints/solver/solveSketchConstraints";
import { productionSolverStressSketch } from "./solverExperimentSketch";

export type ProductionSolverDeterminismEvidence = {
  readonly activeScalarParameters: number;
  readonly degreesOfFreedom: number;
  readonly entities: number;
  readonly repetitions: number;
  readonly serializedResult: string;
};

/**
 * Runs the retained production stress case through the real solver and returns
 * byte-comparable evidence. This deliberately contains no runtime-specific
 * hashing so Node and browsers exercise exactly the same code path.
 */
export function collectProductionSolverDeterminismEvidence(
  repetitions: number,
): ProductionSolverDeterminismEvidence {
  if (!Number.isSafeInteger(repetitions) || repetitions < 1) {
    throw new Error("Determinism repetitions must be a positive safe integer");
  }

  const sketch = productionSolverStressSketch();
  const canonicalInput = JSON.stringify(sketch);
  const first = solveSketchConstraints(sketch);
  if (first.status !== "solved") {
    throw new Error(`Production stress solve returned ${first.status}`);
  }
  const serializedResult = JSON.stringify(first);

  for (let repetition = 1; repetition < repetitions; repetition += 1) {
    if (JSON.stringify(solveSketchConstraints(sketch)) !== serializedResult) {
      throw new Error(`Production stress solve diverged at repetition ${repetition + 1}`);
    }
  }
  if (JSON.stringify(sketch) !== canonicalInput) {
    throw new Error("Production stress solve mutated its canonical input");
  }

  return {
    activeScalarParameters: mapSketchSolverParameters(sketch).filter(
      (parameter) => !isSolverParameterFixed(parameter),
    ).length,
    degreesOfFreedom: first.components.reduce(
      (total, component) => total + (component.degreesOfFreedom ?? 0),
      0,
    ),
    entities: sketch.entities.length,
    repetitions,
    serializedResult,
  };
}
