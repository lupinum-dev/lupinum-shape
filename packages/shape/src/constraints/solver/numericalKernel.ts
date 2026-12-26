import {
  modelCoordinateEnvelope,
  modelGeometryDegeneracyTolerance,
} from "../../geometry/numericPolicy";
import { isSolverParameterFixed, type SolverParameter } from "../solverMapping";
import {
  evaluateSolverSystem,
  solverFiniteDifferenceStep,
  type EvaluatedSolverSystem,
  type SolverSystemValidationIssue,
} from "./evaluatedSystem";
import type { SolverEquation, SolverParameterId } from "./types";
import { solverParametersInCanonicalDomain } from "./parameterDomain";

export type SolverEditGoal = {
  readonly acceptanceTolerance: number;
  readonly id: string;
  readonly objectiveScale: number;
  readonly parameterId: SolverParameterId;
  readonly target: number;
};

export type NumericalSolverOptions = {
  readonly candidateDomain?: (parameters: readonly SolverParameter[]) => boolean;
  readonly finiteDifferenceStep?: number;
  readonly initialDamping?: number;
  readonly maxDomainRejectedIterations?: number;
  readonly maxIterations?: number;
  readonly maxJacobianAttempts?: number;
  readonly maxLineSearchSteps?: number;
  readonly stayNearWeight?: number;
  readonly stepTolerance?: number;
};

export type NumericalSolverEvidence = {
  readonly damping: number;
  readonly domainRejectedTrials: number;
  readonly editObjective: number;
  readonly equationObjective: number;
  readonly evaluations: number;
  readonly iterations: number;
  readonly parameters: readonly SolverParameter[];
  readonly softObjective: number;
  readonly violatedEquationIds: readonly SolverEquation["id"][];
  readonly violatedGoalIds: readonly string[];
};

export type NumericalSolverResult =
  | (NumericalSolverEvidence & {
      readonly reason: "satisfied";
      readonly status: "solved";
    })
  | (NumericalSolverEvidence & {
      readonly reason: "no-free-parameters";
      readonly status: "proven-inconsistent";
    })
  | (NumericalSolverEvidence & {
      readonly reason: "max-iterations" | "stationary-point";
      readonly status: "indeterminate";
    })
  | {
      readonly damping: number;
      readonly domainRejectedTrials: number;
      readonly evaluations: number;
      readonly issues: readonly SolverSystemValidationIssue[];
      readonly iterations: number;
      readonly parameters: readonly SolverParameter[];
      readonly reason:
        | "candidate-domain-exhausted"
        | "invalid-input"
        | "non-finite-step"
        | "singular-system"
        | "system-evaluation-failed";
      readonly status: "failed";
    };

type ResolvedOptions = {
  readonly candidateDomain?: (parameters: readonly SolverParameter[]) => boolean;
  readonly finiteDifferenceStep: number;
  readonly initialDamping: number;
  readonly maxDomainRejectedIterations: number;
  readonly maxIterations: number;
  readonly maxJacobianAttempts: number;
  readonly maxLineSearchSteps: number;
  readonly stayNearWeight: number;
  readonly stepTolerance: number;
};

type StayNearGoal = {
  readonly objectiveScale: number;
  readonly parameterId: SolverParameterId;
  readonly target: number;
};

type Merit = {
  readonly editObjective: number;
  readonly equationObjective: number;
  readonly primary: number;
  readonly soft: number;
};

type AcceptedSystem = {
  readonly editResiduals: readonly number[];
  readonly merit: Merit;
  readonly parameters: readonly SolverParameter[];
  readonly stayNearResiduals: readonly number[];
  readonly system: EvaluatedSolverSystem;
};

type SystemEvaluation =
  | {
      readonly evaluations: number;
      readonly issues: readonly SolverSystemValidationIssue[];
      readonly ok: false;
    }
  | { readonly evaluations: number; readonly ok: true; readonly system: EvaluatedSolverSystem };

