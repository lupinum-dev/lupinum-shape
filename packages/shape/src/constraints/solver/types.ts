import type { ConstraintId, EntityId } from "../../model/ids";
import type { SolverParameter } from "../solverMapping";

export type SolverParameterId = SolverParameter["id"];

export type SolverEquationSource =
  | { readonly kind: "constraint"; readonly constraintId: ConstraintId }
  | { readonly kind: "entityInvariant"; readonly entityId: EntityId };

export type SolverEquationSourceKey = `constraint:${ConstraintId}` | `entityInvariant:${EntityId}`;

export type SolverResidualMetric = {
  readonly acceptanceTolerance: number;
  readonly objectiveScale: number;
  readonly quantity: "angle" | "length";
};

export type SolverEquation = {
  readonly derivative?: (
    parameterId: SolverParameterId,
    value: (id: SolverParameterId) => number,
  ) => number | undefined;
  readonly evaluate: (value: (id: SolverParameterId) => number) => number;
  readonly id: `${string}:${string}`;
  readonly isDefined: (value: (id: SolverParameterId) => number) => boolean;
  readonly metric: SolverResidualMetric;
  readonly parameterIds: readonly SolverParameterId[];
  readonly source: SolverEquationSource;
};

export type EquationCompileDiagnosticCode =
  | "degenerate-target"
  | "missing-target"
  | "unsupported-semantic";

export type EquationCompileDiagnostic = {
  readonly code: EquationCompileDiagnosticCode;
  readonly message: string;
  readonly parameterIds: readonly SolverParameterId[];
  readonly severity: "blocking";
  readonly source: SolverEquationSource;
};

export type EquationCompilation = {
  readonly blocked: boolean;
  readonly diagnostics: readonly EquationCompileDiagnostic[];
  readonly equations: readonly SolverEquation[];
};

export function solverEquationSourceKey(source: SolverEquationSource): SolverEquationSourceKey {
  return source.kind === "constraint"
    ? `constraint:${source.constraintId}`
    : `entityInvariant:${source.entityId}`;
}
