import type { ShapeDocument } from "../../model/shapeDocument";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import { getDimension } from "../../model/sketch";
import type { SketchDimension } from "../../model/dimension";
import {
  evaluateParameterExpression,
  isPlainNumberExpression,
  isParameterConstant,
  parseParameterExpression,
} from "../../model/parameters";
import { getDimensionConstraint } from "../../constraints/dimensions";
import {
  parameterPatches,
  parameterValues,
  planParameterValues,
  replaceDimension,
} from "../dimensionParameters";

export type SetDimensionParameterPayload = CommandPayload<"setDimensionParameter">;

/**
 * Names a dimension and/or gives it a formula. A plain number sets the value
 * and removes the formula; `null` clears a name or a formula.
 */
export function applySetDimensionParameter(
  document: ShapeDocument,
  payload: SetDimensionParameterPayload,
): CommandHandlerOutcome {
  const sketch = document.sketch;
  const dimension = getDimension(sketch, payload.dimensionId);
  if (!dimension) return rejectedCommandOutcome("Dimension not found");
  const constraint = getDimensionConstraint(sketch, dimension);
  if (!constraint) return rejectedCommandOutcome("Dimension constraint missing");

  let next: SketchDimension = dimension;
  if (payload.name !== undefined) {
    if (payload.name !== null && isParameterConstant(payload.name))
      return rejectedCommandOutcome(`${payload.name} is a built-in constant`);
    const { name: _previous, ...rest } = next;
    next = payload.name === null ? rest : { ...rest, name: payload.name };
    if (payload.name !== null) {
      const clash = sketch.dimensions.find(
        (other) =>
          other.id !== dimension.id && (other.name === payload.name || other.id === payload.name),
      );
      if (clash)
        return rejectedCommandOutcome(
          `The name “${payload.name}” is already used by ${clash.name ?? clash.id}`,
        );
    }
  }

  let value: number | null = null;
  if (payload.expression !== undefined) {
    const { expression: _previous, ...rest } = next;
    if (payload.expression === null) {
      next = rest;
    } else {
      if (constraint.mode !== "driving")
        return rejectedCommandOutcome("A reference value only measures; it cannot take a formula");
      const parsed = parseParameterExpression(payload.expression);
      if (!parsed.ok) return rejectedCommandOutcome(parsed.message);
      const values = parameterValues(replaceDimension(sketch, next));
      const evaluated = evaluateParameterExpression(parsed.expression, (name) => values.get(name));
      if (!evaluated.ok) return rejectedCommandOutcome(evaluated.message);
      value = evaluated.value;
      next = isPlainNumberExpression(parsed.expression)
        ? rest
        : { ...rest, expression: payload.expression.trim() };
    }
  }

  const renamed = replaceDimension(sketch, next);
  const changed =
    value !== null && constraint.mode === "driving" && value !== constraint.value
      ? { dimensionId: dimension.id, value }
      : null;
  const planned = planParameterValues(renamed, changed);
  if (!planned.ok) return rejectedCommandOutcome(planned.message);
  const patches = parameterPatches(sketch, planned.candidate);
  return {
    diagnostics: [],
    message: "Parameter updated",
    nextDocument: { ...document, sketch: planned.candidate },
    ok: true,
    patches,
    solverGoals: planned.goals,
  };
}
