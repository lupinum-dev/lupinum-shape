import type { ShapeDocument } from "../../model/shapeDocument";
import type { CommandHandlerOutcome, CommandPayload } from "../commandHandler";
import { planEntityTransformGoals } from "../planEntityTransformGoals";

export type RotateEntitiesPayload = CommandPayload<"rotateEntities">;

/** Plans one exact rotation; the central command boundary owns solving and patches. */
export function applyRotateEntities(
  document: ShapeDocument,
  payload: RotateEntitiesPayload,
): CommandHandlerOutcome {
  const plan = planEntityTransformGoals(document.sketch, payload.entityIds, {
    angleRadians: payload.angleRadians,
    basePoint: payload.basePoint,
    kind: "rotate",
  });
  if (!plan.ok)
    return {
      diagnostics: plan.diagnostics,
      message: plan.diagnostics[0]?.message ?? "Rotate rejected",
      ok: false,
      patches: [],
    };
  return {
    diagnostics: [],
    message: "Selection rotated",
    nextDocument: document,
    ok: true,
    patches: [],
    solverGoals: plan.goals,
  };
}
