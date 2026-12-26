import {
  applyCreateAnnotation,
  applySetAnnotation,
  applyDeleteAnnotation,
} from "./handlers/annotationHandlers";
import type { CommandHandlerOutcome, CoreCommand } from "./commandHandler";
import type { IdSequencer } from "./idSequencer";
import { applyMoveSelection } from "./handlers/moveSelectionHandler";
import { applyRotateEntities } from "./handlers/rotateEntitiesHandler";
import { applyScaleEntities } from "./handlers/scaleEntitiesHandler";
import { applyEditDimension } from "./handlers/editDimensionHandler";
import { applySetDimensionParameter } from "./handlers/setDimensionParameterHandler";
import { applySetCorners } from "./handlers/setCornersHandler";
import { applySetParameter } from "./handlers/setParameterHandler";
import { applyEqualRadiusConstraint } from "./handlers/applyEqualRadiusConstraintHandler";
import {
  applyLineAxisConstraint,
  applyLineAxisConstraints,
} from "./handlers/applyLineAxisConstraintHandler";
import { applyLineRelationConstraint } from "./handlers/applyLineRelationConstraintHandler";
import { applyEqualLineConstraint } from "./handlers/applyEqualLineConstraintHandler";
import { applyCoincidentConstraint } from "./handlers/applyCoincidentConstraintHandler";
import { applyConcentricConstraint } from "./handlers/applyConcentricConstraintHandler";
import { applyContinuityConstraint } from "./handlers/applyContinuityConstraintHandler";
import { applyCreateLine } from "./handlers/createLineHandler";
import { applyCreateCircle } from "./handlers/createCircleHandler";
import { applyCreateGoldenLayout } from "./handlers/createGoldenLayoutHandler";
import { applyCreateRectangle } from "./handlers/createRectangleHandler";
import { applySplitEdge } from "./handlers/splitEdgeHandler";
import { applyMergePoints } from "./handlers/mergePointsHandler";
import { applyReplaceCurve } from "./handlers/replaceCurveHandler";
import { applyJoinEndpoints } from "./handlers/joinEndpointsHandler";
import { applyOffsetContour } from "./handlers/offsetContourHandler";
import { applyModifyLine } from "./handlers/modifyLineHandler";
import { applyCreateStroke, applySetStroke, applyDeleteStroke } from "./handlers/strokeHandlers";
import {
  applyCreateRegion,
  applyDeleteRegion,
  applySetRegionIntent,
} from "./handlers/regionHandlers";
import { applyCreateArc, applyCreateBezier } from "./handlers/createArcBezierHandlers";
import {
  applySetEntityConstruction,
  applySetEntityLabel,
  applySetPointLocked,
} from "./handlers/entityMetadataHandlers";
import { applyDeleteSelection } from "./handlers/deleteSelectionHandler";
import {
  applyAddGeometricConstraints,
  type AddGeometricConstraintsPayload,
} from "./handlers/addGeometricConstraintsHandler";
import { applyCopyEntities } from "./handlers/copyEntitiesHandler";
import { applySymmetricConstraint } from "./handlers/applySymmetricConstraintHandler";
import { applyMirrorEntities } from "./handlers/mirrorEntitiesHandler";
import {
  applySetPresentation,
  applySetDimensionSheet,
  applyRenameDocument,
  applyReplaceDocument,
} from "./handlers/documentCommandHandlers";
import { applyAddDimensions } from "./handlers/addDimensionsHandler";
import type { ShapeDocument } from "../model/shapeDocument";
import type { EntityId, PointId } from "../model/ids";
import {
  applyAddAngleDimension,
  applyAddLineDimensions,
  applyAddLinearDimension,
  applyAddRadialDimension,
} from "./handlers/dimensionMeasurementHandlers";

type CommandOf<T extends CoreCommand["type"]> = Extract<CoreCommand, { readonly type: T }>;

export type CoreCommandApplier = (
  document: ShapeDocument,
  command: CoreCommand,
  sequencer: IdSequencer,
) => CommandHandlerOutcome;

