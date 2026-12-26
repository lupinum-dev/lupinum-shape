import type { ConstraintId } from "../../model/ids";
import { isSolverParameterFixed, type SolverParameter } from "../solverMapping";
import {
  evaluateSolverSystem,
  type EvaluatedSystemOptions,
  type SolverSystemValidationIssue,
  validateSolverSystemIr,
} from "./evaluatedSystem";
import {
  solverEquationSourceKey,
  type SolverEquation,
  type SolverEquationSourceKey,
  type SolverParameterId,
} from "./types";

export type SolverEquationComponent = {
  readonly degreesOfFreedom: number | null;
  readonly equationResiduals: readonly SolverEquationResidualEvidence[];
  readonly equations: readonly SolverEquation[];
  readonly id: string;
  readonly locallyRedundantConstraintIds: readonly ConstraintId[];
  readonly maximumResidual: number;
  readonly parameters: readonly SolverParameter[];
  readonly rank: number;
  readonly status: "conflicting" | "solvable";
};

export type SolverEquationResidualEvidence = {
  readonly acceptanceTolerance: number;
  readonly equationId: SolverEquation["id"];
  readonly objectiveResidual: number;
  readonly rawResidual: number;
  readonly satisfied: boolean;
};

export type SolverSystemAnalysisResult =
  | { readonly issues: readonly SolverSystemValidationIssue[]; readonly ok: false }
  | { readonly components: readonly SolverEquationComponent[]; readonly ok: true };

export type EquationPartitionComponent = {
  readonly equations: readonly SolverEquation[];
  readonly id: string;
  readonly parameters: readonly SolverParameter[];
};

export type EquationPartitionResult =
  | { readonly issues: readonly SolverSystemValidationIssue[]; readonly ok: false }
  | { readonly components: readonly EquationPartitionComponent[]; readonly ok: true };

export type ConsistencyResult = "consistent" | "inconsistent" | "indeterminate";

export type ConflictExtractionResult =
  | {
      readonly checks: number;
      readonly groupIds: readonly [];
      readonly status: "consistent";
    }
  | {
      readonly checks: number;
      readonly groupIds: readonly string[];
      readonly minimal: true;
      readonly status: "conflicting";
    }
  | {
      readonly checks: number;
      readonly groupIds: readonly string[];
      readonly status: "indeterminate";
    };

/**
 * Analyzes explicitly solved canonical parameters. Equation rows sharing one
 * structured source are atomic for connectivity, redundancy, and diagnostics.
 */
export function analyzeSolvedEquationComponents(
  solvedParameters: readonly SolverParameter[],
  equations: readonly SolverEquation[],
  options: EvaluatedSystemOptions = {},
  additionalDependencyGroups: readonly (readonly SolverParameterId[])[] = [],
): SolverSystemAnalysisResult {
  const partition = partitionEquationComponents(
    solvedParameters,
    equations,
    additionalDependencyGroups,
  );
  if (!partition.ok) return partition;
  const components: SolverEquationComponent[] = [];
  for (const component of partition.components) {
    const analyzed = analyzeComponent(
      component.id,
      component.parameters,
      component.equations,
      options,
    );
    if (!analyzed.ok) return analyzed;
    components.push(analyzed.component);
  }
  return { components, ok: true };
}

/**
 * Partitions canonical IR without asserting that values are solved or assigning
 * rank, DoF, redundancy, or conflict meaning to a component.
 */