const defaultOptions: ResolvedOptions = {
  finiteDifferenceStep: solverFiniteDifferenceStep,
  initialDamping: 1e-3,
  maxDomainRejectedIterations: 8,
  maxIterations: 80,
  maxJacobianAttempts: 8,
  maxLineSearchSteps: 16,
  stayNearWeight: 1e-6,
  stepTolerance: 1e-12,
};

/** Deterministic bounded solve over the canonical parameter/equation IR. */
export function solveNumericalLeastSquares(
  parameters: readonly SolverParameter[],
  equations: readonly SolverEquation[],
  editGoals: readonly SolverEditGoal[] = [],
  options: NumericalSolverOptions = {},
): NumericalSolverResult {
  const resolvedOptions = resolveOptions(options);
  const orderedParameters = [...parameters].sort(compareById);
  const orderedEquations = [...equations].sort(compareById);
  const orderedGoals = [...editGoals].sort(compareById);
  if (
    !resolvedOptions ||
    !candidateInDomain(orderedParameters, resolvedOptions.candidateDomain) ||
    !validGoals(orderedParameters, orderedGoals)
  ) {
    return failed(orderedParameters, "invalid-input", [], 0, 0, defaultOptions.initialDamping, 0);
  }

  const freeParameters = orderedParameters.filter(
    (parameter) => !isSolverParameterFixed(parameter),
  );
  const editedParameterIds = new Set(orderedGoals.map((goal) => goal.parameterId));
  const stayNearGoals = freeParameters
    .filter((parameter) => !editedParameterIds.has(parameter.id))
    .map((parameter): StayNearGoal => ({
      objectiveScale: Math.max(1, Math.abs(parameter.value)),
      parameterId: parameter.id,
      target: parameter.value,
    }));
  const stayNearScale = Math.sqrt(
    resolvedOptions.stayNearWeight / Math.max(1, stayNearGoals.length),
  );

  if (orderedEquations.length === 0 && orderedGoals.length > 0) {
    const exactTargets = new Map(orderedGoals.map((goal) => [goal.parameterId, goal.target]));
    const exactParameters = orderedParameters.map((parameter) => {
      const target = exactTargets.get(parameter.id);
      return target === undefined ? parameter : { ...parameter, value: target };
    });
    if (!candidateInDomain(exactParameters, resolvedOptions.candidateDomain))
      return failed(
        orderedParameters,
        "candidate-domain-exhausted",
        [],
        0,
        0,
        resolvedOptions.initialDamping,
        1,
      );
    const exact = evaluateWithAdaptiveJacobian(exactParameters, [], resolvedOptions);
    if (!exact.ok)
      return failed(
        orderedParameters,
        "system-evaluation-failed",
        exact.issues,
        0,
        exact.evaluations,
        resolvedOptions.initialDamping,
        0,
      );
    return completed(
      acceptedSystem(exact.system, orderedGoals, stayNearGoals, stayNearScale),
      orderedGoals,
      "solved",
      "satisfied",
      0,
      exact.evaluations,
      resolvedOptions.initialDamping,
      0,
    );
  }

  let evaluations = 0;
  let damping = resolvedOptions.initialDamping;
  let domainRejectedTrials = 0;
  let consecutiveDomainRejectedIterations = 0;
  const initial = evaluateWithAdaptiveJacobian(
    orderedParameters,
    orderedEquations,
    resolvedOptions,
  );
  evaluations += initial.evaluations;
  if (!initial.ok) {
    return failed(
      orderedParameters,
      "system-evaluation-failed",
      initial.issues,
      0,
      evaluations,
      damping,
      domainRejectedTrials,
    );
  }
  let current = acceptedSystem(initial.system, orderedGoals, stayNearGoals, stayNearScale);
  if (primarySatisfied(current, orderedGoals) && current.merit.soft <= Number.EPSILON) {
    return completed(current, orderedGoals, "solved", "satisfied", 0, evaluations, damping, 0);
  }
  if (freeParameters.length === 0) {
    return completed(
      current,
      orderedGoals,
      "proven-inconsistent",
      "no-free-parameters",
      0,
      evaluations,
      damping,
      0,
    );
  }

  for (let iteration = 1; iteration <= resolvedOptions.maxIterations; iteration += 1) {
    const combined = combinedSystem(current, orderedGoals, stayNearGoals, stayNearScale, damping);
    const solution = solveLinearSystem(combined.matrix, combined.vector);
    if (!solution) {
      damping = Math.min(damping * 10, 1e15);
      if (iteration < resolvedOptions.maxIterations) continue;
      return failed(
        current.parameters,
        "singular-system",
        [],
        iteration,
        evaluations,
        damping,
        domainRejectedTrials,
      );
    }
    const step = solution.slice(0, combined.variableCount);
    if (!step.every(Number.isFinite)) {
      return failed(
        current.parameters,
        "non-finite-step",
        [],
        iteration,
        evaluations,
        damping,
        domainRejectedTrials,
      );
    }
    if (
      vectorNorm(step) <=
      resolvedOptions.stepTolerance * (1 + vectorNorm(freeValues(current.system)))
    ) {
      const snappedParameters = applyExactGoals(current.parameters, orderedGoals);
      if (candidateInDomain(snappedParameters, resolvedOptions.candidateDomain)) {
        const snappedEvaluation = evaluateWithAdaptiveJacobian(
          snappedParameters,
          orderedEquations,
          resolvedOptions,
        );
        evaluations += snappedEvaluation.evaluations;
        if (snappedEvaluation.ok) {
          const snapped = acceptedSystem(
            snappedEvaluation.system,
            orderedGoals,
            stayNearGoals,
            stayNearScale,
          );
          if (primarySatisfied(snapped, orderedGoals))
            return completed(
              snapped,
              orderedGoals,
              "solved",
              "satisfied",
              iteration,
              evaluations,
              damping,
              domainRejectedTrials,
            );
        }
      }
      return completed(
        current,
        orderedGoals,
        primarySatisfied(current, orderedGoals) ? "solved" : "indeterminate",
        primarySatisfied(current, orderedGoals) ? "satisfied" : "stationary-point",
        iteration,
        evaluations,
        damping,
        domainRejectedTrials,
      );
    }

    let accepted: AcceptedSystem | null = null;
    let scale = 1;
    let validTrialSeen = false;
    let everyTrialDomainRejected = true;
    for (
      let lineSearchStep = 0;
      lineSearchStep < resolvedOptions.maxLineSearchSteps;
      lineSearchStep += 1
    ) {
      const candidateParameters = applyFreeStep(current.system, step, scale);
      if (!candidateInDomain(candidateParameters, resolvedOptions.candidateDomain)) {
        domainRejectedTrials += 1;
        scale *= 0.5;
        continue;
      }
      const candidateEvaluation = evaluateWithAdaptiveJacobian(
        candidateParameters,
        orderedEquations,
        resolvedOptions,
      );
      evaluations += candidateEvaluation.evaluations;
      if (!candidateEvaluation.ok) {
        if (candidateIssuesAreRecoverable(candidateEvaluation.issues)) {
          domainRejectedTrials += 1;
          scale *= 0.5;
          continue;
        }
        return failed(
          current.parameters,
          "system-evaluation-failed",
          candidateEvaluation.issues,
          iteration,
          evaluations,
          damping,
          domainRejectedTrials,
        );
      }
      everyTrialDomainRejected = false;
      validTrialSeen = true;
      const candidate = acceptedSystem(
        candidateEvaluation.system,
        orderedGoals,
        stayNearGoals,
        stayNearScale,
      );
      if (meritImproves(candidate, current, orderedGoals)) {
        accepted = candidate;
        break;
      }
      scale *= 0.5;
    }

    if (accepted) {
      current = accepted;
      damping = Math.max(damping * 0.3, 1e-15);
      consecutiveDomainRejectedIterations = 0;
      if (primarySatisfied(current, orderedGoals) && current.merit.soft <= Number.EPSILON) {
        return completed(
          current,
          orderedGoals,
          "solved",
          "satisfied",
          iteration,
          evaluations,
          damping,
          domainRejectedTrials,
        );
      }
    } else {
      if (primarySatisfied(current, orderedGoals) && validTrialSeen) {
        return completed(
          current,
          orderedGoals,
          "solved",
          "satisfied",
          iteration,
          evaluations,
          damping,
          domainRejectedTrials,
        );
      }
      damping = Math.min(damping * 10, 1e15);
      consecutiveDomainRejectedIterations = everyTrialDomainRejected
        ? consecutiveDomainRejectedIterations + 1
        : 0;
      if (
        !validTrialSeen &&
        consecutiveDomainRejectedIterations >= resolvedOptions.maxDomainRejectedIterations
      ) {
        return failed(
          current.parameters,
          "candidate-domain-exhausted",
          [],
          iteration,
          evaluations,
          damping,
          domainRejectedTrials,
        );
      }
    }
  }

  return completed(
    current,
    orderedGoals,
    "indeterminate",
    "max-iterations",
    resolvedOptions.maxIterations,
    evaluations,
    damping,
    domainRejectedTrials,
  );
}

