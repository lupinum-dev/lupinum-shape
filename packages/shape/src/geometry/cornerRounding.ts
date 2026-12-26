import type { ResolvedSketchEntity } from "../model/entity";
import type { EntityId, PointId } from "../model/ids";
import type { SketchPoint, SketchPointRecord } from "../model/point";
import { resolvedArcSpan, resolvedArcTravel } from "./arcSweep";
import { intersectCircles, intersectInfiniteLineCircle } from "./circleIntersections";
import { modelCoordinateTolerance, modelGeometryDegeneracyTolerance } from "./numericPolicy";
import { cross, dot, subtract } from "./vector";

export type CornerRounding = {
  readonly pointId: PointId;
  readonly vertex: SketchPoint;
  readonly requestedRadius: number;
  readonly radius: number;
  readonly clamped: boolean;
  readonly center: SketchPoint;
  /** Tangent point on each incident edge, as [entityId, point]. */
  readonly tangents: readonly [readonly [EntityId, SketchPoint], readonly [EntityId, SketchPoint]];
};

export type SkippedCorner = {
  readonly pointId: PointId;
  readonly reason: "not-two-lines" | "straight" | "curve-corner" | "too-large";
};

type Line = Extract<ResolvedSketchEntity, { kind: "line" }>;
type Arc = Extract<ResolvedSketchEntity, { kind: "arc" }>;
type Edge = Line | Arc;
type Candidate = {
  point: SketchPointRecord;
  first: Edge;
  second: Edge;
  u1: SketchPoint;
  u2: SketchPoint;
  cosine: number;
};

// Half-angle identity keeps right-angle tangencies exact in serialized paths.
const tangentHalfAngle = (cosine: number) => Math.sqrt((1 - cosine) / (1 + cosine));

export function planCornerRoundings(
  points: readonly SketchPointRecord[],
  entities: readonly ResolvedSketchEntity[],
): {
  readonly roundings: ReadonlyMap<PointId, CornerRounding>;
  readonly skipped: readonly SkippedCorner[];
} {
  const candidates = new Map<PointId, Candidate>();
  const skipped: SkippedCorner[] = [];
  for (const point of points) {
    if (!point.corner) continue;
    const incident = entities.filter(
      (entity) =>
        !entity.construction &&
        "startPointId" in entity &&
        (entity.startPointId === point.id || entity.endPointId === point.id),
    );
    const [first, second] = incident;
    if (incident.some((entity) => entity.kind === "bezier")) {
      skipped.push({ pointId: point.id, reason: "curve-corner" });
      continue;
    }
    if (incident.length !== 2 || !isEdge(first) || !isEdge(second)) {
      skipped.push({ pointId: point.id, reason: "not-two-lines" });
      continue;
    }
    const u1 = ray(first, point.id);
    const u2 = ray(second, point.id);
    const cosine = Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y));
    const angle = Math.acos(cosine);
    if (!Number.isFinite(angle) || angle <= 1e-6 || Math.PI - angle <= 1e-6) {
      skipped.push({ pointId: point.id, reason: "straight" });
      continue;
    }
    candidates.set(point.id, { point, first, second, u1, u2, cosine });
  }

  // Fit curved corners individually before sharing edges. Straight corners keep
  // their requested reaches so the existing proportional line clamping is exact.
  const proposed = new Map<PointId, CornerRounding>();
  for (const [pointId, candidate] of candidates) {
    const radius = candidate.point.corner!.radius;
    const rounding =
      candidate.first.kind === "line" && candidate.second.kind === "line"
        ? lineRounding(candidate, radius / tangentHalfAngle(candidate.cosine))
        : fitArcRounding(candidate, radius, [
            edgeLength(candidate.first),
            edgeLength(candidate.second),
          ]);
    if (rounding) proposed.set(pointId, rounding);
    else skipped.push({ pointId, reason: "too-large" });
  }

  const roundings = new Map<PointId, CornerRounding>();
  const proposedReach = (edge: Edge, rounding: CornerRounding) => {
    const candidate = candidates.get(rounding.pointId)!;
    return candidate.first.kind === "line" && candidate.second.kind === "line"
      ? candidate.point.corner!.radius / tangentHalfAngle(candidate.cosine)
      : roundingReach(edge, rounding);
  };
  for (const [pointId, candidate] of candidates) {
    const { first, second } = candidate;
    const proposal = proposed.get(pointId);
    if (!proposal) continue;
    // Two roundings on one edge share it only when they would overlap, in
    // proportion to what each asks for (as Figma does); otherwise each keeps its size.
    const available = (edge: Edge) => {
      const length = edgeLength(edge);
      const t = proposedReach(edge, proposal);
      const otherId = edge.startPointId === pointId ? edge.endPointId : edge.startPointId;
      const otherRounding = proposed.get(otherId);
      const other = otherRounding ? proposedReach(edge, otherRounding) : 0;
      return t + other > length ? (length * t) / (t + other) : length;
    };
    const limits: readonly [number, number] = [available(first), available(second)];
    const rounding =
      first.kind === "line" && second.kind === "line"
        ? lineRounding(candidate, Math.min(proposedReach(first, proposal), ...limits))
        : fitArcRounding(candidate, proposal.radius, limits);
    if (rounding) roundings.set(pointId, rounding);
    else skipped.push({ pointId, reason: "too-large" });
  }
  return { roundings, skipped };
}