export function partitionEquationComponents(
  parameters: readonly SolverParameter[],
  equations: readonly SolverEquation[],
  additionalDependencyGroups: readonly (readonly SolverParameterId[])[] = [],
): EquationPartitionResult {
  const issues = validateSolverSystemIr(parameters, equations, {});
  const knownParameterIds = new Set(parameters.map((parameter) => parameter.id));
  for (const group of additionalDependencyGroups) {
    for (const parameterId of group) {
      if (!knownParameterIds.has(parameterId))
        issues.push({ code: "missing-parameter", parameterId });
    }
  }
  if (issues.length > 0) return { issues, ok: false };
  const orderedParameters = [...parameters].sort(compareById);
  const freeParameters = orderedParameters.filter(
    (parameter) => !isSolverParameterFixed(parameter),
  );
  const fixedParameters = orderedParameters.filter(isSolverParameterFixed);
  const freeIds = new Set(freeParameters.map((parameter) => parameter.id));
  const parent = new Map(freeParameters.map((parameter) => [parameter.id, parameter.id]));
  const equationGroups = groupEquations(equations);

  for (const group of additionalDependencyGroups) {
    const dependencies = uniqueSortedParameterIds(
      group.filter((parameterId) => freeIds.has(parameterId)),
    );
    const first = dependencies[0];
    if (!first) continue;
    for (const dependency of dependencies.slice(1)) union(parent, first, dependency);
  }

  for (const group of equationGroups) {
    const dependencies = uniqueSortedParameterIds(
      group.equations.flatMap((equation) =>
        equation.parameterIds.filter((parameterId) => freeIds.has(parameterId)),
      ),
    );
    const first = dependencies[0];
    if (!first) continue;
    for (const dependency of dependencies.slice(1)) union(parent, first, dependency);
  }

  const parametersByRoot = new Map<string, SolverParameter[]>();
  for (const parameter of freeParameters) {
    const root = findRoot(parent, parameter.id);
    const members = parametersByRoot.get(root) ?? [];
    members.push(parameter);
    parametersByRoot.set(root, members);
  }
  const equationsByRoot = new Map<string, SolverEquation[]>();
  const fixedOnlyGroups: EquationGroup[] = [];
  for (const group of equationGroups) {
    const dependency = uniqueSortedParameterIds(
      group.equations.flatMap((equation) =>
        equation.parameterIds.filter((parameterId) => freeIds.has(parameterId)),
      ),
    )[0];
    if (!dependency) {
      fixedOnlyGroups.push(group);
      continue;
    }
    const root = findRoot(parent, dependency);
    const members = equationsByRoot.get(root) ?? [];
    members.push(...group.equations);
    equationsByRoot.set(root, members);
  }

  const components: EquationPartitionComponent[] = [];
  for (const [root, parameters] of parametersByRoot) {
    const componentEquations = equationsByRoot.get(root) ?? [];
    components.push({
      equations: [...componentEquations].sort(compareById),
      id: root,
      parameters: componentParameters(parameters, fixedParameters, componentEquations),
    });
  }
  for (const group of fixedOnlyGroups) {
    components.push({
      equations: [...group.equations].sort(compareById),
      id: group.key,
      parameters: componentParameters([], fixedParameters, group.equations),
    });
  }
  return { components: components.sort((a, b) => a.id.localeCompare(b.id)), ok: true };
}

function componentParameters(
  freeParameters: readonly SolverParameter[],
  fixedParameters: readonly SolverParameter[],
  equations: readonly SolverEquation[],
): readonly SolverParameter[] {
  const referencedIds = new Set(equations.flatMap((equation) => equation.parameterIds));
  return [
    ...freeParameters,
    ...fixedParameters.filter((parameter) => referencedIds.has(parameter.id)),
  ].sort(compareById);
}

/** Extracts a deterministic deletion-minimal conflict when every oracle answer is decisive. */
export function extractBoundedMinimalConflict(
  groupIds: readonly string[],
  consistency: (activeGroupIds: readonly string[]) => ConsistencyResult,
  maximumChecks = 256,
): ConflictExtractionResult {
  const ordered = uniqueSortedStrings(groupIds);
  const cache = new Map<string, ConsistencyResult>();
  let checks = 0;
  const check = (candidate: readonly string[]): ConsistencyResult => {
    const key = JSON.stringify(candidate);
    const cached = cache.get(key);
    if (cached) return cached;
    if (checks >= maximumChecks) return "indeterminate";
    checks += 1;
    const result = consistency(candidate);
    cache.set(key, result);
    return result;
  };

  const initial = check(ordered);
  if (initial === "consistent") return { checks, groupIds: [], status: "consistent" };
  if (initial === "indeterminate") return { checks, groupIds: ordered, status: "indeterminate" };

  let conflict = ordered;
  for (const groupId of ordered) {
    if (!conflict.includes(groupId)) continue;
    const candidate = conflict.filter((id) => id !== groupId);
    const result = check(candidate);
    if (result === "indeterminate") return { checks, groupIds: conflict, status: "indeterminate" };
    if (result === "inconsistent") conflict = candidate;
  }
  return { checks, groupIds: conflict, minimal: true, status: "conflicting" };
}

type EquationGroup = {
  readonly equations: readonly SolverEquation[];
  readonly key: SolverEquationSourceKey;
};

