import type { ShapeDocument } from "../model/shapeDocument";
import { applyCoreTransaction } from "../transactions/transactionApplier";
import type { Step } from "./applyCommands";

/** Undo and redo as steps, shared by every client so one Undo always reverts one action. */
export type History = { readonly undo: readonly Step[]; readonly redo: readonly Step[] };

export const emptyHistory: History = { undo: [], redo: [] };

/** A new step clears what could be redone. */
export function recordStep(history: History, step: Step): History {
  return { undo: [...history.undo, step], redo: [] };
}

/** Reverts the last step; null when there is nothing to undo. */
export function undoStep(
  document: ShapeDocument,
  history: History,
): { document: ShapeDocument; history: History; step: Step } | null {
  const step = history.undo.at(-1);
  if (!step) return null;
  let current = document;
  for (const transaction of [...step.transactions].reverse())
    current = applyCoreTransaction(current, transaction, "undo");
  return {
    document: current,
    history: { undo: history.undo.slice(0, -1), redo: [...history.redo, step] },
    step,
  };
}

/** Applies the last undone step again; null when there is nothing to redo. */
export function redoStep(
  document: ShapeDocument,
  history: History,
): { document: ShapeDocument; history: History; step: Step } | null {
  const step = history.redo.at(-1);
  if (!step) return null;
  let current = document;
  for (const transaction of step.transactions)
    current = applyCoreTransaction(current, transaction, "redo");
  return {
    document: current,
    history: { undo: [...history.undo, step], redo: history.redo.slice(0, -1) },
    step,
  };
}