/** The part of a line drawn between tangencies at its rounded ends. */
export function trimmedLine(
  line: Line,
  roundings: ReadonlyMap<PointId, CornerRounding>,
): { start: SketchPoint; end: SketchPoint } {
  return trimmedEndpoints(line, roundings);
}

function trimmedEndpoints(edge: Edge, roundings: ReadonlyMap<PointId, CornerRounding>) {
  return {
    start:
      roundings.get(edge.startPointId)?.tangents.find(([id]) => id === edge.id)?.[1] ?? edge.start,
    end: roundings.get(edge.endPointId)?.tangents.find(([id]) => id === edge.id)?.[1] ?? edge.end,
  };
}

/** The part of an arc drawn between tangencies, preserving its declared sweep. */
export function trimmedArc(arc: Arc, roundings: ReadonlyMap<PointId, CornerRounding>): Arc {
  const { start, end } = trimmedEndpoints(arc, roundings);
  if (start === arc.start && end === arc.end) return arc;
  const sign = arc.sweepDirection === "positive" ? 1 : -1;
  const startReach = edgeReach(arc, arc.startPointId, start);
  const endReach = edgeReach(arc, arc.endPointId, end);
  const startAngle = arc.startAngle + (sign * startReach) / arc.radius;
  // Shared limits can leave a rounding error at a fully consumed arc. A tiny
  // negative span would wrap to a full turn in SVG serialization.
  const span = Math.max(0, resolvedArcSpan(arc) - (startReach + endReach) / arc.radius);
  return {
    ...arc,
    start,
    end,
    startAngle,
    endAngle: startAngle + sign * span,
  };
}

function lineRounding(candidate: Candidate, effective: number): CornerRounding {
  const { point, first, second, u1, u2, cosine } = candidate;
  const requestedRadius = point.corner!.radius;
  const t = requestedRadius / tangentHalfAngle(cosine);
  const radius = effective * tangentHalfAngle(cosine);
  const bisectorLength = Math.hypot(u1.x + u2.x, u1.y + u2.y);
  const centerDistance = radius / Math.sqrt((1 - cosine) / 2);
  return {
    pointId: point.id,
    vertex: { x: point.x, y: point.y },
    requestedRadius,
    radius,
    clamped: effective < t - 1e-9,
    center: {
      x: point.x + ((u1.x + u2.x) / bisectorLength) * centerDistance,
      y: point.y + ((u1.y + u2.y) / bisectorLength) * centerDistance,
    },
    tangents: [
      [first.id, { x: point.x + u1.x * effective, y: point.y + u1.y * effective }],
      [second.id, { x: point.x + u2.x * effective, y: point.y + u2.y * effective }],
    ],
  };
}

