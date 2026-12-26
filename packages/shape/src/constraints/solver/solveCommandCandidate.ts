import type { SketchEntity } from "../../model/entity";
import type { SketchState } from "../../model/sketch";
import type { DomainPatch } from "../../transactions/domainPatch";
import type {
  SolveSketchConstraintsOptions,
  SolveSketchConstraintsResult,
} from "./solveSketchConstraints";
import { solveSketchConstraints } from "./solveSketchConstraints";
import { solveTransientMoveConstraints } from "./solveSketchConstraints";

export type SolveCommandCandidateResult =
  | {
      readonly patches: readonly DomainPatch[];
      readonly result: Extract<SolveSketchConstraintsResult, { readonly status: "solved" }>;
      readonly state: SketchState;
      readonly status: "solved";
    }
  | {
      readonly patches: readonly [];
      readonly result: Exclude<SolveSketchConstraintsResult, { readonly status: "solved" }>;
      readonly state: SketchState;
      readonly status: "rejected";
    };

/**
 * Central package-private gate for a command's complete structural candidate.
 * It emits only solver-owned coordinate/scalar patches; handlers remain the
 * sole owners of constraint, dimension, topology, and metadata patches.
 */
export function solveCommandCandidate(
  candidate: SketchState,
  options: SolveSketchConstraintsOptions = {},
): SolveCommandCandidateResult {
  return solveCandidateResult(candidate, solveSketchConstraints(candidate, options));
}

export function solveTransientMoveCommandCandidate(
  candidate: SketchState,
  options: SolveSketchConstraintsOptions = {},
): SolveCommandCandidateResult {
  return solveCandidateResult(candidate, solveTransientMoveConstraints(candidate, options));
}

function solveCandidateResult(
  candidate: SketchState,
  result: SolveSketchConstraintsResult,
): SolveCommandCandidateResult {
  if (result.status !== "solved")
    return { patches: [], result, state: candidate, status: "rejected" };
  return {
    patches: solverParameterPatches(candidate, result.state),
    result,
    state: result.state,
    status: "solved",
  };
}

export function solverParameterPatches(
  before: SketchState,
  after: SketchState,
): readonly DomainPatch[] {
  const patches: DomainPatch[] = [];
  const afterPoints = new Map(after.points.map((point) => [point.id, point]));
  for (const point of before.points) {
    const next = afterPoints.get(point.id);
    if (!next || (point.x === next.x && point.y === next.y)) continue;
    patches.push({ after: next, before: point, kind: "pointReplace", pointId: point.id });
  }

  const afterEntities = new Map(after.entities.map((entity) => [entity.id, entity]));
  for (const entity of before.entities) {
    const next = afterEntities.get(entity.id);
    if (!next || !solverScalarChanged(entity, next)) continue;
    patches.push({ after: next, before: entity, entityId: entity.id, kind: "entityReplace" });
  }
  return patches;
}

function solverScalarChanged(before: SketchEntity, after: SketchEntity): boolean {
  if (before.kind === "circle" && after.kind === "circle") return before.radius !== after.radius;
  if (before.kind === "ellipse" && after.kind === "ellipse")
    return before.radiusX !== after.radiusX || before.radiusY !== after.radiusY;
  return false;
}