export function applyCoreCommand(
  document: ShapeDocument,
  command: CoreCommand,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  switch (command.type) {
    case "createLine":
      return applyCreateLine(document, command.payload, sequencer);
    case "createCircle":
      return applyCreateCircle(document, command.payload, sequencer);
    case "createRectangle":
      return applyCreateRectangle(document, command.payload, sequencer);
    case "createGoldenLayout":
      return applyCreateGoldenLayout(document, command.payload, sequencer);
    case "splitEdge":
      return applySplitEdge(document, command.payload, sequencer);
    case "mergePoints":
      return applyMergePoints(document, command.payload);
    case "joinEndpoints":
      return applyJoinEndpoints(document, command.payload);
    case "offsetContour":
      return applyOffsetContour(document, command.payload, sequencer);
    case "modifyLine":
      return applyModifyLine(document, command.payload, sequencer);
    case "createAnnotation":
      return applyCreateAnnotation(document, command.payload, sequencer);
    case "setAnnotation":
      return applySetAnnotation(document, command.payload);
    case "deleteAnnotation":
      return applyDeleteAnnotation(document, command.payload);
    case "createStroke":
      return applyCreateStroke(document, command.payload, sequencer);
    case "setStroke":
      return applySetStroke(document, command.payload);
    case "deleteStroke":
      return applyDeleteStroke(document, command.payload);
    case "createRegion":
      return applyCreateRegion(document, command.payload, sequencer);
    case "setRegionIntent":
      return applySetRegionIntent(document, command.payload);
    case "deleteRegion":
      return applyDeleteRegion(document, command.payload);
    case "createArc":
      return applyCreateArc(document, command.payload, sequencer);
    case "createBezier":
      return applyCreateBezier(document, command.payload, sequencer);
    case "replaceCurve":
      return applyReplaceCurve(document, command.payload, sequencer);
    case "moveSelection":
      return applyMoveSelection(document, command.payload);
    case "rotateEntities":
      return applyRotateEntities(document, command.payload);
    case "scaleEntities":
      return applyScaleEntities(document, command.payload);
    case "editDimension":
      return applyEditDimension(document, command.payload);
    case "setDimensionParameter":
      return applySetDimensionParameter(document, command.payload);
    case "setParameter":
      return applySetParameter(document, command.payload);
    case "setCorners":
      return applySetCorners(document, command.payload);
    case "addGeometricConstraints":
      return applyAddGeometricConstraints(document, command.payload, sequencer);
    case "applyCoincidentConstraint":
      return applyCoincidentConstraint(document, command.payload, sequencer);
    case "applyConcentricConstraint":
      return applyConcentricConstraint(document, command.payload, sequencer);
    case "applyContinuityConstraint":
      return applyContinuityConstraint(document, command.payload, sequencer);
    case "applyEqualLineConstraint":
      return applyEqualLineConstraint(document, command.payload, sequencer);
    case "applyEqualRadiusConstraint":
      return applyEqualRadiusConstraint(document, command.payload, sequencer);
    case "applyFixedConstraint":
      return applyAddGeometricConstraints(
        document,
        toApplyFixedConstraintPayload(command.payload),
        sequencer,
      );
    case "applyLineAxisConstraint":
      return applyLineAxisConstraint(document, command.payload, sequencer);
    case "applyLineAxisConstraints":
      return applyLineAxisConstraints(document, command.payload, sequencer);
    case "applyLineRelationConstraint":
      return applyLineRelationConstraint(document, command.payload, sequencer);
    case "addAngleDimension":
      return applyAddAngleDimension(document, command.payload, sequencer);
    case "addDimensions":
      return applyAddDimensions(document, command.payload);
    case "addLineDimensions":
      return applyAddLineDimensions(document, command.payload, sequencer);
    case "addLinearDimension":
      return applyAddLinearDimension(document, command.payload, sequencer);
    case "addRadialDimension":
      return applyAddRadialDimension(document, command.payload, sequencer);
    case "renameEntity":
      return applySetEntityLabel(document, command.payload);
    case "setEntityConstruction":
      return applyEntityBatch(document, command.payload.entityIds, (nextDocument, entityId) =>
        applySetEntityConstruction(nextDocument, {
          construction: command.payload.construction,
          entityId,
        }),
      );
    case "setPointLocked":
      return applyPointBatch(document, command.payload.pointIds, (nextDocument, pointId) =>
        applySetPointLocked(nextDocument, { locked: command.payload.locked, pointId }),
      );
    case "deleteSelection":
      return applyDeleteSelection(document, command.payload);
    case "copyEntities":
      return applyCopyEntities(document, command.payload, sequencer);
    case "applySymmetricConstraint":
      return applySymmetricConstraint(document, command.payload, sequencer);
    case "mirrorEntities":
      return applyMirrorEntities(document, command.payload, sequencer);
    case "setPresentation":
      return applySetPresentation(document, command.payload);
    case "setDimensionSheet":
      return applySetDimensionSheet(document, command.payload);
    case "renameDocument":
      return applyRenameDocument(document, command.payload);
    case "replaceDocument":
      return applyReplaceDocument(document, command.payload);
  }
}

