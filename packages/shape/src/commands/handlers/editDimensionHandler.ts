import type { ShapeDocument } from "../../model/shapeDocument";
import type { CommandHandlerOutcome, CommandPayload } from "../commandHandler";
import { planDimensionEdit } from "../planDimensionEdit";
import { getDimension } from "../../model/sketch";
import { parameterPatches, planParameterValues, replaceDimension } from "../dimensionParameters";

export type EditDimensionPayload = CommandPayload<"editDimension">;

/**
 * Plans a driving-value replacement; the central boundary solves geometry once.
 * A typed value replaces the dimension's own formula, and every formula that
 * reads this dimension follows in the same transaction.
 */
export function applyEditDimension(
  document: ShapeDocument,
  payload: EditDimensionPayload,
): CommandHandlerOutcome {
  const plan = planDimensionEdit(
    document.sketch,
    payload.dimensionId,
    payload.value,
    payload.preferredNode,
  );
  if (!plan.ok)
    return {
      diagnostics: plan.diagnostics,
      message: plan.diagnostics[0]?.message ?? "Dimension edit rejected",
      ok: false,
      patches: [],
    };
  const dimension = getDimension(document.sketch, payload.dimensionId);
  if (!dimension)
    return { diagnostics: [], message: "Dimension constraint missing", ok: false, patches: [] };

  const { expression: _replaced, ...withoutFormula } = dimension;
  const planned = planParameterValues(
    replaceDimension(plan.candidate, withoutFormula),
    null,
    plan.goals,
  );
  if (!planned.ok) return { diagnostics: [], message: planned.message, ok: false, patches: [] };
  return {
    diagnostics: [],
    message: "Dimension updated",
    nextDocument: { ...document, sketch: planned.candidate },
    ok: true,
    patches: parameterPatches(document.sketch, planned.candidate),
    solverGoals: planned.goals,
  };
}
