import { isSolverParameterFixed, type SolverParameter } from "../solverMapping";
import type { SolverEquation, SolverParameterId } from "./types";

export const solverFiniteDifferenceStep = 1e-6;
export const solverRankRelativeTolerance = 1e-9;

export type EvaluatedSystemOptions = {
  /** Optional package-domain guard used for finite-difference candidates. */
  readonly candidateIsValid?: (parameters: readonly SolverParameter[]) => boolean;
  /** Relative central-difference step, scaled by max(1, |value|). */
  readonly finiteDifferenceStep?: number;
  /** Pivot threshold after deterministic row normalization. */
  readonly rankRelativeTolerance?: number;
};

export type SolverSystemValidationIssue = {
  readonly code:
    | "duplicate-equation-id"
    | "duplicate-parameter-id"
    | "duplicate-parameter-reference"
    | "empty-equation-id"
    | "empty-parameter-id"
    | "evaluation-error"
    | "fixed-parameter-edit"
    | "invalid-equation-metric"
    | "invalid-option"
    | "missing-parameter"
    | "non-finite-parameter"
    | "non-finite-residual"
    | "undefined-equation-domain";
  readonly equationId?: string;
  readonly parameterId?: string;
};

export type EvaluatedSolverSystem = {
  readonly equations: readonly SolverEquation[];
  readonly freeParameters: readonly SolverParameter[];
  readonly jacobian: readonly (readonly number[])[];
  readonly maximumResidual: number;
  readonly maximumScaledResidual: number;
  readonly objectiveResiduals: readonly number[];
  readonly parameters: readonly SolverParameter[];
  readonly rank: number;
  readonly rawResiduals: readonly number[];
  readonly satisfied: boolean;
};

export type EvaluatedSolverSystemResult =
  | { readonly issues: readonly SolverSystemValidationIssue[]; readonly ok: false }
  | { readonly ok: true; readonly system: EvaluatedSolverSystem };

/** Evaluates residuals, one shared finite-difference Jacobian, and local rank. */
export function evaluateSolverSystem(
  parameters: readonly SolverParameter[],
  equations: readonly SolverEquation[],
  options: EvaluatedSystemOptions = {},
): EvaluatedSolverSystemResult {
  const issues = validateSolverSystemIr(parameters, equations, options);
  if (issues.length > 0) return { issues, ok: false };
  const orderedParameters = [...parameters].sort(compareById);
  const orderedEquations = [...equations].sort(compareById);
  const freeParameters = orderedParameters.filter(
    (parameter) => !isSolverParameterFixed(parameter),
  );
  const values = new Map(orderedParameters.map((parameter) => [parameter.id, parameter.value]));
  const residuals = evaluateEquations(orderedEquations, values);
  if (!residuals.ok) return { issues: [residuals.issue], ok: false };
  const step = options.finiteDifferenceStep ?? solverFiniteDifferenceStep;
  const jacobian: number[][] = [];
  for (let equationIndex = 0; equationIndex < orderedEquations.length; equationIndex += 1) {
    const equation = orderedEquations[equationIndex];
    if (!equation) continue;
    const dependencyIds = new Set(equation.parameterIds);
    const row: number[] = [];
    for (const parameter of freeParameters) {
      if (!dependencyIds.has(parameter.id)) {
        row.push(0);
        continue;
      }
      const analyticDerivative = equation.derivative?.(
        parameter.id,
        (id) => values.get(id) ?? Number.NaN,
      );
      if (analyticDerivative !== undefined) {
        const derivative = analyticDerivative / equation.metric.objectiveScale;
        if (!Number.isFinite(derivative)) {
          return {
            issues: [
              { code: "non-finite-residual", equationId: equation.id, parameterId: parameter.id },
            ],
            ok: false,
          };
        }
        row.push(derivative);
        continue;
      }
      const delta = step * Math.max(1, Math.abs(parameter.value));
      const positive = sampleEquation(
        orderedParameters,
        values,
        equation,
        parameter.id,
        parameter.value + delta,
        options.candidateIsValid,
      );
      const negative = sampleEquation(
        orderedParameters,
        values,
        equation,
        parameter.id,
        parameter.value - delta,
        options.candidateIsValid,
      );
      if (positive.status === "failed") return { issues: [positive.issue], ok: false };
      if (negative.status === "failed") return { issues: [negative.issue], ok: false };
      const baseValue = residuals.objective[equationIndex] ?? 0;
      const derivative =
        positive.status === "evaluated" && negative.status === "evaluated"
          ? (positive.value - negative.value) / (2 * delta)
          : positive.status === "evaluated"
            ? (positive.value - baseValue) / delta
            : negative.status === "evaluated"
              ? (baseValue - negative.value) / delta
              : Number.NaN;
      if (!Number.isFinite(derivative)) {
        return {
          issues: [{ code: "undefined-equation-domain", equationId: equation.id }],
          ok: false,
        };
      }
      row.push(derivative);
    }
    jacobian.push(row);
  }
  const maximumResidual = Math.max(0, ...residuals.raw.map((value) => Math.abs(value)));
  const maximumScaledResidual = Math.max(0, ...residuals.objective.map((value) => Math.abs(value)));
  return {
    ok: true,
    system: {
      equations: orderedEquations,
      freeParameters,
      jacobian,
      maximumResidual,
      maximumScaledResidual,
      objectiveResiduals: residuals.objective,
      parameters: orderedParameters,
      rank: matrixRank(jacobian, options.rankRelativeTolerance ?? solverRankRelativeTolerance),
      rawResiduals: residuals.raw,
      satisfied: orderedEquations.every(
        (equation, index) =>
          Math.abs(residuals.raw[index] ?? Number.POSITIVE_INFINITY) <=
          equation.metric.acceptanceTolerance,
      ),
    },
  };
}

