import type { ConstraintId } from "../../model/ids";
import type { SolveSketchConstraintsResult } from "./solveSketchConstraints";
import type { ComponentConflictAnalysis } from "./solveSketchConstraints";

export type SolverEvidence = {
  readonly componentIds: readonly string[];
  readonly conflictConstraintIds: readonly ConstraintId[];
  readonly conflictAnalysis?: ComponentConflictAnalysis;
  readonly degreesOfFreedom: number | null;
  readonly iterations: number;
  readonly locallyRedundantConstraintIds: readonly ConstraintId[];
  readonly message?: string;
  readonly status: SolveSketchConstraintsResult["status"];
  readonly violatedEquationIds: readonly string[];
  readonly violatedGoalIds: readonly string[];
};

/** Produces deterministic support evidence without exposing transient goals or closures. */
export function solverEvidenceFromResult(result: SolveSketchConstraintsResult): SolverEvidence {
  const components = "components" in result && result.components ? result.components : [];
  const numerical = "result" in result ? result.result : undefined;
  const conflictConstraintIds = [
    ...new Set([
      ...result.preflight.conflicts.flatMap((conflict) => conflict.constraintIds),
      ...(result.status === "proven-inconsistent" && result.conflictAnalysis?.status === "certified"
        ? result.conflictAnalysis.sources.flatMap((source) =>
            source.kind === "constraint" ? [source.constraintId] : [],
          )
        : []),
    ]),
  ].sort((first, second) => first.localeCompare(second));
  return {
    componentIds: components.map((component) => component.id),
    ...(result.status === "proven-inconsistent" && result.conflictAnalysis
      ? { conflictAnalysis: result.conflictAnalysis }
      : {}),
    conflictConstraintIds,
    degreesOfFreedom:
      result.status === "solved"
        ? components.reduce((total, component) => total + (component.degreesOfFreedom ?? 0), 0)
        : null,
    iterations:
      result.status === "solved"
        ? result.solveEvidence.reduce((total, evidence) => total + evidence.result.iterations, 0)
        : (numerical?.iterations ?? 0),
    locallyRedundantConstraintIds: [
      ...new Set(components.flatMap((component) => component.locallyRedundantConstraintIds)),
    ].sort((first, second) => first.localeCompare(second)),
    ...(result.status === "blocked"
      ? { message: result.compilation.diagnostics.map((item) => item.message).join("; ") }
      : numerical
        ? { message: numerical.reason }
        : {}),
    status: result.status,
    violatedEquationIds:
      numerical && "violatedEquationIds" in numerical ? numerical.violatedEquationIds : [],
    violatedGoalIds: numerical && "violatedGoalIds" in numerical ? numerical.violatedGoalIds : [],
  };
}
