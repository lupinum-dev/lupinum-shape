import type { ResolvedSketchEntity } from "../model/entity";
import type { EntityId } from "../model/ids";
import type { SketchPoint } from "../model/point";
import type { DerivedContour } from "./connectivity";
import { resolvedArcSpan } from "./arcSweep";
import { modelCoordinateTolerance } from "./numericPolicy";
import { midpoint } from "./vector";

export type ApproximationSegment = {
  readonly curve?:
    | {
        readonly kind: "bezier";
        readonly points: readonly [SketchPoint, SketchPoint, SketchPoint, SketchPoint];
      }
    | {
        readonly kind: "arc";
        readonly center: SketchPoint;
        readonly radius: number;
        readonly startAngle: number;
        readonly endAngle: number;
      };
  readonly edgeIndex: number;
  readonly end: SketchPoint;
  readonly maxDeviation: number;
  readonly sourceEntityId: EntityId;
  readonly start: SketchPoint;
  readonly t0: number;
  readonly t1: number;
};

export type ClosedContourApproximation = {
  readonly areaErrorBound: number;
  readonly maxDeviation: number;
  readonly perimeter: number;
  readonly segments: readonly ApproximationSegment[];
  readonly signedArea: number;
  readonly tolerance: number;
  readonly vertices: readonly SketchPoint[];
};

export type ContourApproximationResult =
  | { readonly ok: true; readonly value: ClosedContourApproximation }
  | { readonly ok: false; readonly reason: string };

const maximumCurveSubdivisionDepth = 12;
const regionApproximationRelativeError = 1e-4;

/**
 * Builds a deterministic, derived polyline used only for conservative Region
 * classification. Durable topology and exact SVG geometry remain canonical.
 */
export function approximateClosedContour(
  contour: DerivedContour,
  entityById: ReadonlyMap<EntityId, ResolvedSketchEntity>,
): ContourApproximationResult {
  const sourcePoints = contour.entityIds.flatMap((id) => entityPoints(entityById.get(id)));
  const featureScale = coordinateSpan(sourcePoints);
  const tolerance = Math.max(
    modelCoordinateTolerance(sourcePoints, featureScale) * 8,
    featureScale * regionApproximationRelativeError,
  );
  const segments: ApproximationSegment[] = [];

  if (contour.kind === "intrinsic") {
    const entity = entityById.get(contour.entityIds[0]);
    if (!entity || entity.kind !== "circle")
      return { ok: false, reason: "Intrinsic contour is not a Circle" };
    if (!Number.isFinite(entity.radius) || entity.radius <= tolerance)
      return { ok: false, reason: "Circle contour has zero area" };
    const count = arcSegmentCount(2 * Math.PI, entity.radius, tolerance);
    for (let index = 0; index < count; index += 1) {
      const t0 = index / count;
      const t1 = (index + 1) / count;
      segments.push({
        curve: {
          kind: "arc",
          center: entity.center,
          radius: entity.radius,
          startAngle: t0 * 2 * Math.PI,
          endAngle: t1 * 2 * Math.PI,
        },
        edgeIndex: 0,
        end: circlePoint(entity.center, entity.radius, t1 * 2 * Math.PI),
        maxDeviation: arcSagitta(entity.radius, (2 * Math.PI) / count),
        sourceEntityId: entity.id,
        start: circlePoint(entity.center, entity.radius, t0 * 2 * Math.PI),
        t0,
        t1,
      });
    }
    return finishApproximation(segments, tolerance);
  }

  for (const [edgeIndex, edge] of contour.edges.entries()) {
    const entity = entityById.get(edge.entityId);
    if (!entity || entity.kind === "circle" || entity.kind === "ellipse")
      return { ok: false, reason: `Contour edge ${edge.entityId} is not a path entity` };
    const forward = edge.direction === "forward";
    if (entity.kind === "line") {
      segments.push({
        edgeIndex,
        end: forward ? entity.end : entity.start,
        maxDeviation: 0,
        sourceEntityId: entity.id,
        start: forward ? entity.start : entity.end,
        t0: 0,
        t1: 1,
      });
      continue;
    }
    if (entity.kind === "arc") {
      const span = resolvedArcSpan(entity);
      if (!Number.isFinite(span) || span === 0 || !Number.isFinite(entity.radius))
        return { ok: false, reason: `Arc ${entity.id} has an invalid sweep` };
      const count = arcSegmentCount(span, entity.radius, tolerance);
      for (let index = 0; index < count; index += 1) {
        const t0 = index / count;
        const t1 = (index + 1) / count;
        const directedT0 = forward ? t0 : 1 - t0;
        const directedT1 = forward ? t1 : 1 - t1;
        segments.push({
          curve: {
            kind: "arc",
            center: entity.center,
            radius: entity.radius,
            startAngle:
              entity.startAngle +
              (entity.sweepDirection === "positive" ? 1 : -1) * span * directedT0,
            endAngle:
              entity.startAngle +
              (entity.sweepDirection === "positive" ? 1 : -1) * span * directedT1,
          },
          edgeIndex,
          end: arcPoint(entity, directedT1),
          maxDeviation: arcSagitta(entity.radius, span / count),
          sourceEntityId: entity.id,
          start: arcPoint(entity, directedT0),
          t0,
          t1,
        });
      }
      continue;
    }
    const points: readonly [SketchPoint, SketchPoint, SketchPoint, SketchPoint] = forward
      ? [entity.start, entity.control1, entity.control2, entity.end]
      : [entity.end, entity.control2, entity.control1, entity.start];
    const result = approximateBezier(points, edgeIndex, entity.id, tolerance);
    if (!result.ok) return result;
    segments.push(...result.segments);
  }
  return finishApproximation(segments, tolerance);
}

