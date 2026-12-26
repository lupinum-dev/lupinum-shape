import type { ConstraintDiagnostic } from "../diagnostics";
import {
  mapSketchSolverParameters,
  materializeSolverParameters,
  isSolverParameterFixed,
  solverFixedOwnerKey,
  type SolverParameter,
  type SolverFixedOwner,
} from "../solverMapping";
import type { SketchState } from "../../model/sketch";
import { validateSketchStructure } from "../validate";
import { compileSolverEquations } from "./compileEquations";
import { evaluateSolverSystem, type EvaluatedSystemOptions } from "./evaluatedSystem";
import {
  solveNumericalLeastSquares,
  type SolverEditGoal,
  type NumericalSolverOptions,
  type NumericalSolverResult,
} from "./numericalKernel";
import { findProvenConstraintConflicts, type ProvenConflictPreflight } from "./provenConflicts";
import { sketchCandidateDomain, sketchDomainParameterGroups } from "./sketchDomain";
import {
  analyzeSolvedEquationComponents,
  extractBoundedMinimalConflict,
  partitionEquationComponents,
  type EquationPartitionComponent,
  type SolverEquationComponent,
} from "./systemAnalysis";
import type { EquationCompilation } from "./types";
import type { ConstraintId, EntityId, PointId } from "../../model/ids";

export type CertifiedConflictSource =
  | { readonly constraintId: ConstraintId; readonly kind: "constraint" }
  | { readonly entityId: EntityId; readonly kind: "entityLock" }
  | { readonly pointId: PointId; readonly kind: "pointLock" };

export type ComponentConflictAnalysis =
  | {
      readonly checks: number;
      readonly evaluations: number;
      readonly reason:
        | "check-budget"
        | "evaluation-budget"
        | "oracle-indeterminate"
        | "source-limit";
      readonly status: "indeterminate";
    }
  | {
      readonly checks: number;
      readonly evaluations: number;
      readonly minimal: true;
      readonly sources: readonly CertifiedConflictSource[];
      readonly status: "certified";
    };

export type SolvedSketchComponentEvidence = {
  readonly componentId: string;
  readonly result: Extract<NumericalSolverResult, { readonly status: "solved" }>;
};

export type SolveSketchConstraintsOptions = Omit<NumericalSolverOptions, "candidateDomain"> & {
  readonly editGoals?: readonly SolverEditGoal[];
};

export type SolveSketchConstraintsResult =
  | {
      readonly compilation: EquationCompilation;
      readonly preflight: ProvenConflictPreflight;
      readonly state: SketchState;
      readonly status: "blocked";
    }
  | {
      readonly componentId?: string;
      readonly conflictAnalysis?: ComponentConflictAnalysis;
      readonly preflight: ProvenConflictPreflight;
      readonly result?: Extract<NumericalSolverResult, { readonly status: "proven-inconsistent" }>;
      readonly state: SketchState;
      readonly status: "proven-inconsistent";
    }
  | {
      readonly componentId?: string;
      readonly components?: readonly SolverEquationComponent[];
      readonly diagnostics?: readonly ConstraintDiagnostic[];
      readonly preflight: ProvenConflictPreflight;
      readonly result?: Exclude<NumericalSolverResult, { readonly status: "solved" }>;
      readonly state: SketchState;
      readonly status: "failed" | "indeterminate";
    }
  | {
      readonly components: readonly SolverEquationComponent[];
      readonly preflight: ProvenConflictPreflight;
      readonly solveEvidence: readonly SolvedSketchComponentEvidence[];
      readonly state: SketchState;
      readonly status: "solved";
    };

/**
 * Solves one canonical sketch atomically. A component result is never
 * materialized into durable geometry unless every disconnected component has
 * solved and the complete candidate passes package validation.
 */
export function solveSketchConstraints(
  state: SketchState,
  options: SolveSketchConstraintsOptions = {},
): SolveSketchConstraintsResult {
  return solveSketchConstraintsWithMode(state, options, "full");
}

/** Package-internal move-preview path; commit recomputes complete diagnostics. */
export function solveTransientMoveConstraints(
  state: SketchState,
  options: SolveSketchConstraintsOptions = {},
): SolveSketchConstraintsResult {
  return solveSketchConstraintsWithMode(state, options, "transient-move-preview");
}