function applyExactGoals(
  parameters: readonly SolverParameter[],
  goals: readonly SolverEditGoal[],
): SolverParameter[] {
  const targets = new Map(goals.map((goal) => [goal.parameterId, goal.target]));
  return parameters.map((parameter) => {
    const target = targets.get(parameter.id);
    return target === undefined ? parameter : { ...parameter, value: target };
  });
}

function candidateInDomain(
  parameters: readonly SolverParameter[],
  candidateDomain: NumericalSolverOptions["candidateDomain"],
): boolean {
  if (!solverParametersInCanonicalDomain(parameters)) return false;
  if (!candidateDomain) return true;
  try {
    return candidateDomain(parameters);
  } catch {
    return false;
  }
}

function resolveOptions(options: NumericalSolverOptions): ResolvedOptions | null {
  const resolved: ResolvedOptions = { ...defaultOptions, ...options };
  return positiveFinite(resolved.finiteDifferenceStep) &&
    positiveFinite(resolved.initialDamping) &&
    positiveInteger(resolved.maxDomainRejectedIterations) &&
    positiveInteger(resolved.maxIterations) &&
    positiveInteger(resolved.maxJacobianAttempts) &&
    positiveInteger(resolved.maxLineSearchSteps) &&
    positiveFinite(resolved.stayNearWeight) &&
    positiveFinite(resolved.stepTolerance)
    ? resolved
    : null;
}

