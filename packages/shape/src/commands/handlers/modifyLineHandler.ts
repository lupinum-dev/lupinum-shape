import { constraintTargets } from "../../model/constraint";
import { entityPointIds, isEntityLocked, type LineEntity } from "../../model/entity";
import type { PointId } from "../../model/ids";
import type { SketchPointRecord } from "../../model/point";
import type { ShapeDocument } from "../../model/shapeDocument";
import { getEntity, getPoint } from "../../model/sketch";
import { getResolvedEntity, resolveEntities } from "../../model/resolveEntity";
import { rebuildRegions } from "../../geometry/regions";
import {
  planLineModification,
  type LineModificationPlan,
} from "../../geometry/lineModificationPlanner";
import { distance } from "../../geometry/vector";
import { modelMinimumIntentionalFeature } from "../../geometry/numericPolicy";
import { applyPatchSet } from "../../transactions/patchApplier";
import type { DomainPatch } from "../../transactions/domainPatch";
import type { CommandHandlerOutcome, CommandPayload } from "../commandHandler";
import { rejectedCommandOutcome } from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import { EditBlockedByLockDiagnostic } from "../lockDiagnostics";
import { prepareLineReplacementConstraintRepairs } from "./lineReplacementConstraintRepairs";

export type ModifyLinePayload = CommandPayload<"modifyLine">;

export function applyModifyLine(
  document: ShapeDocument,
  payload: ModifyLinePayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const source = getEntity(document.sketch, payload.targetEntityId);
  if (!source) return rejectedCommandOutcome(`Entity ${payload.targetEntityId} not found`);
  if (source.kind !== "line") return rejectedCommandOutcome("Modification target must be a Line");
  if (isEntityLocked(source)) return lockedOutcome(source);

  const resolved = getResolvedEntity(document.sketch, source.id);
  if (!resolved || resolved.kind !== "line") {
    return rejectedCommandOutcome("Modification target endpoints are missing");
  }
  if (distance(resolved.start, resolved.end) < modelMinimumIntentionalFeature) {
    return rejectedCommandOutcome("Modification target is below the supported minimum feature");
  }
  const region = rebuildRegions(document.sketch).regions.find(({ entityIds }) =>
    entityIds.includes(source.id),
  );
  if (region) {
    return rejectedCommandOutcome(
      `Line ${source.id} belongs to Region ${region.id}; delete the Region before modifying its boundary`,
    );
  }
  const boundaries = resolveEntities(document.sketch).filter(
    (entity) => entity.id !== source.id && entity.hidden !== true,
  );
  const planned = planLineModification(
    resolved,
    boundaries,
    payload.operation,
    payload.pickParameter,
  );
  if (planned.kind === "rejected") return rejectedCommandOutcome(planned.message);
  return materializeModification(document, source, resolved, planned.plan, sequencer);
}

