import { Schema } from "effect";
import type { SketchState } from "../model/sketch";
import type { ConstraintId, DimensionId, EntityId, PointId, RegionId } from "../model/ids";
import type { DomainPatchSet } from "./domainPatch";
import { invertDocumentPatchSet, type DocumentPatchSet } from "./documentPatch";
import { applyPatchSet, invertPatchSet } from "./patchApplier";
import { stableStructuralEqual } from "./stableStructuralEqual";
import type { CoreTransaction } from "../schema/transaction";

export class TransactionBuildError extends Schema.TaggedError<TransactionBuildError>()(
  "TransactionBuildError",
  {
    reason: Schema.String,
  },
) {}

export type BuildTransactionInput = {
  readonly commandId: string;
  readonly commandType: string;
  readonly label: string;
  readonly beforeSketch: SketchState;
  readonly afterSketch?: SketchState;
  readonly patches: DomainPatchSet;
  readonly documentPatches?: DocumentPatchSet;
};

/**
 * Assembles a transaction from a patch set: inverts the patches over the
 * pre-state, computes stable sketch ID signatures, and extracts changed-id refs for
 * downstream consumers.
 */
export function buildCoreTransaction(input: BuildTransactionInput): CoreTransaction {
  const inverse = invertPatchSet(input.beforeSketch, input.patches);
  const documentPatches = input.documentPatches ?? [];
  const patchAppliedSketch = applyPatchSet(input.beforeSketch, input.patches);
  const expectedAfterSketch = documentReplacementSketch(documentPatches) ?? patchAppliedSketch;
  const afterSketch = input.afterSketch ?? expectedAfterSketch;
  if (input.afterSketch && !stableStructuralEqual(afterSketch, expectedAfterSketch)) {
    throw new TransactionBuildError({
      reason: "afterSketch does not match transaction patch evidence",
    });
  }
  const inverseDocumentPatches = invertDocumentPatchSet(documentPatches);
  return assembleCoreTransaction(
    input,
    afterSketch,
    inverse,
    documentPatches,
    inverseDocumentPatches,
  );
}

/** Builds transient transaction metadata without applying patches to a second full sketch copy. */
export function buildCorePreviewTransaction(
  input: BuildTransactionInput & { readonly afterSketch: SketchState },
): CoreTransaction {
  const documentPatches = input.documentPatches ?? [];
  return assembleCoreTransaction(
    input,
    input.afterSketch,
    invertPatchSet(input.beforeSketch, input.patches),
    documentPatches,
    invertDocumentPatchSet(documentPatches),
  );
}

function assembleCoreTransaction(
  input: BuildTransactionInput,
  afterSketch: SketchState,
  inverse: CoreTransaction["inversePatches"],
  documentPatches: CoreTransaction["documentPatches"],
  inverseDocumentPatches: CoreTransaction["inverseDocumentPatches"],
): CoreTransaction {
  const changedRefs = changedRefsFromTransactionEvidence(input.patches, documentPatches);
  return {
    commandId: input.commandId,
    commandType: input.commandType,
    label: input.label,
    patches: input.patches,
    inversePatches: inverse,
    documentPatches,
    inverseDocumentPatches,
    beforeSketchIdSignature: sketchIdSignature(input.beforeSketch),
    afterSketchIdSignature: sketchIdSignature(afterSketch),
    changedEntityIds: changedRefs.changedEntityIds,
    changedConstraintIds: changedRefs.changedConstraintIds,
    changedDimensionIds: changedRefs.changedDimensionIds,
    changedPointIds: changedRefs.changedPointIds,
    changedRegionIds: changedRefs.changedRegionIds,
    ...(changedRefs.changedAnnotationIds.length
      ? { changedAnnotationIds: changedRefs.changedAnnotationIds }
      : {}),
    ...(changedRefs.changedStrokeIds.length
      ? { changedStrokeIds: changedRefs.changedStrokeIds }
      : {}),
  };
}

export function changedRefsFromPatches(patches: DomainPatchSet) {
  return {
    changedConstraintIds: changedConstraintIdsFromPatches(patches),
    changedDimensionIds: changedDimensionIdsFromPatches(patches),
    changedEntityIds: changedEntityIdsFromPatches(patches),
    changedPointIds: changedPointIdsFromPatches(patches),
    changedRegionIds: changedRegionIdsFromPatches(patches),
    changedAnnotationIds: [
      ...new Set(
        patches.flatMap((patch) =>
          patch.kind === "annotationAdd"
            ? [patch.annotation.id]
            : patch.kind === "annotationRemove" || patch.kind === "annotationReplace"
              ? [patch.annotationId]
              : [],
        ),
      ),
    ],
    changedStrokeIds: [
      ...new Set(
        patches.flatMap((patch) =>
          patch.kind === "strokeAdd"
            ? [patch.stroke.id]
            : patch.kind === "strokeRemove" || patch.kind === "strokeReplace"
              ? [patch.strokeId]
              : [],
        ),
      ),
    ],
  };
}