function validGoals(
  parameters: readonly SolverParameter[],
  goals: readonly SolverEditGoal[],
): boolean {
  const byId = new Map(parameters.map((parameter) => [parameter.id, parameter]));
  return (
    new Set(goals.map((goal) => goal.id)).size === goals.length &&
    new Set(goals.map((goal) => goal.parameterId)).size === goals.length &&
    goals.every((goal) => {
      const parameter = byId.get(goal.parameterId);
      if (!parameter || isSolverParameterFixed(parameter) || goal.id.length === 0) return false;
      if (
        !positiveFinite(goal.acceptanceTolerance) ||
        !positiveFinite(goal.objectiveScale) ||
        !Number.isFinite(goal.target)
      )
        return false;
      return solverParametersInCanonicalDomain([{ ...parameter, value: goal.target }]);
    })
  );
}

function evaluateWithAdaptiveJacobian(
  parameters: readonly SolverParameter[],
  equations: readonly SolverEquation[],
  options: ResolvedOptions,
): SystemEvaluation {
  let evaluations = 0;
  let finiteDifferenceStep = safeFiniteDifferenceStep(parameters, options.finiteDifferenceStep);
  let issues: readonly SolverSystemValidationIssue[] = [];
  for (let attempt = 0; attempt < options.maxJacobianAttempts; attempt += 1) {
    const result = evaluateSolverSystem(parameters, equations, {
      finiteDifferenceStep,
    });
    evaluations += 1;
    if (result.ok) return { evaluations, ok: true, system: result.system };
    issues = result.issues;
    if (!candidateIssuesAreRecoverable(issues)) break;
    finiteDifferenceStep *= 0.5;
  }
  return { evaluations, issues, ok: false };
}

