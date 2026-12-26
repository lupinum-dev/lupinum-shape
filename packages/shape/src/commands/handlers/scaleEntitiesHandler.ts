import type { ShapeDocument } from "../../model/shapeDocument";
import type { CommandHandlerOutcome, CommandPayload } from "../commandHandler";
import { planEntityTransformGoals } from "../planEntityTransformGoals";

export type ScaleEntitiesPayload = CommandPayload<"scaleEntities">;

/** Plans one uniform scale; the central command boundary owns solving and patches. */
export function applyScaleEntities(
  document: ShapeDocument,
  payload: ScaleEntitiesPayload,
): CommandHandlerOutcome {
  const plan = planEntityTransformGoals(document.sketch, payload.entityIds, {
    basePoint: payload.basePoint,
    factor: payload.factor,
    kind: "scale",
  });
  if (!plan.ok)
    return {
      diagnostics: plan.diagnostics,
      message: plan.diagnostics[0]?.message ?? "Scale rejected",
      ok: false,
      patches: [],
    };
  return {
    diagnostics: [],
    message: "Selection scaled",
    nextDocument: document,
    ok: true,
    patches: [],
    solverGoals: plan.goals,
  };
}
