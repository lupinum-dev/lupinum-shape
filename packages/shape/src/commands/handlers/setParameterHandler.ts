import type { ShapeDocument } from "../../model/shapeDocument";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import {
  evaluateParameterTable,
  expressionReferences,
  isPlainNumberExpression,
  isParameterConstant,
  parseParameterExpression,
  type SketchParameter,
} from "../../model/parameters";
import type { SketchState } from "../../model/sketch";
import { parameterPatches, planParameterValues } from "../dimensionParameters";

export type SetParameterPayload = CommandPayload<"setParameter">;

/** Formulas anywhere in the sketch that read `name`. */
function readersOf(sketch: SketchState, name: string): string[] {
  const reads = (expression: string | undefined) => {
    if (expression === undefined) return false;
    const parsed = parseParameterExpression(expression);
    return parsed.ok && expressionReferences(parsed.expression).includes(name);
  };
  return [
    ...(sketch.parameters ?? []).flatMap((parameter) =>
      parameter.name !== name && reads(parameter.expression) ? [parameter.name] : [],
    ),
    ...sketch.dimensions.flatMap((dimension) =>
      reads(dimension.expression) ? [dimension.name ?? dimension.id] : [],
    ),
    ...sketch.points.flatMap((point) =>
      reads(point.corner?.expression) ? [`corner ${point.id}`] : [],
    ),
  ];
}

/**
 * Adds, changes or removes a parameter-table value. Every dimension and corner
 * formula that reads it follows in the same step.
 */
export function applySetParameter(
  document: ShapeDocument,
  payload: SetParameterPayload,
): CommandHandlerOutcome {
  if (isParameterConstant(payload.name))
    return rejectedCommandOutcome(`${payload.name} is a built-in constant`);
  const sketch = document.sketch;
  const table = sketch.parameters ?? [];
  const existing = table.find((parameter) => parameter.name === payload.name);
  let parameters: readonly SketchParameter[];
  if (payload.expression === null) {
    if (!existing) return rejectedCommandOutcome(`There is no parameter named ${payload.name}`);
    const readers = readersOf(sketch, payload.name);
    if (readers.length > 0)
      return rejectedCommandOutcome(
        `${payload.name} is still used by ${readers.slice(0, 3).join(", ")}`,
      );
    parameters = table.filter((parameter) => parameter !== existing);
  } else {
    const clash = sketch.dimensions.find(
      (dimension) => dimension.name === payload.name || dimension.id === payload.name,
    );
    if (clash)
      return rejectedCommandOutcome(`The name “${payload.name}” is already used by a dimension`);
    const parsed = parseParameterExpression(payload.expression);
    if (!parsed.ok) return rejectedCommandOutcome(parsed.message);
    const next = {
      expression: isPlainNumberExpression(parsed.expression)
        ? String(evaluatedNumber(payload.expression))
        : payload.expression.trim(),
      name: payload.name,
    };
    parameters = existing
      ? table.map((parameter) => (parameter === existing ? next : parameter))
      : [...table, next];
    const evaluated = evaluateParameterTable(parameters);
    if (!evaluated.ok) return rejectedCommandOutcome(evaluated.message);
  }

  const { parameters: _previous, ...rest } = sketch;
  const candidate: SketchState = parameters.length > 0 ? { ...rest, parameters } : rest;
  const planned = planParameterValues(candidate, null);
  if (!planned.ok) return rejectedCommandOutcome(planned.message);
  const patches = parameterPatches(sketch, planned.candidate);
  if (patches.length === 0) return rejectedCommandOutcome("Nothing to change");
  return {
    diagnostics: [],
    message: payload.expression === null ? "Parameter removed" : "Parameter updated",
    nextDocument: { ...document, sketch: planned.candidate },
    ok: true,
    patches,
    solverGoals: planned.goals,
  };
}

function evaluatedNumber(text: string) {
  return Number(text.trim());
}