function safeFiniteDifferenceStep(
  parameters: readonly SolverParameter[],
  requestedStep: number,
): number {
  return parameters.reduce((step, parameter) => {
    if (isSolverParameterFixed(parameter)) return step;
    const distanceFromBoundary =
      parameter.kind === "entityScalar"
        ? parameter.value - modelGeometryDegeneracyTolerance
        : modelCoordinateEnvelope - Math.abs(parameter.value);
    const safeStep = distanceFromBoundary / (2 * Math.max(1, Math.abs(parameter.value)));
    return Math.min(step, Math.max(safeStep, Number.EPSILON));
  }, requestedStep);
}

function candidateIssuesAreRecoverable(issues: readonly SolverSystemValidationIssue[]): boolean {
  return (
    issues.length > 0 &&
    issues.every(
      (issue) => issue.code === "non-finite-residual" || issue.code === "undefined-equation-domain",
    )
  );
}

function acceptedSystem(
  system: EvaluatedSolverSystem,
  editGoals: readonly SolverEditGoal[],
  stayNearGoals: readonly StayNearGoal[],
  stayNearScale: number,
): AcceptedSystem {
  const values = new Map(system.parameters.map((parameter) => [parameter.id, parameter.value]));
  const editResiduals = editGoals.map(
    (goal) => ((values.get(goal.parameterId) ?? goal.target) - goal.target) / goal.objectiveScale,
  );
  const stayNearResiduals = stayNearGoals.map(
    (goal) =>
      (((values.get(goal.parameterId) ?? goal.target) - goal.target) / goal.objectiveScale) *
      stayNearScale,
  );
  const equationObjective = squaredNorm(system.objectiveResiduals) / 2;
  const editObjective = squaredNorm(editResiduals) / 2;
  const soft = squaredNorm(stayNearResiduals) / 2;
  return {
    editResiduals,
    merit: {
      editObjective,
      equationObjective,
      primary: equationObjective + editObjective,
      soft,
    },
    parameters: system.parameters,
    stayNearResiduals,
    system,
  };
}

function combinedSystem(
  current: AcceptedSystem,
  editGoals: readonly SolverEditGoal[],
  stayNearGoals: readonly StayNearGoal[],
  stayNearScale: number,
  damping: number,
) {
  const freeParameterIndex = new Map(
    current.system.freeParameters.map((parameter, index) => [parameter.id, index]),
  );
  const width = current.system.freeParameters.length;
  const editRows = editGoals.map((goal) =>
    oneHotRow(width, freeParameterIndex.get(goal.parameterId), 1 / goal.objectiveScale),
  );
  const editTerms = editGoals.map((goal, index) => ({
    coefficient: 1 / goal.objectiveScale,
    index: freeParameterIndex.get(goal.parameterId),
    residual: current.editResiduals[index] ?? 0,
  }));
  const stayNearTerms = stayNearGoals.map((goal, index) => ({
    coefficient: stayNearScale / goal.objectiveScale,
    index: freeParameterIndex.get(goal.parameterId),
    residual: current.stayNearResiduals[index] ?? 0,
  }));
  if (!current.system.satisfied) {
    if (editGoals.length > 0) {
      return constrainedNormalEquations(
        editTerms,
        current.system.jacobian,
        current.system.objectiveResiduals,
        damping,
        width,
      );
    }
    return {
      ...normalEquations(
        current.system.jacobian,
        current.system.objectiveResiduals,
        damping,
        width,
      ),
      variableCount: width,
    };
  }
  return constrainedNormalEquations(
    stayNearTerms,
    [...current.system.jacobian, ...editRows],
    [...current.system.objectiveResiduals, ...current.editResiduals],
    damping,
    width,
  );
}