function approximateBezier(
  points: readonly [SketchPoint, SketchPoint, SketchPoint, SketchPoint],
  edgeIndex: number,
  sourceEntityId: EntityId,
  tolerance: number,
):
  | { readonly ok: true; readonly segments: readonly ApproximationSegment[] }
  | { readonly ok: false; readonly reason: string } {
  const segments: ApproximationSegment[] = [];
  const visit = (
    curve: readonly [SketchPoint, SketchPoint, SketchPoint, SketchPoint],
    t0: number,
    t1: number,
    depth: number,
  ): boolean => {
    const deviation = cubicFlatness(curve);
    if (deviation <= tolerance) {
      segments.push({
        curve: { kind: "bezier", points: curve },
        edgeIndex,
        end: curve[3],
        maxDeviation: deviation,
        sourceEntityId,
        start: curve[0],
        t0,
        t1,
      });
      return true;
    }
    if (depth >= maximumCurveSubdivisionDepth) return false;
    const [left, right] = splitCubic(curve);
    const middle = (t0 + t1) / 2;
    return visit(left, t0, middle, depth + 1) && visit(right, middle, t1, depth + 1);
  };
  return visit(points, 0, 1, 0)
    ? { ok: true, segments }
    : { ok: false, reason: `Bezier ${sourceEntityId} exceeds Region approximation limits` };
}

/** Bisect the actual source piece, retaining its directed parameter interval. */
export function refineApproximationSegment(
  segment: ApproximationSegment,
): readonly ApproximationSegment[] {
  const curve = segment.curve;
  if (!curve) return [segment];
  const middle = (segment.t0 + segment.t1) / 2;
  if (curve.kind === "bezier") {
    return splitCubic(curve.points).map((points, index) => ({
      ...segment,
      curve: { kind: "bezier", points },
      start: points[0],
      end: points[3],
      maxDeviation: cubicFlatness(points),
      t0: index === 0 ? segment.t0 : middle,
      t1: index === 0 ? middle : segment.t1,
    }));
  }
  const angle = (curve.startAngle + curve.endAngle) / 2;
  return [0, 1].map((index) => {
    const startAngle = index === 0 ? curve.startAngle : angle;
    const endAngle = index === 0 ? angle : curve.endAngle;
    return {
      ...segment,
      curve: { ...curve, startAngle, endAngle },
      start: index === 0 ? segment.start : circlePoint(curve.center, curve.radius, angle),
      end: index === 0 ? circlePoint(curve.center, curve.radius, angle) : segment.end,
      maxDeviation: arcSagitta(curve.radius, Math.abs(endAngle - startAngle)),
      t0: index === 0 ? segment.t0 : middle,
      t1: index === 0 ? middle : segment.t1,
    };
  });
}