function groupEquations(equations: readonly SolverEquation[]): readonly EquationGroup[] {
  const bySource = new Map<SolverEquationSourceKey, SolverEquation[]>();
  for (const equation of [...equations].sort(compareById)) {
    const key = solverEquationSourceKey(equation.source);
    const members = bySource.get(key) ?? [];
    members.push(equation);
    bySource.set(key, members);
  }
  return [...bySource]
    .sort(([first], [second]) => first.localeCompare(second))
    .map(([key, groupedEquations]) => ({ equations: groupedEquations, key }));
}

function analyzeComponent(
  id: string,
  parameters: readonly SolverParameter[],
  equations: readonly SolverEquation[],
  options: EvaluatedSystemOptions,
):
  | { readonly issues: readonly SolverSystemValidationIssue[]; readonly ok: false }
  | { readonly component: SolverEquationComponent; readonly ok: true } {
  const evaluated = evaluateSolverSystem(parameters, equations, options);
  if (!evaluated.ok) return evaluated;
  const constraintIds = uniqueConstraintIds(equations);
  const locallyRedundantConstraintIds: ConstraintId[] = [];
  // A full-row-rank Jacobian cannot contain a locally redundant equation
  // group: removing any non-empty group leaves fewer rows than the full rank.
  // Only pay for leave-one-group-out ranks when redundancy is possible.
  if (evaluated.system.rank < equations.length) {
    for (const constraintId of constraintIds) {
      const remaining = equations.filter(
        (equation) =>
          equation.source.kind !== "constraint" || equation.source.constraintId !== constraintId,
      );
      const withoutConstraint = evaluateSolverSystem(parameters, remaining, options);
      if (!withoutConstraint.ok) return withoutConstraint;
      if (withoutConstraint.system.rank === evaluated.system.rank)
        locallyRedundantConstraintIds.push(constraintId);
    }
  }
  const status = evaluated.system.satisfied ? "solvable" : "conflicting";
  return {
    component: {
      degreesOfFreedom:
        status === "solvable"
          ? evaluated.system.freeParameters.length - evaluated.system.rank
          : null,
      equationResiduals: evaluated.system.equations.map((equation, index) => {
        const rawResidual = evaluated.system.rawResiduals[index] ?? Number.POSITIVE_INFINITY;
        return {
          acceptanceTolerance: equation.metric.acceptanceTolerance,
          equationId: equation.id,
          objectiveResidual: evaluated.system.objectiveResiduals[index] ?? Number.POSITIVE_INFINITY,
          rawResidual,
          satisfied: Math.abs(rawResidual) <= equation.metric.acceptanceTolerance,
        };
      }),
      equations: evaluated.system.equations,
      id,
      locallyRedundantConstraintIds,
      maximumResidual: evaluated.system.maximumResidual,
      parameters: evaluated.system.parameters,
      rank: evaluated.system.rank,
      status,
    },
    ok: true,
  };
}

function uniqueConstraintIds(equations: readonly SolverEquation[]): ConstraintId[] {
  const ids = new Set<ConstraintId>();
  for (const equation of equations) {
    if (equation.source.kind === "constraint") ids.add(equation.source.constraintId);
  }
  return [...ids].sort((first, second) => first.localeCompare(second));
}

function uniqueSortedParameterIds(values: readonly SolverParameterId[]): SolverParameterId[] {
  return [...new Set(values)].sort((first, second) => first.localeCompare(second));
}

function uniqueSortedStrings(values: readonly string[]): string[] {
  return [...new Set(values)].sort((first, second) => first.localeCompare(second));
}

function compareById(first: { readonly id: string }, second: { readonly id: string }): number {
  return first.id.localeCompare(second.id);
}

function findRoot(parent: Map<SolverParameterId, SolverParameterId>, id: SolverParameterId) {
  let root = id;
  while (parent.get(root) !== root) root = parent.get(root) ?? root;
  let current = id;
  while (current !== root) {
    const next = parent.get(current);
    parent.set(current, root);
    if (!next) break;
    current = next;
  }
  return root;
}

function union(
  parent: Map<SolverParameterId, SolverParameterId>,
  first: SolverParameterId,
  second: SolverParameterId,
): void {
  const firstRoot = findRoot(parent, first);
  const secondRoot = findRoot(parent, second);
  if (firstRoot === secondRoot) return;
  const [root, child] =
    firstRoot.localeCompare(secondRoot) <= 0 ? [firstRoot, secondRoot] : [secondRoot, firstRoot];
  parent.set(child, root);
}