function toApplyFixedConstraintPayload(
  payload: CommandOf<"applyFixedConstraint">["payload"],
): AddGeometricConstraintsPayload {
  return {
    additions: payload.entityIds.map((entityId) => ({
      targets: [{ kind: "entity", entityId: entityId }],
      type: "fixed",
    })),
    message:
      payload.entityIds.length === 1 ? "Fixed constraint applied" : "Fixed constraints applied",
  };
}

function applyEntityBatch(
  document: ShapeDocument,
  entityIds: readonly EntityId[],
  applyOne: (document: ShapeDocument, entityId: EntityId) => CommandHandlerOutcome,
): CommandHandlerOutcome {
  if (entityIds.length === 0) {
    return batchRejected("No entities selected");
  }

  let workingDocument = document;
  const outcomes: CommandHandlerOutcome[] = [];
  for (const entityId of entityIds) {
    const outcome = applyOne(workingDocument, entityId);
    if (!outcome.ok) {
      return outcome;
    }
    outcomes.push(outcome);
    workingDocument = outcome.nextDocument;
  }

  return combineBatch(document, workingDocument, outcomes);
}

function applyPointBatch(
  document: ShapeDocument,
  pointIds: readonly PointId[],
  applyOne: (document: ShapeDocument, pointId: PointId) => CommandHandlerOutcome,
): CommandHandlerOutcome {
  if (pointIds.length === 0) {
    return batchRejected("No points selected");
  }

  let workingDocument = document;
  const outcomes: CommandHandlerOutcome[] = [];
  for (const pointId of pointIds) {
    const outcome = applyOne(workingDocument, pointId);
    if (!outcome.ok) {
      return outcome;
    }
    outcomes.push(outcome);
    workingDocument = outcome.nextDocument;
  }

  return combineBatch(document, workingDocument, outcomes);
}

function combineBatch(
  before: ShapeDocument,
  after: ShapeDocument,
  outcomes: readonly CommandHandlerOutcome[],
): CommandHandlerOutcome {
  const committed = outcomes.filter(
    (outcome) => outcome.patches.length > 0 || (outcome.documentPatches?.length ?? 0) > 0,
  );
  if (committed.length === 0) {
    return {
      patches: [],
      nextDocument: before,
      diagnostics: [],
      ok: true,
      message: "No change",
    };
  }

  return {
    patches: committed.flatMap((outcome) => outcome.patches),
    documentPatches: committed.flatMap((outcome) => outcome.documentPatches ?? []),
    nextDocument: after,
    diagnostics: committed.flatMap((outcome) => outcome.diagnostics),
    ok: true,
    message: combinedBatchMessage(committed),
  };
}

function combinedBatchMessage(committed: readonly CommandHandlerOutcome[]) {
  if (committed.length === 1) return committed[0].message;
  const firstMessage = committed[0]?.message;
  return firstMessage && committed.every((outcome) => outcome.message === firstMessage)
    ? firstMessage
    : "Entities updated";
}

function batchRejected(message: string): CommandHandlerOutcome {
  return {
    patches: [],
    diagnostics: [],
    ok: false,
    message,
  };
}
