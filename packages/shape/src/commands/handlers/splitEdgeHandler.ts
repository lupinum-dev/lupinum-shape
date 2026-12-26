import { mapRegionArea, regionSeedEntityIds } from "../../model/region";
import { splitCubicBezier } from "../../geometry/bezierLineIntersections";
import { distance } from "../../geometry/vector";
import {
  modelMinimumIntentionalFeature,
  modelParameterTolerance,
  modelPointsCoincide,
} from "../../geometry/numericPolicy";
import { isEntityLocked, type SketchEntity } from "../../model/entity";
import type { ShapeDocument } from "../../model/shapeDocument";
import { getEntity, getPoint } from "../../model/sketch";
import { applyPatchSet } from "../../transactions/patchApplier";
import type { DomainPatch } from "../../transactions/domainPatch";
import type { CommandHandlerOutcome, CommandPayload } from "../commandHandler";
import { rejectedCommandOutcome } from "../commandHandler";
import type { IdSequencer } from "../idSequencer";
import { EditBlockedByLockDiagnostic } from "../lockDiagnostics";
import { resolveEntity } from "../../model/resolveEntity";
import { pointAtAngle } from "../../geometry/transforms";
import { repairCurveSplitConstraints } from "./splitEdgeConstraintRepairs";
import { prepareLineReplacementConstraintRepairs } from "./lineReplacementConstraintRepairs";
import { sketchChanged } from "./outcomes";

export type SplitEdgePayload = CommandPayload<"splitEdge">;