function sampleEquation(
  parameters: readonly SolverParameter[],
  baseValues: ReadonlyMap<SolverParameterId, number>,
  equation: SolverEquation,
  parameterId: SolverParameterId,
  parameterValue: number,
  candidateIsValid: EvaluatedSystemOptions["candidateIsValid"],
):
  | { readonly status: "evaluated"; readonly value: number }
  | { readonly status: "undefined" }
  | { readonly issue: SolverSystemValidationIssue; readonly status: "failed" } {
  if (!candidateIsValid) {
    const valueAt = (id: SolverParameterId): number => {
      const value = id === parameterId ? parameterValue : baseValues.get(id);
      if (value === undefined) throw new Error(`Validated solver parameter ${id} is missing`);
      return value;
    };
    try {
      if (!equation.isDefined(valueAt)) return { status: "undefined" };
    } catch {
      return { status: "undefined" };
    }
    let value: number;
    try {
      value = equation.evaluate(valueAt) / equation.metric.objectiveScale;
    } catch {
      return {
        issue: { code: "evaluation-error", equationId: equation.id, parameterId },
        status: "failed",
      };
    }
    return Number.isFinite(value)
      ? { status: "evaluated", value }
      : {
          issue: { code: "non-finite-residual", equationId: equation.id, parameterId },
          status: "failed",
        };
  }
  const candidate = parameters.map((parameter) =>
    parameter.id === parameterId ? { ...parameter, value: parameterValue } : parameter,
  );
  if (candidateIsValid) {
    try {
      if (!candidateIsValid(candidate)) return { status: "undefined" };
    } catch {
      return {
        issue: { code: "evaluation-error", equationId: equation.id, parameterId },
        status: "failed",
      };
    }
  }
  const values = new Map(candidate.map((parameter) => [parameter.id, parameter.value]));
  if (!equationDefined(equation, values)) return { status: "undefined" };
  let value: number;
  try {
    value = evaluateEquation(equation, values) / equation.metric.objectiveScale;
  } catch {
    return {
      issue: { code: "evaluation-error", equationId: equation.id, parameterId },
      status: "failed",
    };
  }
  return Number.isFinite(value)
    ? { status: "evaluated", value }
    : {
        issue: { code: "non-finite-residual", equationId: equation.id, parameterId },
        status: "failed",
      };
}

/** Validates canonical solver IR without evaluating residuals or building a Jacobian. */
export function validateSolverSystemIr(
  parameters: readonly SolverParameter[],
  equations: readonly SolverEquation[],
  options: EvaluatedSystemOptions,
): SolverSystemValidationIssue[] {
  const issues: SolverSystemValidationIssue[] = [];
  const parameterIds = new Set<string>();
  for (const parameter of parameters) {
    if (parameter.id.length === 0)
      issues.push({ code: "empty-parameter-id", parameterId: parameter.id });
    if (parameterIds.has(parameter.id))
      issues.push({ code: "duplicate-parameter-id", parameterId: parameter.id });
    parameterIds.add(parameter.id);
    if (!Number.isFinite(parameter.value))
      issues.push({ code: "non-finite-parameter", parameterId: parameter.id });
  }
  const equationIds = new Set<string>();
  for (const equation of equations) {
    if (equation.id.length === 0)
      issues.push({ code: "empty-equation-id", equationId: equation.id });
    if (equationIds.has(equation.id))
      issues.push({ code: "duplicate-equation-id", equationId: equation.id });
    equationIds.add(equation.id);
    const references = new Set<string>();
    for (const parameterId of equation.parameterIds) {
      if (references.has(parameterId))
        issues.push({
          code: "duplicate-parameter-reference",
          equationId: equation.id,
          parameterId,
        });
      references.add(parameterId);
      if (!parameterIds.has(parameterId))
        issues.push({ code: "missing-parameter", equationId: equation.id, parameterId });
    }
    if (
      !Number.isFinite(equation.metric.acceptanceTolerance) ||
      equation.metric.acceptanceTolerance <= 0 ||
      !Number.isFinite(equation.metric.objectiveScale) ||
      equation.metric.objectiveScale <= 0
    )
      issues.push({ code: "invalid-equation-metric", equationId: equation.id });
  }
  const numericOptions = [options.finiteDifferenceStep, options.rankRelativeTolerance].filter(
    (value) => value !== undefined,
  );
  if (numericOptions.some((value) => !Number.isFinite(value) || value <= 0))
    issues.push({ code: "invalid-option" });
  return issues;
}