function oneHotRow(width: number, index: number | undefined, coefficient: number): number[] {
  return Array.from({ length: width }, (_, column) => (column === index ? coefficient : 0));
}

function normalEquations(
  jacobian: readonly (readonly number[])[],
  residuals: readonly number[],
  damping: number,
  variableCount: number,
) {
  const matrix = Array.from({ length: variableCount }, (_, row) =>
    Array.from({ length: variableCount }, (_, column) => {
      const product = jacobian.reduce(
        (sum, jacobianRow) => sum + (jacobianRow[row] ?? 0) * (jacobianRow[column] ?? 0),
        0,
      );
      return product + (row === column ? damping : 0);
    }),
  );
  const vector = Array.from(
    { length: variableCount },
    (_, column) =>
      -jacobian.reduce(
        (sum, jacobianRow, row) => sum + (jacobianRow[column] ?? 0) * (residuals[row] ?? 0),
        0,
      ),
  );
  return { matrix, vector };
}

function constrainedNormalEquations(
  objectiveTerms: readonly {
    readonly coefficient: number;
    readonly index: number | undefined;
    readonly residual: number;
  }[],
  constraintJacobian: readonly (readonly number[])[],
  constraintResiduals: readonly number[],
  damping: number,
  variableCount: number,
) {
  const constraintCount = constraintJacobian.length;
  const size = variableCount + constraintCount;
  const matrix = Array.from({ length: size }, () => Array.from({ length: size }, () => 0));
  const vector = Array.from({ length: size }, () => 0);
  for (let index = 0; index < variableCount; index += 1) {
    const row = matrix[index];
    if (row) row[index] = damping;
  }
  for (const term of objectiveTerms) {
    if (term.index === undefined) continue;
    const row = matrix[term.index];
    if (!row) continue;
    row[term.index] = (row[term.index] ?? 0) + term.coefficient * term.coefficient;
    vector[term.index] = (vector[term.index] ?? 0) - term.coefficient * term.residual;
  }
  for (let constraint = 0; constraint < constraintCount; constraint += 1) {
    const constraintIndex = variableCount + constraint;
    const row = matrix[constraintIndex];
    if (!row) continue;
    row[constraintIndex] = -Math.max(damping * 1e-6, 1e-15);
    vector[constraintIndex] = -(constraintResiduals[constraint] ?? 0);
    const jacobianRow = constraintJacobian[constraint] ?? [];
    for (let variable = 0; variable < variableCount; variable += 1) {
      const coefficient = jacobianRow[variable] ?? 0;
      if (coefficient === 0) continue;
      row[variable] = coefficient;
      const variableRow = matrix[variable];
      if (variableRow) variableRow[constraintIndex] = coefficient;
    }
  }
  return {
    matrix,
    variableCount,
    vector,
  };
}

function applyFreeStep(
  system: EvaluatedSolverSystem,
  step: readonly number[],
  scale: number,
): SolverParameter[] {
  const freeValues = new Map(
    system.freeParameters.map((parameter, index) => [
      parameter.id,
      parameter.value + scale * (step[index] ?? 0),
    ]),
  );
  return system.parameters.map((parameter) => {
    const value = freeValues.get(parameter.id);
    return value === undefined ? parameter : { ...parameter, value };
  });
}

function primarySatisfied(current: AcceptedSystem, editGoals: readonly SolverEditGoal[]): boolean {
  if (!current.system.satisfied) return false;
  return editGoalsSatisfied(current, editGoals);
}

function editGoalsSatisfied(
  current: AcceptedSystem,
  editGoals: readonly SolverEditGoal[],
): boolean {
  const values = new Map(current.parameters.map((parameter) => [parameter.id, parameter.value]));
  return editGoals.every(
    (goal) =>
      Math.abs((values.get(goal.parameterId) ?? goal.target) - goal.target) <=
      goal.acceptanceTolerance,
  );
}