function fitArcRounding(
  candidate: Candidate,
  maximumRadius: number,
  limits: readonly [number, number],
): CornerRounding | undefined {
  const requested = arcRounding(candidate, maximumRadius, limits);
  if (requested) return requested;
  let lower = modelGeometryDegeneracyTolerance;
  let upper = maximumRadius;
  // An inward offset disappears at R. Bounding the search also avoids losing
  // small valid radii when the request is many orders larger than the geometry.
  const normals = interiorNormals(candidate);
  for (const [index, edge] of [candidate.first, candidate.second].entries()) {
    if (edge.kind === "arc" && dot(normals[index]!, subtract(candidate.point, edge.center)) < 0)
      upper = Math.min(upper, edge.radius);
  }
  if (upper <= lower) return undefined;
  let best: CornerRounding | undefined;
  for (let iteration = 0; iteration < 64; iteration++) {
    const radius = (lower + upper) / 2;
    const rounding = arcRounding(candidate, radius, limits);
    if (rounding) {
      best = rounding;
      lower = radius;
    } else upper = radius;
  }
  return best;
}

function arcRounding(
  candidate: Candidate,
  radius: number,
  limits: readonly [number, number],
): CornerRounding | undefined {
  if (radius <= modelGeometryDegeneracyTolerance) return undefined;
  const { first, second, point } = candidate;
  const [n1, n2] = interiorNormals(candidate);
  const firstOffset = offsetEdge(first, point, n1, radius);
  const secondOffset = offsetEdge(second, point, n2, radius);
  const result =
    firstOffset.kind === "circle" && secondOffset.kind === "circle"
      ? intersectCircles(firstOffset, secondOffset)
      : firstOffset.kind === "line" && secondOffset.kind === "circle"
        ? intersectInfiniteLineCircle(firstOffset, secondOffset)
        : firstOffset.kind === "circle" && secondOffset.kind === "line"
          ? intersectInfiniteLineCircle(secondOffset, firstOffset)
          : undefined;
  const centers =
    result?.kind === "intersections"
      ? result.hits.map((hit) => hit.point)
      : result?.kind === "tangent"
        ? [result.hit.point]
        : [];
  let best: CornerRounding | undefined;
  let nearest = Number.POSITIVE_INFINITY;
  for (const center of centers) {
    const tolerance = modelCoordinateTolerance([point, center], radius);
    if (dot(subtract(center, point), n1) <= 0 || dot(subtract(center, point), n2) <= 0) continue;
    const t1 = tangentPoint(first, center);
    const t2 = tangentPoint(second, center);
    const reaches = [edgeReach(first, point.id, t1), edgeReach(second, point.id, t2)];
    if (reaches.some((reach, index) => reach < 0 || reach > limits[index]!)) continue;
    // Reject the distant intersection branch if it reverses the fillet's tangent
    // direction. The retained edges and the short fillet must meet smoothly.
    const r1 = subtract(t1, center);
    const r2 = subtract(t2, center);
    const incoming = rayAt(first, point.id, t1);
    const outgoing = rayAt(second, point.id, t2);
    const sweep = -Math.sign(cross(r1, incoming));
    if (cross(r1, r2) * sweep < -tolerance * radius || cross(r2, outgoing) * sweep <= 0) continue;
    const distance = reaches[0]! + reaches[1]!;
    if (distance >= nearest) continue;
    nearest = distance;
    best = {
      pointId: point.id,
      vertex: { x: point.x, y: point.y },
      requestedRadius: point.corner!.radius,
      radius,
      clamped: radius < point.corner!.radius - tolerance,
      center,
      tangents: [
        [first.id, t1],
        [second.id, t2],
      ],
    };
  }
  return best;
}