function finishApproximation(
  segments: readonly ApproximationSegment[],
  tolerance: number,
): ContourApproximationResult {
  if (segments.length < 3) return { ok: false, reason: "Contour has fewer than three segments" };
  const vertices = segments.map((segment) => segment.start);
  const perimeter = segments.reduce(
    (sum, segment) =>
      sum + Math.hypot(segment.end.x - segment.start.x, segment.end.y - segment.start.y),
    0,
  );
  const maxDeviation = segments.reduce(
    (maximum, segment) => Math.max(maximum, segment.maxDeviation),
    0,
  );
  const signedArea = polygonSignedArea(vertices);
  return {
    ok: true,
    value: {
      areaErrorBound: perimeter * maxDeviation,
      maxDeviation,
      perimeter,
      segments,
      signedArea,
      tolerance,
      vertices,
    },
  };
}

function entityPoints(entity: ResolvedSketchEntity | undefined): readonly SketchPoint[] {
  if (!entity) return [];
  if (entity.kind === "line") return [entity.start, entity.end];
  if (entity.kind === "arc") return [entity.start, entity.end, entity.center];
  if (entity.kind === "bezier") return [entity.start, entity.control1, entity.control2, entity.end];
  if (entity.kind === "circle")
    return [
      { x: entity.center.x - entity.radius, y: entity.center.y - entity.radius },
      { x: entity.center.x + entity.radius, y: entity.center.y + entity.radius },
    ];
  return [
    { x: entity.center.x - entity.radiusX, y: entity.center.y - entity.radiusY },
    { x: entity.center.x + entity.radiusX, y: entity.center.y + entity.radiusY },
  ];
}

function coordinateSpan(points: readonly SketchPoint[]) {
  if (points.length === 0) return 1;
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 1e-4);
}

function arcSegmentCount(span: number, radius: number, tolerance: number) {
  const bounded = Math.min(Math.max(tolerance / Math.max(radius, tolerance), 0), 1);
  const angle = 2 * Math.acos(Math.max(-1, Math.min(1, 1 - bounded)));
  return Math.max(3, Math.min(4096, Math.ceil(span / Math.max(angle, span / 4096))));
}

function arcSagitta(radius: number, angle: number) {
  return radius * (1 - Math.cos(angle / 2));
}

function arcPoint(
  arc: Extract<ResolvedSketchEntity, { kind: "arc" }>,
  parameter: number,
): SketchPoint {
  const direction = arc.sweepDirection === "positive" ? 1 : -1;
  const angle = arc.startAngle + direction * resolvedArcSpan(arc) * parameter;
  return circlePoint(arc.center, arc.radius, angle);
}

function circlePoint(center: SketchPoint, radius: number, angle: number): SketchPoint {
  return { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius };
}

function cubicFlatness([start, control1, control2, end]: readonly [
  SketchPoint,
  SketchPoint,
  SketchPoint,
  SketchPoint,
]) {
  return Math.max(
    pointChordDistance(control1, start, end),
    pointChordDistance(control2, start, end),
  );
}

function pointChordDistance(point: SketchPoint, start: SketchPoint, end: SketchPoint) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  const t =
    lengthSquared === 0
      ? 0
      : Math.max(
          0,
          Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared),
        );
  return Math.hypot(point.x - start.x - t * dx, point.y - start.y - t * dy);
}

function splitCubic([p0, p1, p2, p3]: readonly [
  SketchPoint,
  SketchPoint,
  SketchPoint,
  SketchPoint,
]): readonly [
  readonly [SketchPoint, SketchPoint, SketchPoint, SketchPoint],
  readonly [SketchPoint, SketchPoint, SketchPoint, SketchPoint],
] {
  const p01 = midpoint(p0, p1);
  const p12 = midpoint(p1, p2);
  const p23 = midpoint(p2, p3);
  const p012 = midpoint(p01, p12);
  const p123 = midpoint(p12, p23);
  const middle = midpoint(p012, p123);
  return [
    [p0, p01, p012, middle],
    [middle, p123, p23, p3],
  ];
}

function polygonSignedArea(points: readonly SketchPoint[]) {
  return points.reduce((sum, point, index) => {
    const next = points[(index + 1) % points.length];
    return next ? sum + (point.x * next.y - next.x * point.y) / 2 : sum;
  }, 0);
}
