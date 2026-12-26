import type { SolverEditGoal } from "../constraints/solver/numericalKernel";
import { getDimensionConstraint } from "../constraints/dimensions";
import { validateParameters } from "../constraints/validate";
import type { SketchDimension } from "../model/dimension";
import type { DimensionId } from "../model/ids";
import {
  evaluateParameterExpression,
  evaluateParameterTable,
  isPlainNumberExpression,
  orderParameterExpressions,
  parseParameterExpression,
} from "../model/parameters";
import type { SketchPointRecord } from "../model/point";
import type { SketchState } from "../model/sketch";
import type { DomainPatch } from "../transactions/domainPatch";
import { planDimensionEdit } from "./planDimensionEdit";

export type ParameterPlan =
  | {
      readonly ok: true;
      readonly candidate: SketchState;
      readonly goals: readonly SolverEditGoal[];
    }
  | { readonly ok: false; readonly message: string; readonly dimensionId?: DimensionId };

/**
 * Current values formulas can read: the parameter table, then every driving
 * dimension by id and by name.
 */
export function parameterValues(state: SketchState): Map<string, number> {
  const table = evaluateParameterTable(state.parameters);
  const values = new Map<string, number>(table.ok ? table.values : []);
  for (const dimension of state.dimensions) {
    const constraint = getDimensionConstraint(state, dimension);
    if (!constraint || constraint.mode !== "driving") continue;
    values.set(dimension.id, constraint.value);
    if (dimension.name) values.set(dimension.name, constraint.value);
  }
  return values;
}

/**
 * Sets one driving value, then re-derives every formula that depends on it, in
 * dependency order. Only the direct edit contributes solver goals; derived
 * values are plain constraint values, so their goals cannot fight each other.
 */
export function planParameterValues(
  state: SketchState,
  changed: { readonly dimensionId: DimensionId; readonly value: number } | null,
  goals: readonly SolverEditGoal[] = [],
): ParameterPlan {
  let candidate = state;
  let allGoals = [...goals];
  if (changed) {
    const plan = planDimensionEdit(candidate, changed.dimensionId, changed.value);
    if (!plan.ok)
      return {
        dimensionId: changed.dimensionId,
        message: plan.diagnostics[0]?.message ?? "Dimension edit rejected",
        ok: false,
      };
    candidate = plan.candidate;
    allGoals = [...allGoals, ...plan.goals];
  }

  const ordered = orderParameterExpressions(candidate.dimensions, tableNames(candidate));
  if (!ordered.ok)
    return { dimensionId: ordered.issue.dimensionId, message: ordered.issue.message, ok: false };
  for (const dimension of ordered.order) {
    const parsed = parseParameterExpression(dimension.expression ?? "");
    if (!parsed.ok) return { dimensionId: dimension.id, message: parsed.message, ok: false };
    const values = parameterValues(candidate);
    const evaluated = evaluateParameterExpression(parsed.expression, (name) => values.get(name));
    if (!evaluated.ok) return { dimensionId: dimension.id, message: evaluated.message, ok: false };
    if (values.get(dimension.id) === evaluated.value) continue;
    const plan = planDimensionEdit(candidate, dimension.id, evaluated.value);
    if (!plan.ok)
      return {
        dimensionId: dimension.id,
        message: `${dimension.name ?? dimension.id} = ${dimension.expression} gives ${evaluated.value}: ${plan.diagnostics[0]?.message ?? "rejected"}`,
        ok: false,
      };
    // Only the user's own edit steers the solve; derived values follow as constraints.
    candidate = plan.candidate;
  }

  const corners = rederiveCorners(candidate);
  if (!corners.ok) return { message: corners.message, ok: false };
  candidate = corners.state;
  const strokes = rederiveStrokes(candidate);
  if (!strokes.ok) return { message: strokes.message, ok: false };
  candidate = strokes.state;

  const issue = validateParameters(candidate)[0];
  if (issue)
    return {
      ...(issue.dimensionId ? { dimensionId: issue.dimensionId } : {}),
      message: issue.message,
      ok: false,
    };
  return { candidate, goals: allGoals, ok: true };
}

export function tableNames(state: SketchState): ReadonlySet<string> {
  return new Set((state.parameters ?? []).map((parameter) => parameter.name));
}

export type CornerValue =
  | { readonly ok: true; readonly corner: NonNullable<SketchPointRecord["corner"]> }
  | { readonly ok: false; readonly message: string };

/** A corner from a typed value: a plain radius, or a formula it keeps following. */
export function cornerFromExpression(state: SketchState, text: string): CornerValue {
  const parsed = parseParameterExpression(text);
  if (!parsed.ok) return parsed;
  const values = parameterValues(state);
  const evaluated = evaluateParameterExpression(parsed.expression, (name) => values.get(name));
  if (!evaluated.ok) return evaluated;
  if (!(evaluated.value > 0))
    return {
      message: `A corner radius must be above 0; ${text.trim()} gives ${evaluated.value}`,
      ok: false,
    };
  return {
    corner: isPlainNumberExpression(parsed.expression)
      ? { radius: evaluated.value }
      : { expression: text.trim(), radius: evaluated.value },
    ok: true,
  };
}