function meritImproves(
  candidate: AcceptedSystem,
  current: AcceptedSystem,
  editGoals: readonly SolverEditGoal[],
): boolean {
  if (!current.system.satisfied) {
    if (candidate.system.satisfied) return true;
    if (editGoals.length > 0)
      return objectiveImproves(
        candidate.merit.primary,
        current.merit.primary,
        primaryObjectiveFloor(current, editGoals),
      );
    return objectiveImproves(
      candidate.merit.equationObjective,
      current.merit.equationObjective,
      primaryObjectiveFloor(current, []),
    );
  }
  if (!editGoalsSatisfied(current, editGoals)) {
    if (candidate.system.satisfied && editGoalsSatisfied(candidate, editGoals)) return true;
    return objectiveImproves(
      candidate.merit.primary,
      current.merit.primary,
      primaryObjectiveFloor(current, editGoals),
    );
  }
  if (!candidate.system.satisfied) return false;
  if (!editGoalsSatisfied(candidate, editGoals)) return false;
  // Once all required residuals are accepted, retain a finite stop for stay-near refinement.
  return objectiveImproves(candidate.merit.soft, current.merit.soft);
}

/** The squared-residual objective uses the same normalized bands as residual acceptance. */
function primaryObjectiveFloor(
  current: AcceptedSystem,
  editGoals: readonly SolverEditGoal[],
): number {
  const tolerances = [
    ...current.system.equations.map(
      ({ metric }) => metric.acceptanceTolerance / metric.objectiveScale,
    ),
    ...editGoals.map((goal) => goal.acceptanceTolerance / goal.objectiveScale),
  ];
  return tolerances.reduce((sum, tolerance) => sum + tolerance * tolerance, 0) / 2;
}

function objectiveImproves(
  candidate: number,
  current: number,
  floor = Number.EPSILON * 16,
): boolean {
  const tolerance = Math.max(floor, Number.EPSILON * current * 16);
  return candidate < current - tolerance;
}

function completed(
  current: AcceptedSystem,
  editGoals: readonly SolverEditGoal[],
  status: "indeterminate" | "proven-inconsistent" | "solved",
  reason: "max-iterations" | "no-free-parameters" | "satisfied" | "stationary-point",
  iterations: number,
  evaluations: number,
  damping: number,
  domainRejectedTrials: number,
): NumericalSolverResult {
  const violatedEquationIds = current.system.equations.flatMap((equation, index) =>
    Math.abs(current.system.rawResiduals[index] ?? Number.POSITIVE_INFINITY) >
    equation.metric.acceptanceTolerance
      ? [equation.id]
      : [],
  );
  const values = new Map(current.parameters.map((parameter) => [parameter.id, parameter.value]));
  const violatedGoalIds = editGoals.flatMap((goal) =>
    Math.abs((values.get(goal.parameterId) ?? goal.target) - goal.target) > goal.acceptanceTolerance
      ? [goal.id]
      : [],
  );
  const evidence: NumericalSolverEvidence = {
    damping,
    domainRejectedTrials,
    editObjective: current.merit.editObjective,
    equationObjective: current.merit.equationObjective,
    evaluations,
    iterations,
    parameters: current.parameters,
    softObjective: current.merit.soft,
    violatedEquationIds,
    violatedGoalIds,
  };
  if (status === "solved") return { ...evidence, reason: "satisfied", status };
  if (status === "proven-inconsistent") {
    return { ...evidence, reason: "no-free-parameters", status };
  }
  return {
    ...evidence,
    reason: reason === "max-iterations" ? reason : "stationary-point",
    status,
  };
}

function failed(
  parameters: readonly SolverParameter[],
  reason: Extract<NumericalSolverResult, { readonly status: "failed" }>["reason"],
  issues: readonly SolverSystemValidationIssue[],
  iterations: number,
  evaluations: number,
  damping: number,
  domainRejectedTrials: number,
): NumericalSolverResult {
  return {
    damping,
    domainRejectedTrials,
    evaluations,
    issues,
    iterations,
    parameters,
    reason,
    status: "failed",
  };
}

