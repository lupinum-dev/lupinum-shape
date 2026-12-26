import type { ShapeDocument } from "../../model/shapeDocument";
import type { CommandHandlerOutcome, CommandPayload } from "../commandHandler";
import { planMoveSelectionGoals } from "../planMoveSelectionGoals";

export type MoveSelectionPayload = CommandPayload<"moveSelection">;

/** Plans a transient move; the central command boundary owns solving and patches. */
export function applyMoveSelection(
  document: ShapeDocument,
  payload: MoveSelectionPayload,
): CommandHandlerOutcome {
  const plan = planMoveSelectionGoals(document.sketch, payload.selection, {
    x: payload.targetPoint.x - payload.basePoint.x,
    y: payload.targetPoint.y - payload.basePoint.y,
  });
  if (!plan.ok)
    return {
      diagnostics: plan.diagnostics,
      message: plan.diagnostics[0]?.message ?? "Move rejected",
      ok: false,
      patches: [],
    };
  return {
    diagnostics: [],
    message: "Selection moved",
    nextDocument: document,
    ok: true,
    patches: [],
    solverGoals: plan.goals,
  };
}