function solveSketchConstraintsWithMode(
  state: SketchState,
  options: SolveSketchConstraintsOptions,
  mode: "full" | "transient-move-preview",
): SolveSketchConstraintsResult {
  const { editGoals = [], ...numericalOptions } = options;
  const preflight: ProvenConflictPreflight =
    mode === "full" ? findProvenConstraintConflicts(state) : { conflicts: [], redundancies: [] };
  const initialParameters = mapSketchSolverParameters(state);
  const compilation = compileSolverEquations(state, initialParameters);
  if (compilation.blocked) return { compilation, preflight, state, status: "blocked" };
  if (mode === "full" && !sketchCandidateDomain(state, initialParameters))
    return {
      diagnostics: [
        {
          code: "invalid-geometry",
          message: "Sketch geometry is outside the canonical solver domain",
          severity: "error",
        },
      ],
      preflight,
      state,
      status: "failed",
    };
  if (preflight.conflicts.length > 0)
    return {
      conflictAnalysis: certifiedPreflightConflict(preflight),
      preflight,
      state,
      status: "proven-inconsistent",
    };

  const parameterIds = new Set(initialParameters.map((parameter) => parameter.id));
  const unknownGoal = editGoals.find((goal) => !parameterIds.has(goal.parameterId));
  const fixedGoal = editGoals.find((goal) => {
    const parameter = initialParameters.find((candidate) => candidate.id === goal.parameterId);
    return parameter ? isSolverParameterFixed(parameter) : false;
  });
  const duplicateGoalIdentity =
    new Set(editGoals.map((goal) => goal.id)).size !== editGoals.length ||
    new Set(editGoals.map((goal) => goal.parameterId)).size !== editGoals.length;
  if (unknownGoal || fixedGoal || duplicateGoalIdentity)
    return {
      preflight,
      result: failedSystemResult(
        initialParameters,
        unknownGoal
          ? [{ code: "missing-parameter", parameterId: unknownGoal.parameterId }]
          : fixedGoal
            ? [{ code: "fixed-parameter-edit", parameterId: fixedGoal.parameterId }]
            : [{ code: "invalid-option" }],
        "invalid-input",
      ),
      state,
      status: "failed",
    };

  const editLocalSolve = editGoals.length > 0;
  const editedParameterIds = new Set(editGoals.map((goal) => goal.parameterId));
  const domainDependencyGroups = sketchDomainParameterGroups(state);
  const partition = partitionEquationComponents(
    initialParameters,
    compilation.equations,
    editLocalSolve
      ? domainDependencyGroups.filter((group) =>
          group.some((parameterId) => editedParameterIds.has(parameterId)),
        )
      : domainDependencyGroups,
  );
  if (!partition.ok)
    return {
      preflight,
      result: failedSystemResult(initialParameters, partition.issues, "invalid-input"),
      state,
      status: "failed",
    };

  let completeParameters = initialParameters;
  const solveEvidence: SolvedSketchComponentEvidence[] = [];
  for (const component of partition.components) {
    const componentParameterIds = new Set(component.parameters.map((parameter) => parameter.id));
    const componentEditGoals = editGoals.filter((goal) =>
      componentParameterIds.has(goal.parameterId),
    );
    if (editGoals.length > 0 && componentEditGoals.length === 0) continue;
    const candidateDomainOptions = editLocalSolve
      ? {}
      : {
          candidateDomain: (candidate: readonly SolverParameter[]) =>
            sketchCandidateDomain(state, mergeParameterValues(completeParameters, candidate)),
        };
    const result = solveNumericalLeastSquares(
      component.parameters,
      component.equations.map(tightenEquationAcceptance),
      componentEditGoals,
      {
        ...numericalOptions,
        ...candidateDomainOptions,
      },
    );
    if (result.status !== "solved") {
      if (result.status === "proven-inconsistent") {
        const conflictAnalysis = certifyComponentConflict({
          component,
          completeParameters,
          numericalOptions,
          state,
        });
        return {
          componentId: component.id,
          conflictAnalysis,
          preflight,
          result,
          state,
          status: "proven-inconsistent",
        };
      }
      return {
        componentId: component.id,
        preflight,
        result,
        state,
        status: result.status === "indeterminate" ? "indeterminate" : "failed",
      };
    }
    completeParameters = mergeParameterValues(
      completeParameters,
      exactGoalsWhenStillSolved(
        state,
        completeParameters,
        component.equations,
        result.parameters,
        componentEditGoals,
        numericalOptions.finiteDifferenceStep,
      ),
    );
    solveEvidence.push({ componentId: component.id, result });
  }

  if (!sketchCandidateDomain(state, completeParameters))
    return {
      diagnostics: [
        {
          code: "invalid-geometry",
          message: "Solved geometry is outside the canonical solver domain",
          severity: "error",
        },
      ],
      preflight,
      state,
      status: "failed",
    };
  completeParameters = exactCompleteGoalsWhenStillSolved(
    state,
    completeParameters,
    editGoals,
    numericalOptions.finiteDifferenceStep,
  );
  const materialized = materializeSolverParameters(state, completeParameters);
  if (!materialized.ok)
    return {
      diagnostics: [{ code: "invalid-geometry", message: materialized.reason, severity: "error" }],
      preflight,
      state,
      status: "failed",
    };
  // Move preview can only change solver-owned coordinates/scalars. The final
  // domain check above covers those values; commit retains the complete
  // document structure gate before durable evidence is accepted.
  const diagnostics =
    mode === "full"
      ? validateSketchStructure(materialized.state).filter(
          (diagnostic) => diagnostic.severity === "error",
        )
      : [];
  if (diagnostics.length > 0) return { diagnostics, preflight, state, status: "failed" };

  if (mode === "transient-move-preview")
    return {
      components: [],
      preflight,
      solveEvidence,
      state: materialized.state,
      status: "solved",
    };

  const solvedParameters = mapSketchSolverParameters(materialized.state);
  const solvedCompilation = compileSolverEquations(materialized.state, solvedParameters);
  if (solvedCompilation.blocked)
    return { compilation: solvedCompilation, preflight, state, status: "blocked" };
  // The committed candidate has already passed the complete geometry domain
  // and structure gates. Rank analysis only samples equation-local
  // derivatives; rerunning the document-wide candidate guard for every
  // Jacobian cell would reintroduce unbounded all-document hot-path work.
  const solvedEvaluationOptions: EvaluatedSystemOptions =
    numericalOptions.finiteDifferenceStep === undefined
      ? {}
      : { finiteDifferenceStep: numericalOptions.finiteDifferenceStep };
  const analysis = analyzeSolvedEquationComponents(
    solvedParameters,
    solvedCompilation.equations,
    solvedEvaluationOptions,
    sketchDomainParameterGroups(materialized.state),
  );
  if (!analysis.ok)
    return {
      preflight,
      result: failedSystemResult(solvedParameters, analysis.issues, "system-evaluation-failed"),
      state,
      status: "failed",
    };
  if (analysis.components.some((component) => component.status !== "solvable"))
    return { components: analysis.components, preflight, state, status: "indeterminate" };

  return {
    components: analysis.components,
    preflight,
    solveEvidence,
    state: materialized.state,
    status: "solved",
  };
}