function evaluateEquations(
  equations: readonly SolverEquation[],
  values: ReadonlyMap<SolverParameterId, number>,
):
  | { readonly issue: SolverSystemValidationIssue; readonly ok: false }
  | {
      readonly objective: readonly number[];
      readonly ok: true;
      readonly raw: readonly number[];
    } {
  const raw: number[] = [];
  const objective: number[] = [];
  for (const equation of equations) {
    if (!equationDefined(equation, values))
      return {
        issue: { code: "undefined-equation-domain", equationId: equation.id },
        ok: false,
      };
    let value: number;
    try {
      value = evaluateEquation(equation, values);
    } catch {
      return { issue: { code: "evaluation-error", equationId: equation.id }, ok: false };
    }
    if (!Number.isFinite(value))
      return { issue: { code: "non-finite-residual", equationId: equation.id }, ok: false };
    raw.push(value);
    objective.push(value / equation.metric.objectiveScale);
  }
  return { objective, ok: true, raw };
}

function equationDefined(
  equation: SolverEquation,
  values: ReadonlyMap<SolverParameterId, number>,
): boolean {
  try {
    return equation.isDefined((id) => {
      const value = values.get(id);
      if (value === undefined) throw new Error(`Validated solver parameter ${id} is missing`);
      return value;
    });
  } catch {
    return false;
  }
}

function evaluateEquation(
  equation: SolverEquation,
  values: ReadonlyMap<SolverParameterId, number>,
): number {
  return equation.evaluate((id) => {
    const value = values.get(id);
    if (value === undefined) throw new Error(`Validated solver parameter ${id} is missing`);
    return value;
  });
}

function matrixRank(input: readonly (readonly number[])[], tolerance: number): number {
  const inputColumns = input[0]?.length ?? 0;
  const active = Array.from({ length: inputColumns }, () => false);
  for (const row of input) {
    for (let column = 0; column < inputColumns; column += 1) {
      if ((row[column] ?? 0) !== 0) active[column] = true;
    }
  }
  const activeColumns = active.flatMap((isActive, column) => (isActive ? [column] : []));
  const matrix = input.map((row) => {
    const compact = activeColumns.map((column) => row[column] ?? 0);
    const scale = Math.max(0, ...compact.map((value) => Math.abs(value)));
    return scale === 0 ? compact : compact.map((value) => value / scale);
  });
  const rows = matrix.length;
  const columns = matrix[0]?.length ?? 0;
  let pivotRow = 0;
  for (let column = 0; column < columns && pivotRow < rows; column += 1) {
    let selected = pivotRow;
    for (let row = pivotRow + 1; row < rows; row += 1) {
      if (Math.abs(matrix[row]?.[column] ?? 0) > Math.abs(matrix[selected]?.[column] ?? 0))
        selected = row;
    }
    if (Math.abs(matrix[selected]?.[column] ?? 0) <= tolerance) continue;
    const current = matrix[pivotRow];
    const replacement = matrix[selected];
    if (!current || !replacement) continue;
    matrix[pivotRow] = replacement;
    matrix[selected] = current;
    const pivot = replacement[column];
    if (pivot === undefined) continue;
    for (let row = pivotRow + 1; row < rows; row += 1) {
      const target = matrix[row];
      if (!target) continue;
      const factor = (target[column] ?? 0) / pivot;
      if (factor === 0) continue;
      for (let next = column; next < columns; next += 1)
        target[next] = (target[next] ?? 0) - factor * (replacement[next] ?? 0);
    }
    pivotRow += 1;
  }
  return pivotRow;
}

function compareById(first: { readonly id: string }, second: { readonly id: string }): number {
  return first.id.localeCompare(second.id);
}