function materializeModification(
  document: ShapeDocument,
  source: LineEntity,
  resolved: Extract<ReturnType<typeof getResolvedEntity>, { readonly kind: "line" }>,
  plan: LineModificationPlan,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const ranges =
    plan.kind === "trim"
      ? plan.retainedRanges
      : plan.endpoint === "start"
        ? ([[plan.candidate.targetParameter, 1]] as const)
        : ([[0, plan.candidate.targetParameter]] as const);
  const survivorIntents = ranges.map(([start, end]) => ({
    retainsEnd: end === 1,
    retainsStart: start === 0,
  }));
  const constraintRepair = prepareLineReplacementConstraintRepairs(
    document,
    source,
    survivorIntents,
  );
  if (!constraintRepair.ok) return rejectedCommandOutcome(constraintRepair.message);
  const endpointIssue = orphanedEndpointIntentIssue(document, source, survivorIntents);
  if (endpointIssue) return rejectedCommandOutcome(endpointIssue);
  const createdPoints = new Map<number, SketchPointRecord>();
  const pointAt = (parameter: number): PointId => {
    if (parameter === 0) return source.startPointId;
    if (parameter === 1) return source.endPointId;
    const existing = createdPoints.get(parameter);
    if (existing) return existing.id;
    const point = {
      id: sequencer.nextPointId(),
      x: resolved.start.x + (resolved.end.x - resolved.start.x) * parameter,
      y: resolved.start.y + (resolved.end.y - resolved.start.y) * parameter,
    };
    createdPoints.set(parameter, point);
    return point.id;
  };
  const survivors = ranges.map(([start, end], index): LineEntity => {
    const { label: _label, ...unlabelled } = source;
    return {
      ...(index === 0 ? source : unlabelled),
      endPointId: pointAt(end),
      id: sequencer.nextEntityId(),
      startPointId: pointAt(start),
    };
  });
  for (const survivor of survivors) {
    const start =
      createdPoint(createdPoints, survivor.startPointId) ??
      getPoint(document.sketch, survivor.startPointId);
    const end =
      createdPoint(createdPoints, survivor.endPointId) ??
      getPoint(document.sketch, survivor.endPointId);
    if (!start || !end || distance(start, end) < modelMinimumIntentionalFeature) {
      return rejectedCommandOutcome(
        `${plan.kind === "trim" ? "Trim" : "Extend"} would create a Line below the supported minimum feature`,
      );
    }
  }

  const retainedPointIds = new Set(
    [...document.sketch.entities.filter((entity) => entity.id !== source.id), ...survivors].flatMap(
      entityPointIds,
    ),
  );
  const orphanedPoints = [source.startPointId, source.endPointId].flatMap((pointId) => {
    if (retainedPointIds.has(pointId)) return [];
    const point = getPoint(document.sketch, pointId);
    return point ? [point] : [];
  });
  const sourceIndex = document.sketch.entities.indexOf(source);
  const constraintPatches = constraintRepair.materialize(
    survivors.map((entity, index) => ({ ...survivorIntents[index]!, entity })),
    sequencer,
  );
  const patches: DomainPatch[] = [
    ...Array.from(createdPoints.values(), (point) => ({ kind: "pointAdd" as const, point })),
    { before: source, entityId: source.id, kind: "entityRemove" },
    ...survivors.map((entity, index) => ({
      entity,
      kind: "entityAdd" as const,
      position: sourceIndex + index,
    })),
    ...constraintPatches,
    ...orphanedPoints.map((point) => ({
      before: point,
      kind: "pointRemove" as const,
      pointId: point.id,
    })),
  ];
  const nextSketch = applyPatchSet(document.sketch, patches);
  return {
    diagnostics: [],
    message: plan.kind === "trim" ? "Line trimmed" : "Line extended",
    nextDocument: { ...document, sketch: nextSketch },
    ok: true,
    patches,
    selection: survivors.map((entity) => ({ entityId: entity.id, kind: "entity" })),
  };
}

function orphanedEndpointIntentIssue(
  document: ShapeDocument,
  source: LineEntity,
  survivorIntents: readonly { readonly retainsEnd: boolean; readonly retainsStart: boolean }[],
): string | null {
  const retainedByOtherEntities = new Set(
    document.sketch.entities.filter((entity) => entity.id !== source.id).flatMap(entityPointIds),
  );
  const orphanedPointIds = new Set<PointId>();
  if (
    !survivorIntents.some(({ retainsStart }) => retainsStart) &&
    !retainedByOtherEntities.has(source.startPointId)
  ) {
    orphanedPointIds.add(source.startPointId);
  }
  if (
    !survivorIntents.some(({ retainsEnd }) => retainsEnd) &&
    !retainedByOtherEntities.has(source.endPointId)
  ) {
    orphanedPointIds.add(source.endPointId);
  }
  for (const constraint of document.sketch.constraints) {
    if (
      constraintTargets(constraint).some(
        (target) => target.kind === "point" && orphanedPointIds.has(target.pointId),
      )
    ) {
      return `Constraint ${constraint.id} targets an endpoint removed by the modification`;
    }
  }
  return null;
}

function createdPoint(
  points: ReadonlyMap<number, SketchPointRecord>,
  pointId: PointId,
): SketchPointRecord | undefined {
  return [...points.values()].find((point) => point.id === pointId);
}

function lockedOutcome(source: LineEntity): CommandHandlerOutcome {
  const message = "Locked Line cannot be modified";
  const diagnostic = Object.assign(
    new EditBlockedByLockDiagnostic({ entityId: source.id, message }),
    { code: "edit.blocked_by_lock" as const, severity: "error" as const },
  );
  return { diagnostics: [diagnostic], message, ok: false, patches: [] };
}
