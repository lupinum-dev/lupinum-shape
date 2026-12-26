import type { ConstraintId } from "../model/ids";
import type { SketchState } from "../model/sketch";
import { solveSketchConstraints } from "./solver/solveSketchConstraints";
import type { ComponentConflictAnalysis } from "./solver/solveSketchConstraints";

type ConstraintAnalysisEvidence = {
  readonly conflictAnalysis?: ComponentConflictAnalysis;
  readonly conflictConstraintIds: readonly ConstraintId[];
  readonly locallyRedundantConstraintIds: readonly ConstraintId[];
};

export type SketchConstraintAnalysis =
  | (ConstraintAnalysisEvidence & {
      readonly degreesOfFreedom: null;
      readonly status: "blocked" | "conflicting" | "indeterminate" | "invalid";
    })
  | (ConstraintAnalysisEvidence & {
      readonly degreesOfFreedom: number;
      readonly status: "empty" | "fully-constrained" | "under-constrained";
    });

/**
 * Projects the canonical solver into product-level sketch status without
 * mutating the input or exposing solver implementation details. Recompute on
 * document revisions, not pointer movement.
 */
export function analyzeSketchConstraints(state: SketchState): SketchConstraintAnalysis {
  const result = solveSketchConstraints(state);
  const conflictConstraintIds = uniqueConstraintIds([
    ...result.preflight.conflicts.flatMap((conflict) => conflict.constraintIds),
    ...(result.status === "proven-inconsistent" && result.conflictAnalysis?.status === "certified"
      ? result.conflictAnalysis.sources.flatMap((source) =>
          source.kind === "constraint" ? [source.constraintId] : [],
        )
      : []),
  ]);
  const preflightRedundancies = result.preflight.redundancies.flatMap(
    (redundancy) => redundancy.constraintIds,
  );

  if (result.status === "solved") {
    const degreesOfFreedom = result.components.reduce(
      (total, component) => total + (component.degreesOfFreedom ?? 0),
      0,
    );
    return {
      conflictConstraintIds: [],
      degreesOfFreedom,
      locallyRedundantConstraintIds: uniqueConstraintIds([
        ...preflightRedundancies,
        ...result.components.flatMap((component) => component.locallyRedundantConstraintIds),
      ]),
      status:
        state.entities.length === 0
          ? "empty"
          : degreesOfFreedom === 0
            ? "fully-constrained"
            : "under-constrained",
    };
  }

  const locallyRedundantConstraintIds = uniqueConstraintIds(preflightRedundancies);
  if (result.status === "proven-inconsistent") {
    return {
      ...(result.conflictAnalysis ? { conflictAnalysis: result.conflictAnalysis } : {}),
      conflictConstraintIds,
      degreesOfFreedom: null,
      locallyRedundantConstraintIds,
      status: "conflicting",
    };
  }
  return {
    conflictConstraintIds,
    degreesOfFreedom: null,
    locallyRedundantConstraintIds,
    status:
      result.status === "blocked"
        ? "blocked"
        : result.status === "indeterminate"
          ? "indeterminate"
          : "invalid",
  };
}

function uniqueConstraintIds(ids: readonly ConstraintId[]): ConstraintId[] {
  return [...new Set(ids)].sort((first, second) => first.localeCompare(second));
}