export function applySplitEdge(
  document: ShapeDocument,
  payload: SplitEdgePayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const source = getEntity(document.sketch, payload.entityId);
  if (!source) return rejectedCommandOutcome(`Entity ${payload.entityId} not found`);
  if (source.kind === "ellipse")
    return rejectedCommandOutcome("Split needs an edge with two ends; a full circle has none");
  if (isEntityLocked(source)) {
    const message = "Locked edge cannot be split";
    const diagnostic = Object.assign(
      new EditBlockedByLockDiagnostic({ entityId: source.id, message }),
      { code: "edit.blocked_by_lock" as const, severity: "error" as const },
    );
    return { diagnostics: [diagnostic], message, ok: false, patches: [] };
  }
  if (!Number.isFinite(payload.parameter)) {
    return rejectedCommandOutcome("Split parameter must be finite");
  }
  if (source.kind === "circle") {
    return splitCircle(document, source, payload, sequencer);
  }
  if (
    payload.parameter <= modelParameterTolerance ||
    payload.parameter >= 1 - modelParameterTolerance
  ) {
    return rejectedCommandOutcome("Split parameter must be strictly inside the edge");
  }

  const start = getPoint(document.sketch, source.startPointId);
  const end = getPoint(document.sketch, source.endPointId);
  if (!start || !end) return rejectedCommandOutcome("Edge endpoint is missing");
  if (source.kind === "line" && distance(start, end) < modelMinimumIntentionalFeature) {
    return rejectedCommandOutcome("Line is below the supported minimum feature");
  }
  const resolved = resolveEntity(document.sketch, source);
  const t = payload.parameter;
  const lerp = (a: { x: number; y: number }, b: { x: number; y: number }) => ({
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  });
  const halves = resolved.kind === "bezier" ? splitCubicBezier(resolved, t) : undefined;
  const position =
    resolved.kind === "arc"
      ? pointAtAngle(
          resolved.center,
          resolved.radius,
          resolved.startAngle + (resolved.endAngle - resolved.startAngle) * t,
        )
      : (halves?.[0].end ?? lerp(start, end));
  const controlPolygonLength = (curve: NonNullable<typeof halves>[number]) =>
    distance(curve.start, curve.control1) +
    distance(curve.control1, curve.control2) +
    distance(curve.control2, curve.end);
  const lengths =
    resolved.kind === "arc"
      ? [
          resolved.radius * Math.abs(resolved.endAngle - resolved.startAngle) * t,
          resolved.radius * Math.abs(resolved.endAngle - resolved.startAngle) * (1 - t),
        ]
      : halves
        ? halves.map(controlPolygonLength)
        : [distance(start, position), distance(position, end)];
  if (lengths.some((length) => length < modelMinimumIntentionalFeature)) {
    return rejectedCommandOutcome(
      "Split would create a segment below the supported minimum feature",
    );
  }

  const existingSplitPoint = payload.splitPointId
    ? getPoint(document.sketch, payload.splitPointId)
    : undefined;
  if (payload.splitPointId && !existingSplitPoint) {
    return rejectedCommandOutcome(`Split point ${payload.splitPointId} not found`);
  }
  if (
    existingSplitPoint &&
    (existingSplitPoint.id === source.startPointId || existingSplitPoint.id === source.endPointId)
  ) {
    return rejectedCommandOutcome("Split point must not be an edge endpoint");
  }
  if (existingSplitPoint && !modelPointsCoincide(existingSplitPoint, position)) {
    return rejectedCommandOutcome("Existing split point is not on the requested edge parameter");
  }

  const constraintRepair =
    source.kind === "line"
      ? prepareLineReplacementConstraintRepairs(document, source, [
          { retainsEnd: false, retainsStart: true },
          { retainsEnd: true, retainsStart: false },
        ])
      : undefined;
  if (constraintRepair && !constraintRepair.ok)
    return rejectedCommandOutcome(constraintRepair.message);

  const splitPoint = existingSplitPoint ?? {
    id: sequencer.nextPointId(),
    x: position.x,
    y: position.y,
  };
  const prefixId = sequencer.nextEntityId();
  const suffixId = sequencer.nextEntityId();
  const controlPoints = halves
    ? [halves[0].control1, halves[0].control2, halves[1].control1, halves[1].control2].map(
        (position) => ({
          id: sequencer.nextPointId(),
          ...position,
        }),
      )
    : [];
  const prefix: SketchEntity =
    source.kind === "bezier"
      ? {
          ...source,
          id: prefixId,
          endPointId: splitPoint.id,
          control1PointId: controlPoints[0]!.id,
          control2PointId: controlPoints[1]!.id,
        }
      : { ...source, id: prefixId, endPointId: splitPoint.id };
  const { label: _label, ...unlabelledSource } = source;
  const suffix: SketchEntity =
    unlabelledSource.kind === "bezier"
      ? {
          ...unlabelledSource,
          id: suffixId,
          startPointId: splitPoint.id,
          control1PointId: controlPoints[2]!.id,
          control2PointId: controlPoints[3]!.id,
        }
      : { ...unlabelledSource, id: suffixId, startPointId: splitPoint.id };
  const curveRepair =
    source.kind !== "line"
      ? repairCurveSplitConstraints(document, source, prefixId, suffixId, sequencer)
      : { patches: [], diagnostics: [] };
  const constraintPatches =
    constraintRepair?.ok && prefix.kind === "line" && suffix.kind === "line"
      ? constraintRepair.materialize(
          [
            { entity: prefix, retainsEnd: false, retainsStart: true },
            { entity: suffix, retainsEnd: true, retainsStart: false },
          ],
          sequencer,
        )
      : curveRepair.patches;
  // Direction selects the same side of a branched face. Both halves retain
  // the original orientation; seed the half encountered first in that direction.
  const regionPatches: DomainPatch[] = document.sketch.regions
    .filter((region) => regionSeedEntityIds(region).includes(source.id))
    .map((region) => ({
      after: {
        ...region,
        ...mapRegionArea(region.area, (seed) => ({
          ...seed,
          entityId:
            seed.entityId === source.id
              ? seed.direction === "reverse"
                ? suffixId
                : prefixId
              : seed.entityId,
        })),
        outerSeedEntityId:
          region.outerSeedEntityId === source.id
            ? region.outerSeedDirection === "reverse"
              ? suffixId
              : prefixId
            : region.outerSeedEntityId,
        holeSeedEntityIds: region.holeSeedEntityIds
          .map((id) => (id === source.id ? prefixId : id))
          .sort(),
      },
      before: region,
      kind: "regionReplace",
      regionId: region.id,
    }));
  const sourceIndex = document.sketch.entities.indexOf(source);
  const patches: DomainPatch[] = [
    ...(existingSplitPoint ? [] : [{ kind: "pointAdd" as const, point: splitPoint }]),
    ...(existingSplitPoint && source.kind !== "line"
      ? [
          {
            kind: "pointReplace" as const,
            pointId: existingSplitPoint.id,
            before: existingSplitPoint,
            after: { ...existingSplitPoint, ...position },
          },
        ]
      : []),
    ...controlPoints.map((point): DomainPatch => ({ kind: "pointAdd", point })),
    ...regionPatches,
    ...(document.sketch.strokes ?? [])
      .filter((stroke) => stroke.seedEntityId === source.id)
      .map((stroke): DomainPatch => ({
        kind: "strokeReplace",
        strokeId: stroke.id,
        before: stroke,
        after: { ...stroke, seedEntityId: prefixId },
      })),
    { before: source, entityId: source.id, kind: "entityRemove" },
    { entity: prefix, kind: "entityAdd", position: sourceIndex },
    { entity: suffix, kind: "entityAdd", position: sourceIndex + 1 },
    ...constraintPatches,
  ];
  const nextSketch = applyPatchSet(document.sketch, patches);
  return {
    patches,
    nextDocument: { ...document, sketch: nextSketch },
    diagnostics: curveRepair.diagnostics,
    message: "Edge split",
    ok: true,
    selection: [
      { entityId: prefix.id, kind: "entity" },
      { entityId: suffix.id, kind: "entity" },
    ],
  };
}

