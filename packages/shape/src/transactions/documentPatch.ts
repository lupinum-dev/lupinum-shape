import { Schema } from "effect";
import { PresentationSchema } from "../schema/shapeDocument";
import type { ShapeDocument } from "../model/shapeDocument";
import type { DocumentPatch } from "../schema/transaction";
import { PatchApplyError } from "./patchApplier";
import { stableStructuralEqual } from "./stableStructuralEqual";

/**
 * Document-level patches. They operate on whole-record fields outside the
 * sketch state. Each patch carries both `before` and `after` values so the
 * inverse is a trivial swap — there is no positional information to track
 * the way sketch patches need.
 * Presentation changes use the same before/after document-field contract.
 */
export type { DocumentPatch } from "../schema/transaction";

export type DocumentPatchSet = readonly DocumentPatch[];

export function applyDocumentPatchSet(
  document: ShapeDocument,
  patches: DocumentPatchSet,
): ShapeDocument {
  let next = document;

  for (const patch of patches) {
    if (patch.kind === "documentPresentationSet") {
      if (!stableStructuralEqual(next.presentation ?? null, patch.before)) {
        throw new PatchApplyError({
          patchKind: patch.kind,
          targetId: "presentation",
          reason: "presentation before value mismatch",
        });
      }
      const { presentation: _presentation, ...rest } = next;
      next =
        patch.after === null
          ? rest
          : { ...rest, presentation: Schema.decodeUnknownSync(PresentationSchema)(patch.after) };
      continue;
    }
    if (patch.kind === "documentTitleSet") {
      assertDocumentTitle(patch.before, patch.kind, "before");
      assertDocumentTitle(patch.after, patch.kind, "after");
      if (next.title !== patch.before) {
        throw new PatchApplyError({
          patchKind: patch.kind,
          targetId: "title",
          reason: "document title before value mismatch",
        });
      }
      next = { ...next, title: patch.after };
      continue;
    }
    if (patch.kind === "documentExportSettingsSet") {
      if (!stableStructuralEqual(next.exportSettings, patch.before)) {
        throw new PatchApplyError({
          patchKind: patch.kind,
          targetId: "exportSettings",
          reason: "document export settings before value mismatch",
        });
      }
      next = { ...next, exportSettings: { ...patch.after } };
      continue;
    }
    if (patch.kind === "documentReplace") {
      if (!stableStructuralEqual(next, patch.before)) {
        throw new PatchApplyError({
          patchKind: patch.kind,
          targetId: "document",
          reason: "document before value mismatch",
        });
      }
      next = patch.after;
      continue;
    }
  }

  return next;
}

export function invertDocumentPatch(patch: DocumentPatch): DocumentPatch {
  if (patch.kind === "documentPresentationSet") {
    return { kind: patch.kind, before: patch.after, after: patch.before };
  }
  if (patch.kind === "documentTitleSet") {
    return { kind: "documentTitleSet", before: patch.after, after: patch.before };
  }
  if (patch.kind === "documentExportSettingsSet") {
    return {
      kind: "documentExportSettingsSet",
      before: { ...patch.after },
      after: { ...patch.before },
    };
  }
  return {
    kind: "documentReplace",
    before: patch.after,
    after: patch.before,
  };
}

export function invertDocumentPatchSet(patches: DocumentPatchSet): DocumentPatchSet {
  return [...patches].reverse().map(invertDocumentPatch);
}

function assertDocumentTitle(
  title: string,
  patchKind: DocumentPatch["kind"],
  field: "after" | "before",
) {
  if (title.trim().length > 0) return;
  throw new PatchApplyError({
    patchKind,
    targetId: "title",
    reason: `document title ${field} value is invalid`,
  });
}