function interiorNormals({ u1, u2 }: Candidate): readonly [SketchPoint, SketchPoint] {
  const sign = Math.sign(cross(u1, u2));
  return [
    { x: -u1.y * sign, y: u1.x * sign },
    { x: u2.y * sign, y: -u2.x * sign },
  ];
}

function offsetEdge(edge: Edge, vertex: SketchPoint, normal: SketchPoint, radius: number) {
  if (edge.kind === "arc") {
    const inward = dot(normal, subtract(vertex, edge.center)) < 0;
    return {
      kind: "circle" as const,
      center: edge.center,
      radius: edge.radius + (inward ? -radius : radius),
    };
  }
  return {
    kind: "line" as const,
    start: { x: edge.start.x + normal.x * radius, y: edge.start.y + normal.y * radius },
    end: { x: edge.end.x + normal.x * radius, y: edge.end.y + normal.y * radius },
  };
}

function tangentPoint(edge: Edge, center: SketchPoint): SketchPoint {
  const delta = subtract(center, edge.kind === "arc" ? edge.center : edge.start);
  if (edge.kind === "arc") {
    const scale = edge.radius / Math.hypot(delta.x, delta.y);
    return { x: edge.center.x + delta.x * scale, y: edge.center.y + delta.y * scale };
  }
  const u = ray(edge, edge.startPointId);
  const reach = dot(delta, u);
  return { x: edge.start.x + u.x * reach, y: edge.start.y + u.y * reach };
}

function roundingReach(edge: Edge, rounding: CornerRounding) {
  const tangent = rounding.tangents.find(([id]) => id === edge.id)![1];
  return edgeReach(edge, rounding.pointId, tangent);
}

function edgeLength(edge: Edge) {
  return edge.kind === "arc"
    ? edge.radius * resolvedArcSpan(edge)
    : Math.hypot(edge.end.x - edge.start.x, edge.end.y - edge.start.y);
}

function edgeReach(edge: Edge, pointId: PointId, point: SketchPoint) {
  const vertex = edge.startPointId === pointId ? edge.start : edge.end;
  if (edge.kind === "line") return dot(subtract(point, vertex), ray(edge, pointId));
  const tolerance = modelCoordinateTolerance([vertex, point], edge.radius);
  if (Math.hypot(point.x - vertex.x, point.y - vertex.y) <= tolerance) return 0;
  const awaySweep =
    edge.startPointId === pointId
      ? edge.sweepDirection
      : edge.sweepDirection === "positive"
        ? "negative"
        : "positive";
  return (
    edge.radius *
    resolvedArcTravel(
      {
        startAngle: edge.startPointId === pointId ? edge.startAngle : edge.endAngle,
        endAngle: 0,
        sweepDirection: awaySweep,
      },
      Math.atan2(point.y - edge.center.y, point.x - edge.center.x),
    )
  );
}

function isEdge(entity: ResolvedSketchEntity | undefined): entity is Edge {
  return entity?.kind === "line" || entity?.kind === "arc";
}

function ray(edge: Edge, pointId: PointId): SketchPoint {
  return rayAt(edge, pointId, edge.startPointId === pointId ? edge.start : edge.end);
}

function rayAt(edge: Edge, pointId: PointId, point: SketchPoint): SketchPoint {
  const sign = edge.startPointId === pointId ? 1 : -1;
  if (edge.kind === "arc") {
    const sweep = edge.sweepDirection === "positive" ? sign : -sign;
    return {
      x: (-(point.y - edge.center.y) * sweep) / edge.radius,
      y: ((point.x - edge.center.x) * sweep) / edge.radius,
    };
  }
  const dx = (edge.end.x - edge.start.x) * sign;
  const dy = (edge.end.y - edge.start.y) * sign;
  const length = Math.hypot(dx, dy);
  return { x: dx / length, y: dy / length };
}