function splitCircle(
  document: ShapeDocument,
  source: Extract<SketchEntity, { kind: "circle" }>,
  payload: SplitEdgePayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  if (payload.parameter < 0 || payload.parameter >= 1) {
    return rejectedCommandOutcome("Circle split parameter must be in [0, 1)");
  }
  const center = getPoint(document.sketch, source.centerPointId);
  if (!center) return rejectedCommandOutcome("Circle center is missing");
  if (Math.PI * source.radius < modelMinimumIntentionalFeature) {
    return rejectedCommandOutcome(
      "Split would create a segment below the supported minimum feature",
    );
  }
  // Model space has y down: p measures positive (clockwise) travel from +x,
  // at angle 2πp. Shared endpoints are unsupported full-turn arcs, so use
  // two positive semicircles with an ordinary antipodal point instead.
  const position = pointAtAngle(center, source.radius, 2 * Math.PI * payload.parameter);
  const existing = payload.splitPointId
    ? getPoint(document.sketch, payload.splitPointId)
    : undefined;
  if (payload.splitPointId && !existing) {
    return rejectedCommandOutcome(`Split point ${payload.splitPointId} not found`);
  }
  if (existing && !modelPointsCoincide(existing, position)) {
    return rejectedCommandOutcome("Existing split point is not on the requested edge parameter");
  }
  const splitPoint = existing ?? { id: sequencer.nextPointId(), ...position };
  const oppositePoint = {
    id: sequencer.nextPointId(),
    x: 2 * center.x - splitPoint.x,
    y: 2 * center.y - splitPoint.y,
  };
  const { radius: _radius, ...base } = source;
  const prefix: Extract<SketchEntity, { kind: "arc" }> = {
    ...base,
    id: sequencer.nextEntityId(),
    kind: "arc",
    startPointId: splitPoint.id,
    endPointId: oppositePoint.id,
    sweepDirection: "positive",
  };
  const { label: _label, ...unlabelled } = prefix;
  const suffix = {
    ...unlabelled,
    id: sequencer.nextEntityId(),
    startPointId: oppositePoint.id,
    endPointId: splitPoint.id,
  };
  const repair = repairCurveSplitConstraints(document, source, prefix.id, suffix.id, sequencer);
  const regionPatches: DomainPatch[] = document.sketch.regions
    .filter((region) => regionSeedEntityIds(region).includes(source.id))
    .map((region) => ({
      kind: "regionReplace",
      regionId: region.id,
      before: region,
      after: {
        ...region,
        ...mapRegionArea(region.area, (seed) => ({
          ...seed,
          entityId: seed.entityId === source.id ? prefix.id : seed.entityId,
        })),
        outerSeedEntityId:
          region.outerSeedEntityId === source.id ? prefix.id : region.outerSeedEntityId,
        holeSeedEntityIds: region.holeSeedEntityIds
          .map((id) => (id === source.id ? prefix.id : id))
          .sort(),
      },
    }));
  const sourceIndex = document.sketch.entities.indexOf(source);
  const patches: DomainPatch[] = [
    ...(existing ? [] : [{ kind: "pointAdd" as const, point: splitPoint }]),
    { kind: "pointAdd", point: oppositePoint },
    ...regionPatches,
    { kind: "entityRemove", entityId: source.id, before: source },
    { kind: "entityAdd", entity: prefix, position: sourceIndex },
    { kind: "entityAdd", entity: suffix, position: sourceIndex + 1 },
    ...repair.patches,
  ];
  return sketchChanged(document, patches, "Edge split", {
    diagnostics: repair.diagnostics,
    selection: [
      { kind: "entity", entityId: prefix.id },
      { kind: "entity", entityId: suffix.id },
    ],
  });
}