function solveLinearSystem(
  matrix: readonly (readonly number[])[],
  vector: readonly number[],
): number[] | null {
  const size = vector.length;
  if (
    matrix.length !== size ||
    !vector.every(Number.isFinite) ||
    !matrix.every((row) => row.length === size && row.every(Number.isFinite))
  )
    return null;

  const components = matrixComponents(matrix);
  const solution = Array.from({ length: size }, () => 0);
  for (const component of components) {
    if (component.every((index) => (vector[index] ?? 0) === 0)) continue;
    const blockMatrix = component.map((row) =>
      component.map((column) => matrix[row]?.[column] ?? 0),
    );
    const blockVector = component.map((index) => vector[index] ?? 0);
    const blockSolution = solveDenseLinearSystem(blockMatrix, blockVector);
    if (!blockSolution) return null;
    for (let index = 0; index < component.length; index += 1) {
      const globalIndex = component[index];
      if (globalIndex !== undefined) solution[globalIndex] = blockSolution[index] ?? 0;
    }
  }
  return solution;
}

function matrixComponents(matrix: readonly (readonly number[])[]): readonly (readonly number[])[] {
  const unvisited = new Set(matrix.map((_, index) => index));
  const components: number[][] = [];
  while (unvisited.size > 0) {
    const seed = unvisited.values().next().value;
    if (seed === undefined) break;
    unvisited.delete(seed);
    const component = [seed];
    for (let cursor = 0; cursor < component.length; cursor += 1) {
      const current = component[cursor];
      if (current === undefined) continue;
      for (const candidate of unvisited) {
        if ((matrix[current]?.[candidate] ?? 0) === 0 && (matrix[candidate]?.[current] ?? 0) === 0)
          continue;
        unvisited.delete(candidate);
        component.push(candidate);
      }
    }
    components.push(component.sort((first, second) => first - second));
  }
  return components;
}

function solveDenseLinearSystem(
  matrix: readonly (readonly number[])[],
  vector: readonly number[],
): number[] | null {
  const size = vector.length;
  const augmented = matrix.map((row, index) => [...row, vector[index] ?? 0]);
  for (let column = 0; column < size; column += 1) {
    let pivotRow = column;
    let pivotMagnitude = Math.abs(augmented[column]?.[column] ?? 0);
    for (let row = column + 1; row < size; row += 1) {
      const magnitude = Math.abs(augmented[row]?.[column] ?? 0);
      if (magnitude > pivotMagnitude) {
        pivotMagnitude = magnitude;
        pivotRow = row;
      }
    }
    if (!Number.isFinite(pivotMagnitude) || pivotMagnitude <= 1e-20) return null;
    if (pivotRow !== column) {
      const current = augmented[column];
      const pivot = augmented[pivotRow];
      if (!current || !pivot) return null;
      augmented[column] = pivot;
      augmented[pivotRow] = current;
    }
    const pivot = augmented[column]?.[column] ?? 0;
    const pivotValues = augmented[column];
    if (!pivotValues) return null;
    for (let entry = column; entry <= size; entry += 1)
      pivotValues[entry] = (pivotValues[entry] ?? 0) / pivot;
    for (let row = 0; row < size; row += 1) {
      if (row === column) continue;
      const rowValues = augmented[row];
      if (!rowValues) return null;
      const factor = rowValues[column] ?? 0;
      for (let entry = column; entry <= size; entry += 1)
        rowValues[entry] = (rowValues[entry] ?? 0) - factor * (pivotValues[entry] ?? 0);
    }
  }
  return augmented.map((row) => row[size] ?? 0);
}

function freeValues(system: EvaluatedSolverSystem): number[] {
  return system.freeParameters.map((parameter) => parameter.value);
}

function squaredNorm(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value * value, 0);
}

function vectorNorm(values: readonly number[]): number {
  return Math.sqrt(squaredNorm(values));
}

function positiveFinite(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function positiveInteger(value: number): boolean {
  return Number.isInteger(value) && value > 0;
}

function compareById(first: { readonly id: string }, second: { readonly id: string }): number {
  return first.id.localeCompare(second.id);
}
