import type { ShapeDocument } from "../../model/shapeDocument";
import type { DomainPatchSet } from "../../transactions/domainPatch";
import { applyPatchSet } from "../../transactions/patchApplier";
import type { CommandHandlerCommittedOutcome } from "../commandHandler";

/** The document after these patches; the patches are the only description of the change. */
export function sketchChanged(
  document: ShapeDocument,
  patches: DomainPatchSet,
  message: string,
  extras: Partial<Pick<CommandHandlerCommittedOutcome, "diagnostics" | "selection">> = {},
): CommandHandlerCommittedOutcome {
  return {
    diagnostics: [],
    message,
    nextDocument: { ...document, sketch: applyPatchSet(document.sketch, patches) },
    ok: true,
    patches,
    ...extras,
  };
}

/** The command was fine and asked for what is already there. */
export function unchanged(
  document: ShapeDocument,
  message = "No change",
): CommandHandlerCommittedOutcome {
  return { diagnostics: [], message, nextDocument: document, ok: true, patches: [] };
}
