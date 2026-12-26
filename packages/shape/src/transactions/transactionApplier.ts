import type { ShapeDocument } from "../model/shapeDocument";
import { applyDocumentPatchSet } from "./documentPatch";
import { applyPatchSet, PatchApplyError } from "./patchApplier";
import { changedRefsFromTransactionEvidence, sketchIdSignature } from "./transactionFactory";
import type { CoreTransaction } from "../schema/transaction";
import { stableStructuralEqual } from "./stableStructuralEqual";
import { validateSketchState } from "../constraints/validate";

export type TransactionApplyDirection = "redo" | "undo";

export function applyCoreTransaction(
  current: ShapeDocument,
  transaction: CoreTransaction,
  direction: TransactionApplyDirection,
): ShapeDocument {
  const expectedBeforeSignature =
    direction === "redo" ? transaction.beforeSketchIdSignature : transaction.afterSketchIdSignature;
  const expectedAfterSignature =
    direction === "redo" ? transaction.afterSketchIdSignature : transaction.beforeSketchIdSignature;
  const currentSignature = sketchIdSignature(current.sketch);
  const changedRefs = changedRefsFromTransactionEvidence(
    transaction.patches,
    transaction.documentPatches,
  );

  if (
    !stableStructuralEqual(transaction.changedEntityIds, changedRefs.changedEntityIds) ||
    !stableStructuralEqual(transaction.changedConstraintIds, changedRefs.changedConstraintIds) ||
    !stableStructuralEqual(transaction.changedDimensionIds, changedRefs.changedDimensionIds) ||
    !stableStructuralEqual(transaction.changedPointIds, changedRefs.changedPointIds) ||
    !stableStructuralEqual(transaction.changedRegionIds, changedRefs.changedRegionIds) ||
    !stableStructuralEqual(
      transaction.changedAnnotationIds ?? [],
      changedRefs.changedAnnotationIds,
    ) ||
    !stableStructuralEqual(transaction.changedStrokeIds ?? [], changedRefs.changedStrokeIds)
  ) {
    throw new PatchApplyError({
      patchKind: "transaction",
      targetId: transaction.commandId,
      reason: "changed refs do not match patch evidence",
    });
  }

  if (currentSignature !== expectedBeforeSignature) {
    throw new PatchApplyError({
      patchKind: "transaction",
      targetId: transaction.commandId,
      reason: "stale sketch id signature",
    });
  }

  const documentPatches =
    direction === "redo" ? transaction.documentPatches : transaction.inverseDocumentPatches;
  const sketchPatches = direction === "redo" ? transaction.patches : transaction.inversePatches;
  const withDocumentPatches = applyDocumentPatchSet(current, documentPatches);
  const next =
    sketchPatches.length === 0
      ? withDocumentPatches
      : {
          ...withDocumentPatches,
          sketch: applyPatchSet(withDocumentPatches.sketch, sketchPatches),
        };

  if (sketchIdSignature(next.sketch) !== expectedAfterSignature) {
    throw new PatchApplyError({
      patchKind: "transaction",
      targetId: transaction.commandId,
      reason: "applied sketch id signature mismatch",
    });
  }

  const invalidState = validateSketchState(next.sketch).find(
    (diagnostic) => diagnostic.severity === "error",
  );
  if (invalidState) {
    throw new PatchApplyError({
      patchKind: "transaction",
      targetId: transaction.commandId,
      reason: `applied transaction produced invalid sketch: ${invalidState.message}`,
    });
  }

  return next;
}