const maximumConflictSources = 24;
const maximumConflictChecks = 64;
const maximumConflictEvaluations = 10_000;

function certifiedPreflightConflict(preflight: ProvenConflictPreflight): ComponentConflictAnalysis {
  const conflict = preflight.conflicts[0];
  if (!conflict)
    return {
      checks: 0,
      evaluations: 0,
      reason: "oracle-indeterminate",
      status: "indeterminate",
    };
  return {
    checks: 0,
    evaluations: 0,
    minimal: true,
    sources: conflict.constraintIds.map((constraintId) => ({
      constraintId,
      kind: "constraint",
    })),
    status: "certified",
  };
}

function certifyComponentConflict(input: {
  readonly component: EquationPartitionComponent;
  readonly completeParameters: readonly SolverParameter[];
  readonly numericalOptions: Omit<NumericalSolverOptions, "candidateDomain">;
  readonly state: SketchState;
}): ComponentConflictAnalysis {
  const sourceByKey = conflictSources(input.component);
  const sourceKeys = [...sourceByKey.keys()].sort((first, second) => first.localeCompare(second));
  if (sourceKeys.length > maximumConflictSources)
    return { checks: 0, evaluations: 0, reason: "source-limit", status: "indeterminate" };

  let evaluations = 0;
  let budgetExceeded = false;
  const extraction = extractBoundedMinimalConflict(
    sourceKeys,
    (activeSourceKeys) => {
      const boundedOptions = boundedConflictNumericalOptions(
        input.numericalOptions,
        maximumConflictEvaluations - evaluations,
      );
      if (!boundedOptions) {
        budgetExceeded = true;
        return "indeterminate";
      }
      const active = new Set(activeSourceKeys);
      const parameters = input.component.parameters.map((parameter) => ({
        ...parameter,
        fixedBy: parameter.fixedBy.filter((owner) => active.has(conflictOwnerKey(owner))),
      }));
      const equations = input.component.equations
        .filter(
          (equation) =>
            equation.source.kind === "entityInvariant" ||
            active.has(`constraint:${equation.source.constraintId}`),
        )
        .map(tightenEquationAcceptance);
      const result = solveNumericalLeastSquares(parameters, equations, [], {
        ...boundedOptions,
        candidateDomain: (candidate) =>
          sketchCandidateDomain(
            input.state,
            mergeParameterValues(input.completeParameters, candidate),
          ),
      });
      evaluations += result.evaluations;
      if (evaluations > maximumConflictEvaluations) {
        budgetExceeded = true;
        return "indeterminate";
      }
      if (result.status === "solved") return "consistent";
      if (result.status === "proven-inconsistent") return "inconsistent";
      return "indeterminate";
    },
    maximumConflictChecks,
  );
  if (extraction.status !== "conflicting")
    return {
      checks: extraction.checks,
      evaluations,
      reason: budgetExceeded
        ? "evaluation-budget"
        : extraction.checks >= maximumConflictChecks
          ? "check-budget"
          : "oracle-indeterminate",
      status: "indeterminate",
    };
  return {
    checks: extraction.checks,
    evaluations,
    minimal: true,
    sources: extraction.groupIds.flatMap((groupId) => {
      const source = sourceByKey.get(groupId);
      return source ? [source] : [];
    }),
    status: "certified",
  };
}