export function changedRefsFromTransactionEvidence(
  patches: DomainPatchSet,
  documentPatches: DocumentPatchSet,
) {
  const changed = changedRefsFromPatches(patches);
  const replacements = documentPatches.filter((patch) => patch.kind === "documentReplace");
  if (replacements.length === 0) return changed;
  const entityIds = new Set(changed.changedEntityIds);
  const constraintIds = new Set(changed.changedConstraintIds);
  const dimensionIds = new Set(changed.changedDimensionIds);
  const pointIds = new Set(changed.changedPointIds);
  const regionIds = new Set(changed.changedRegionIds);
  const annotationIds = new Set(changed.changedAnnotationIds);
  const strokeIds = new Set(changed.changedStrokeIds);

  for (const patch of replacements) {
    for (const document of [patch.before, patch.after]) {
      for (const entity of document.sketch.entities) entityIds.add(entity.id);
      for (const constraint of document.sketch.constraints) constraintIds.add(constraint.id);
      for (const dimension of document.sketch.dimensions) dimensionIds.add(dimension.id);
      for (const point of document.sketch.points) pointIds.add(point.id);
      for (const region of document.sketch.regions) regionIds.add(region.id);
      for (const annotation of document.sketch.annotations ?? []) annotationIds.add(annotation.id);
      for (const stroke of document.sketch.strokes ?? []) strokeIds.add(stroke.id);
    }
  }

  return {
    changedConstraintIds: [...constraintIds].sort(),
    changedDimensionIds: [...dimensionIds].sort(),
    changedEntityIds: [...entityIds].sort(),
    changedPointIds: [...pointIds].sort(),
    changedRegionIds: [...regionIds].sort(),
    changedAnnotationIds: [...annotationIds].sort(),
    changedStrokeIds: [...strokeIds].sort(),
  };
}
function changedRegionIdsFromPatches(patches: DomainPatchSet): RegionId[] {
  const seen = new Set<RegionId>();
  for (const patch of patches) {
    if (patch.kind === "regionAdd") seen.add(patch.region.id);
    else if (patch.kind === "regionRemove" || patch.kind === "regionReplace")
      seen.add(patch.regionId);
  }
  return [...seen];
}

function changedPointIdsFromPatches(patches: DomainPatchSet): PointId[] {
  const seen = new Set<PointId>();
  for (const patch of patches) {
    if (patch.kind === "pointAdd") seen.add(patch.point.id);
    else if (patch.kind === "pointRemove" || patch.kind === "pointReplace") seen.add(patch.pointId);
  }
  return [...seen];
}

function documentReplacementSketch(patches: DocumentPatchSet): SketchState | undefined {
  for (const patch of [...patches].reverse()) {
    if (patch.kind === "documentReplace") return patch.after.sketch;
  }
  return undefined;
}

function changedEntityIdsFromPatches(patches: DomainPatchSet): EntityId[] {
  const seen = new Set<EntityId>();
  for (const patch of patches) {
    if (patch.kind === "entityAdd") seen.add(patch.entity.id);
    else if (patch.kind === "entityRemove" || patch.kind === "entityReplace")
      seen.add(patch.entityId);
  }
  return [...seen];
}

function changedConstraintIdsFromPatches(patches: DomainPatchSet): ConstraintId[] {
  const seen = new Set<ConstraintId>();
  for (const patch of patches) {
    if (patch.kind === "constraintAdd") seen.add(patch.constraint.id);
    else if (patch.kind === "constraintRemove" || patch.kind === "constraintReplace")
      seen.add(patch.constraintId);
  }
  return [...seen];
}

function changedDimensionIdsFromPatches(patches: DomainPatchSet): DimensionId[] {
  const seen = new Set<DimensionId>();
  for (const patch of patches) {
    if (patch.kind === "dimensionAdd") seen.add(patch.dimension.id);
    else if (patch.kind === "dimensionRemove" || patch.kind === "dimensionReplace")
      seen.add(patch.dimensionId);
  }
  return [...seen];
}

export function sketchIdSignature(state: SketchState): string {
  return JSON.stringify({
    e: state.entities.map((entity) => entity.id),
    p: state.points.map((point) => point.id),
    c: state.constraints.map((constraint) => constraint.id),
    d: state.dimensions.map((dimension) => dimension.id),
    r: state.regions.map((region) => region.id),
    ...(state.annotations?.length
      ? { a: state.annotations.map((annotation) => annotation.id) }
      : {}),
    ...(state.strokes?.length ? { s: state.strokes.map((stroke) => stroke.id) } : {}),
  });
}
