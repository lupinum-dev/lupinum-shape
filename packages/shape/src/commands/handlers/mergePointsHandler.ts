import { modelPointsCoincide } from "../../geometry/numericPolicy";
import type { PointConstraintTarget, SketchConstraint } from "../../model/constraint";
import { entityPointIds, type SketchEntity } from "../../model/entity";
import type { PointId } from "../../model/ids";
import { getPoint, isPointLocked } from "../../model/sketch";
import type { ShapeDocument } from "../../model/shapeDocument";
import type { DomainPatch } from "../../transactions/domainPatch";
import {
  rejectedCommandOutcome,
  type CommandHandlerOutcome,
  type CommandPayload,
} from "../commandHandler";
import type { DomainDiagnostic } from "../domainDiagnostic";
import { sketchChanged } from "./outcomes";

export function applyMergePoints(
  document: ShapeDocument,
  payload: CommandPayload<"mergePoints">,
): CommandHandlerOutcome {
  const { keep, remove } = payload;
  const keptPoint = getPoint(document.sketch, keep);
  const removedPoint = getPoint(document.sketch, remove);
  if (!keptPoint || !removedPoint) return rejectedCommandOutcome("Merge points must exist");
  if (keep === remove) return rejectedCommandOutcome("Merge requires two different points");
  if (isPointLocked(document.sketch, keep) || isPointLocked(document.sketch, remove)) {
    return rejectedCommandOutcome("Locked points cannot be merged");
  }
  if (!modelPointsCoincide(keptPoint, removedPoint)) {
    return rejectedCommandOutcome("Merge points must coincide");
  }

  const replace = (id: PointId) => (id === remove ? keep : id);
  const patches: DomainPatch[] = [];
  const diagnostics: DomainDiagnostic[] = [];
  for (const before of document.sketch.entities) {
    if (!entityPointIds(before).includes(remove)) continue;
    const after = replaceEntityPoints(before, replace);
    if (after.kind === "line" && after.startPointId === after.endPointId) {
      return rejectedCommandOutcome("Merging would collapse a line");
    }
    patches.push({ kind: "entityReplace", entityId: before.id, before, after });
  }

  const replaceTarget = (target: PointConstraintTarget): PointConstraintTarget => ({
    ...target,
    pointId: replace(target.pointId),
  });
  for (const before of document.sketch.constraints) {
    switch (before.type) {
      case "pointLineDistance": {
        if (before.targets[0].pointId !== remove) continue;
        patches.push({
          kind: "constraintReplace",
          constraintId: before.id,
          before,
          after: { ...before, targets: [replaceTarget(before.targets[0]), before.targets[1]] },
        });
        break;
      }
      case "rotational": {
        if (!before.points.includes(remove) && before.center !== remove) continue;
        const points: [PointId, PointId] = [replace(before.points[0]), replace(before.points[1])];
        const center = replace(before.center);
        if (new Set([...points, center]).size !== 3)
          return rejectedCommandOutcome("Merging would collapse rotational constraint points");
        patches.push({
          kind: "constraintReplace",
          constraintId: before.id,
          before,
          after: { ...before, points, center },
        });
        break;
      }
      case "symmetric": {
        if (!before.points.includes(remove)) continue;
        const points: [PointId, PointId] = [replace(before.points[0]), replace(before.points[1])];
        if (points[0] === points[1])
          return rejectedCommandOutcome("Merging would collapse a symmetric point pair");
        patches.push({
          kind: "constraintReplace",
          constraintId: before.id,
          before,
          after: { ...before, points },
        });
        break;
      }
      case "alignHorizontal":
      case "alignVertical":
      case "coincident":
      case "distance":
      case "horizontalDistance":
      case "verticalDistance": {
        if (!before.targets.some((target) => target.pointId === remove)) continue;
        const after: SketchConstraint = {
          ...before,
          targets: [replaceTarget(before.targets[0]), replaceTarget(before.targets[1])],
        };
        if (after.targets[0].pointId === after.targets[1].pointId) {
          for (const dimension of document.sketch.dimensions) {
            if (dimension.constraintId !== before.id) continue;
            patches.push({ kind: "dimensionRemove", dimensionId: dimension.id, before: dimension });
            diagnostics.push({
              code: "merge.dimension-omitted",
              severity: "warning",
              dimensionId: dimension.id,
              message: `Dimension ${dimension.id} removed because merging makes its targets identical`,
            });
          }
          patches.push({ kind: "constraintRemove", constraintId: before.id, before });
          diagnostics.push({
            code: "merge.constraint-omitted",
            severity: "warning",
            constraintId: before.id,
            message: `Constraint ${before.id} removed because merging makes its targets identical`,
          });
        } else {
          patches.push({ kind: "constraintReplace", constraintId: before.id, before, after });
        }
      }
    }
  }
  if (removedPoint.corner && !keptPoint.corner) {
    patches.push({
      kind: "pointReplace",
      pointId: keep,
      before: keptPoint,
      after: { ...keptPoint, corner: removedPoint.corner },
    });
  }
  for (const before of document.sketch.annotations ?? []) {
    if (before.target === remove)
      patches.push({
        kind: "annotationReplace",
        annotationId: before.id,
        before,
        after: { ...before, target: keep },
      });
  }
  patches.push({ kind: "pointRemove", pointId: remove, before: removedPoint });
  return sketchChanged(document, patches, "Points merged", {
    diagnostics,
    selection: [{ kind: "point", pointId: keep }],
  });
}

function replaceEntityPoints(
  entity: SketchEntity,
  replace: (id: PointId) => PointId,
): SketchEntity {
  switch (entity.kind) {
    case "circle":
    case "ellipse":
      return { ...entity, centerPointId: replace(entity.centerPointId) };
    case "line":
      return {
        ...entity,
        startPointId: replace(entity.startPointId),
        endPointId: replace(entity.endPointId),
      };
    case "arc":
      return {
        ...entity,
        centerPointId: replace(entity.centerPointId),
        startPointId: replace(entity.startPointId),
        endPointId: replace(entity.endPointId),
      };
    case "bezier":
      return {
        ...entity,
        startPointId: replace(entity.startPointId),
        endPointId: replace(entity.endPointId),
        control1PointId: replace(entity.control1PointId),
        control2PointId: replace(entity.control2PointId),
      };
  }
}
