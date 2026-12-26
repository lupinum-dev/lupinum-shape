import { Tool, type Pointer } from "./types";

/** Where a new note sits from its point, in sheet units: up and to the right. */
export const defaultNoteOffset = { x: 70, y: -60 };

/**
 * Note: click a point of the mark to attach a callout to it. The note's text
 * and position are edited in the Sheet view, where notes are shown.
 */
export class NoteTool extends Tool {
  readonly id = "note" as const;
  readonly title = "Note";

  prompt() {
    return "Click a point of the mark on the sheet to attach a note to it";
  }

  down(pointer: Pointer) {
    const pointId =
      pointer.snap.pointId ?? (pointer.hit?.kind === "point" ? pointer.hit.pointId : undefined);
    if (!pointId) {
      this.host.say("A note points at a point of the mark; click one", "warn");
      return;
    }
    const result = this.host.run(
      {
        payload: { at: defaultNoteOffset, target: pointId, text: "Note" },
        type: "createAnnotation",
      },
      "Note",
    );
    if (result.status === "committed")
      this.host.say("Note added. Write it and place it in the Sheet view.", "success");
  }
}
