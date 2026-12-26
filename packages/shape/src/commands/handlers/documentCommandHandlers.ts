import { type ShapeDocument } from "../../model/shapeDocument";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import { shapeDocumentValidationError } from "../../schema/shapeDocumentValidation";
import type { DocumentPatch } from "../../transactions/documentPatch";
import { applyDocumentPatchSet } from "../../transactions/documentPatch";
import { stableStructuralEqual } from "../../transactions/stableStructuralEqual";
import { sketchChanged, unchanged } from "./outcomes";

// === replaceDocument ========================================================

type ReplaceDocumentPayload = CommandPayload<"replaceDocument">;

/**
 * Wholesale document replacement — used when the user imports a new project
 * or loads a snapshot. Emits a single `documentReplace` patch that captures
 * the entire before/after document atomically, so undo can restore the
 * original document with one operation.
 *
 * Returns `no-op` if the replacement is structurally identical to the current
 * document (rare in practice, but avoids spurious history entries when the
 * importer round-trips a document through serialization without changes).
 */
export function applyReplaceDocument(
  document: ShapeDocument,
  payload: ReplaceDocumentPayload,
): CommandHandlerOutcome {
  const validationError = shapeDocumentValidationError(payload.document);
  if (validationError) {
    return rejectedCommandOutcome(validationError);
  }

  if (documentsEqual(document, payload.document)) {
    return unchanged(document);
  }
  const patches: DocumentPatch[] = [
    { kind: "documentReplace", before: document, after: payload.document },
  ];
  return committed(document, patches, payload.message ?? payload.label ?? "Document replaced");
}

function documentsEqual(a: ShapeDocument, b: ShapeDocument) {
  return stableStructuralEqual(a, b);
}

// === renameDocument =========================================================

export type RenameDocumentPayload = CommandPayload<"renameDocument">;

export function applyRenameDocument(
  document: ShapeDocument,
  payload: RenameDocumentPayload,
): CommandHandlerOutcome {
  const trimmed = payload.title.trim();
  if (trimmed.length === 0) {
    return rejectedCommandOutcome("Document title cannot be empty");
  }
  if (trimmed === document.title) {
    return unchanged(document);
  }
  const patches: DocumentPatch[] = [
    { kind: "documentTitleSet", before: document.title, after: trimmed },
  ];
  return committed(document, patches, "Document renamed");
}

function committed(
  document: ShapeDocument,
  documentPatches: DocumentPatch[],
  message: string,
): CommandHandlerOutcome {
  const nextDocument = applyDocumentPatchSet(document, documentPatches);
  return {
    patches: [],
    documentPatches,
    nextDocument,
    diagnostics: [],
    ok: true,
    message,
  };
}

export function applySetPresentation(
  document: ShapeDocument,
  payload: CommandPayload<"setPresentation">,
): CommandHandlerOutcome {
  if (stableStructuralEqual(document.presentation ?? null, payload.presentation))
    return unchanged(document);
  return committed(
    document,
    [
      {
        kind: "documentPresentationSet",
        before: document.presentation ?? null,
        after: payload.presentation,
      },
    ],
    "Presentation updated",
  );
}

export function applySetDimensionSheet(
  document: ShapeDocument,
  payload: CommandPayload<"setDimensionSheet">,
): CommandHandlerOutcome {
  const before = document.sketch.dimensions.find(
    (dimension) => dimension.id === payload.dimensionId,
  );
  if (!before) return rejectedCommandOutcome("Dimension not found");
  const sheet = { ...before.sheet };
  if (payload.offset === null) delete sheet.offset;
  else if (payload.offset !== undefined) sheet.offset = payload.offset;
  if (payload.hidden !== undefined) sheet.hidden = payload.hidden;
  const { sheet: _sheet, ...rest } = before;
  const after = Object.keys(sheet).length ? { ...rest, sheet } : rest;
  if (stableStructuralEqual(before, after)) return unchanged(document);
  const patches: import("../../transactions/domainPatch").DomainPatch[] = [
    { kind: "dimensionReplace", dimensionId: before.id, before, after },
  ];
  return sketchChanged(document, patches, "Dimension sheet updated");
}