function boundedConflictNumericalOptions(
  options: Omit<NumericalSolverOptions, "candidateDomain">,
  remainingEvaluations: number,
): Omit<NumericalSolverOptions, "candidateDomain"> | null {
  const maxJacobianAttempts = Math.min(options.maxJacobianAttempts ?? 8, 8);
  const maxLineSearchSteps = Math.min(options.maxLineSearchSteps ?? 16, 16);
  const configuredIterations = options.maxIterations ?? 80;
  const affordableIterations = Math.floor(
    (Math.floor(remainingEvaluations / maxJacobianAttempts) - 1) / maxLineSearchSteps,
  );
  if (affordableIterations < 1) return null;
  return {
    ...options,
    maxIterations: Math.min(configuredIterations, affordableIterations),
    maxJacobianAttempts,
    maxLineSearchSteps,
  };
}

function conflictSources(
  component: EquationPartitionComponent,
): ReadonlyMap<string, CertifiedConflictSource> {
  const sources = new Map<string, CertifiedConflictSource>();
  for (const equation of component.equations) {
    if (equation.source.kind !== "constraint") continue;
    sources.set(`constraint:${equation.source.constraintId}`, {
      constraintId: equation.source.constraintId,
      kind: "constraint",
    });
  }
  for (const parameter of component.parameters) {
    for (const owner of parameter.fixedBy) {
      const source = conflictSourceForOwner(owner);
      sources.set(conflictOwnerKey(owner), source);
    }
  }
  return new Map([...sources].sort(([first], [second]) => first.localeCompare(second)));
}

function conflictOwnerKey(owner: SolverFixedOwner): string {
  return owner.kind === "fixedConstraint"
    ? `constraint:${owner.constraintId}`
    : solverFixedOwnerKey(owner);
}

function conflictSourceForOwner(owner: SolverFixedOwner): CertifiedConflictSource {
  if (owner.kind === "pointLock") return { kind: "pointLock", pointId: owner.pointId };
  if (owner.kind === "entityLock") return { entityId: owner.entityId, kind: "entityLock" };
  return { constraintId: owner.constraintId, kind: "constraint" };
}

