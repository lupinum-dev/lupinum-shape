import { getDimensionConstraint } from "../constraints/dimensions";
import {
  solveCommandCandidate,
  solverParameterPatches,
  type SolveCommandCandidateResult,
} from "../constraints/solver/solveCommandCandidate";
import { validateSketchState } from "../constraints/validate";
import { isPlainNumberExpression, parseParameterExpression } from "../model/parameters";
import type { ShapeDocument } from "../model/shapeDocument";
import { getDimension, type SketchState } from "../model/sketch";
import { anchorPersistentMirrorGoals } from "./anchorPersistentMirrorGoals";
import type { CommandHandlerOutcome, CoreCommand } from "./commandHandler";
import { applyEditDimension } from "./handlers/editDimensionHandler";
import { applySetDimensionParameter } from "./handlers/setDimensionParameterHandler";
import { applySetParameter } from "./handlers/setParameterHandler";

type NumericEdit = {
  readonly current: number;
  readonly target: number;
  readonly plan: (document: ShapeDocument, value: number) => CommandHandlerOutcome;
};

/**
 * Retries a numerical rejection from the original geometry at each split count.
 * Each step re-plans formulas and edit goals from the previous solved state.
 * Intermediate patches stay private; only final solver changes are returned.
 */
export function solveParameterContinuation(
  before: ShapeDocument,
  command: CoreCommand,
  directCandidate: SketchState,
): Extract<SolveCommandCandidateResult, { readonly status: "solved" }> | null {
  const edit = numericEdit(before, command);
  if (!edit || edit.current === edit.target) return null;
  for (const splits of [2, 4, 8, 16]) {
    let previous = before;
    for (let step = 1; step <= splits; step++) {
      // Use the exact target at the final step, without interpolation rounding.
      const value =
        step === splits
          ? edit.target
          : edit.current + ((edit.target - edit.current) * step) / splits;
      const planned = edit.plan(previous, value);
      if (!planned.ok) break;
      const solved = solveCommandCandidate(planned.nextDocument.sketch, {
        editGoals: anchorPersistentMirrorGoals(
          planned.nextDocument.sketch,
          planned.solverGoals ?? [],
        ),
        // Warm starts need less regularization: the default damping can stall
        // on tied geometry even for small steps. Acceptance tolerances stay unchanged.
        initialDamping: 1e-12,
      });
      if (solved.status !== "solved") break;
      if (
        validateSketchState(solved.state, previous.sketch).some(
          (issue) => issue.severity === "error",
        )
      )
        break;
      if (step === splits)
        return { ...solved, patches: solverParameterPatches(directCandidate, solved.state) };
      previous = { ...planned.nextDocument, sketch: solved.state };
    }
  }
  // The goals say where the ends would best go. When other rules forbid that place, the value
  // still counts: take the nearest geometry that has it.
  const nearest = solveCommandCandidate(directCandidate);
  return nearest.status === "solved" &&
    validateSketchState(nearest.state, before.sketch).every((issue) => issue.severity !== "error")
    ? nearest
    : null;
}

function numericEdit(before: ShapeDocument, command: CoreCommand): NumericEdit | null {
  if (command.type === "setParameter") {
    const existing = before.sketch.parameters?.find(
      (parameter) => parameter.name === command.payload.name,
    );
    const current = plainNumber(existing?.expression);
    const target = plainNumber(command.payload.expression);
    if (current === null || target === null) return null;
    return {
      current,
      target,
      plan: (document, value) =>
        applySetParameter(document, { ...command.payload, expression: String(value) }),
    };
  }
  if (command.type !== "editDimension" && command.type !== "setDimensionParameter") return null;
  const dimension = getDimension(before.sketch, command.payload.dimensionId);
  const constraint = dimension ? getDimensionConstraint(before.sketch, dimension) : null;
  if (!constraint || constraint.mode !== "driving") return null;
  if (command.type === "editDimension")
    return {
      current: constraint.value,
      target: command.payload.value,
      plan: (document, value) => applyEditDimension(document, { ...command.payload, value }),
    };
  const target = plainNumber(command.payload.expression);
  if (target === null) return null;
  return {
    current: constraint.value,
    target,
    plan: (document, value) =>
      applySetDimensionParameter(document, { ...command.payload, expression: String(value) }),
  };
}

function plainNumber(text: string | null | undefined): number | null {
  // Interpolating formula text has no defined meaning. Only numeric input is
  // stepped; formulas that read the numeric input are re-evaluated each step.
  if (text === null || text === undefined) return null;
  const parsed = parseParameterExpression(text);
  if (!parsed.ok || !isPlainNumberExpression(parsed.expression)) return null;
  const value = Number(text.trim());
  return Number.isFinite(value) ? value : null;
}