/** Re-evaluates every corner that follows a formula. */
export function rederiveCorners(
  state: SketchState,
):
  | { readonly ok: true; readonly state: SketchState }
  | { readonly ok: false; readonly message: string } {
  if (!state.points.some((point) => point.corner?.expression !== undefined))
    return { ok: true, state };
  let changed = false;
  const points: SketchPointRecord[] = [];
  for (const point of state.points) {
    const expression = point.corner?.expression;
    if (expression === undefined) {
      points.push(point);
      continue;
    }
    const next = cornerFromExpression(state, expression);
    if (!next.ok) return { message: `Corner ${point.id}: ${next.message}`, ok: false };
    if (next.corner.radius === point.corner?.radius) {
      points.push(point);
      continue;
    }
    changed = true;
    points.push({ ...point, corner: next.corner });
  }
  return { ok: true, state: changed ? { ...state, points } : state };
}

/**
 * Patches for every constraint, dimension, point and parameter-table change
 * between two states of one parameter edit.
 */
export function parameterPatches(before: SketchState, after: SketchState): DomainPatch[] {
  const patches: DomainPatch[] = [];
  if (before.parameters !== after.parameters)
    patches.push({
      after: after.parameters ?? [],
      before: before.parameters ?? [],
      kind: "parametersReplace",
    });
  const beforePoints = new Map(before.points.map((point) => [point.id, point]));
  for (const point of after.points) {
    const previous = beforePoints.get(point.id);
    if (previous && previous !== point)
      patches.push({ after: point, before: previous, kind: "pointReplace", pointId: point.id });
  }
  const beforeStrokes = new Map((before.strokes ?? []).map((stroke) => [stroke.id, stroke]));
  for (const stroke of after.strokes ?? []) {
    const previous = beforeStrokes.get(stroke.id);
    if (previous && previous !== stroke)
      patches.push({ kind: "strokeReplace", strokeId: stroke.id, before: previous, after: stroke });
  }
  const beforeConstraints = new Map(
    before.constraints.map((constraint) => [constraint.id, constraint]),
  );
  for (const constraint of after.constraints) {
    const previous = beforeConstraints.get(constraint.id);
    if (previous && previous !== constraint)
      patches.push({
        after: constraint,
        before: previous,
        constraintId: constraint.id,
        kind: "constraintReplace",
      });
  }
  const beforeDimensions = new Map(before.dimensions.map((dimension) => [dimension.id, dimension]));
  for (const dimension of after.dimensions) {
    const previous = beforeDimensions.get(dimension.id);
    if (previous && !sameDimension(previous, dimension))
      patches.push({
        after: dimension,
        before: previous,
        dimensionId: dimension.id,
        kind: "dimensionReplace",
      });
  }
  return patches;
}

function sameDimension(first: SketchDimension, second: SketchDimension) {
  return (
    first.constraintId === second.constraintId &&
    first.name === second.name &&
    first.expression === second.expression
  );
}

export function replaceDimension(state: SketchState, next: SketchDimension): SketchState {
  return {
    ...state,
    dimensions: state.dimensions.map((dimension) => (dimension.id === next.id ? next : dimension)),
  };
}

/** Width formulas read the same table and named dimensions as corners. */
export function strokeWidthFromExpression(
  state: SketchState,
  text: string,
):
  | { readonly ok: true; readonly width: number }
  | { readonly ok: false; readonly message: string } {
  const parsed = parseParameterExpression(text);
  if (!parsed.ok) return parsed;
  const values = parameterValues(state);
  const evaluated = evaluateParameterExpression(parsed.expression, (name) => values.get(name));
  if (!evaluated.ok) return evaluated;
  if (!Number.isFinite(evaluated.value) || evaluated.value <= 0)
    return {
      ok: false,
      message:
        "A stroke width must be finite and above 0; " + text.trim() + " gives " + evaluated.value,
    };
  return { ok: true, width: evaluated.value };
}

export function rederiveStrokes(
  state: SketchState,
):
  | { readonly ok: true; readonly state: SketchState }
  | { readonly ok: false; readonly message: string } {
  if (!state.strokes?.some((stroke) => stroke.expression !== undefined)) return { ok: true, state };
  const strokes: import("../model/stroke").SketchStroke[] = [];
  let changed = false;
  for (const stroke of state.strokes) {
    if (stroke.expression === undefined) {
      strokes.push(stroke);
      continue;
    }
    const next = strokeWidthFromExpression(state, stroke.expression);
    if (!next.ok) return { ok: false, message: "Stroke " + stroke.id + ": " + next.message };
    if (next.width === stroke.width) strokes.push(stroke);
    else {
      changed = true;
      strokes.push({ ...stroke, width: next.width });
    }
  }
  return { ok: true, state: changed ? { ...state, strokes } : state };
}