function tightenEquationAcceptance(
  equation: EquationCompilation["equations"][number],
): EquationCompilation["equations"][number] {
  return {
    ...equation,
    metric: {
      ...equation.metric,
      acceptanceTolerance: equation.metric.acceptanceTolerance * 0.5,
    },
  };
}

function exactCompleteGoalsWhenStillSolved(
  state: SketchState,
  parameters: readonly SolverParameter[],
  goals: readonly SolverEditGoal[],
  finiteDifferenceStep: number | undefined,
): readonly SolverParameter[] {
  if (goals.length === 0) return parameters;
  const currentValues = new Map(parameters.map((parameter) => [parameter.id, parameter.value]));
  if (goals.every((goal) => currentValues.get(goal.parameterId) === goal.target)) return parameters;
  const exact = applyExactAcceptedGoals(parameters, goals);
  if (!sketchCandidateDomain(state, exact)) return parameters;
  const materialized = materializeSolverParameters(state, exact);
  if (!materialized.ok) return parameters;
  const remapped = mapSketchSolverParameters(materialized.state);
  const compilation = compileSolverEquations(materialized.state, remapped);
  if (compilation.blocked) return parameters;
  const options = solverEvaluationOptions(materialized.state, remapped, finiteDifferenceStep);
  const evaluated = evaluateSolverSystem(remapped, compilation.equations, options);
  return evaluated.ok && evaluated.system.satisfied ? remapped : parameters;
}

function mergeParameterValues(
  complete: readonly SolverParameter[],
  replacements: readonly SolverParameter[],
): readonly SolverParameter[] {
  const values = new Map(replacements.map((parameter) => [parameter.id, parameter.value]));
  return complete.map((parameter) => {
    const value = values.get(parameter.id);
    return value === undefined ? parameter : { ...parameter, value };
  });
}

function applyExactAcceptedGoals(
  parameters: readonly SolverParameter[],
  goals: readonly SolverEditGoal[],
): readonly SolverParameter[] {
  const targets = new Map(goals.map((goal) => [goal.parameterId, goal.target]));
  return parameters.map((parameter) => {
    const target = targets.get(parameter.id);
    return target === undefined ? parameter : { ...parameter, value: target };
  });
}

function exactGoalsWhenStillSolved(
  state: SketchState,
  completeParameters: readonly SolverParameter[],
  equations: Parameters<typeof evaluateSolverSystem>[1],
  parameters: readonly SolverParameter[],
  goals: readonly SolverEditGoal[],
  finiteDifferenceStep: number | undefined,
): readonly SolverParameter[] {
  if (goals.length === 0) return parameters;
  const currentValues = new Map(parameters.map((parameter) => [parameter.id, parameter.value]));
  if (goals.every((goal) => currentValues.get(goal.parameterId) === goal.target)) return parameters;
  const exact = applyExactAcceptedGoals(parameters, goals);
  const candidateIsValid = (candidate: readonly SolverParameter[]) =>
    sketchCandidateDomain(state, mergeParameterValues(completeParameters, candidate));
  const options: EvaluatedSystemOptions =
    finiteDifferenceStep === undefined
      ? { candidateIsValid }
      : { candidateIsValid, finiteDifferenceStep };
  const evaluated = evaluateSolverSystem(exact, equations, options);
  return evaluated.ok && evaluated.system.satisfied ? exact : parameters;
}

function failedSystemResult(
  parameters: readonly SolverParameter[],
  issues: Extract<NumericalSolverResult, { readonly status: "failed" }>["issues"],
  reason: "invalid-input" | "system-evaluation-failed",
): Extract<NumericalSolverResult, { readonly status: "failed" }> {
  return {
    damping: 0,
    domainRejectedTrials: 0,
    evaluations: 0,
    issues,
    iterations: 0,
    parameters,
    reason,
    status: "failed",
  };
}

function solverEvaluationOptions(
  state: SketchState,
  completeParameters: readonly SolverParameter[],
  finiteDifferenceStep: number | undefined,
): EvaluatedSystemOptions {
  const candidateIsValid = (candidate: readonly SolverParameter[]) =>
    sketchCandidateDomain(state, mergeParameterValues(completeParameters, candidate));
  return finiteDifferenceStep === undefined
    ? { candidateIsValid }
    : { candidateIsValid, finiteDifferenceStep };
}
