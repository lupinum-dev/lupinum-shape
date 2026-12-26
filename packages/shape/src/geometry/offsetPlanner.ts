import type { EntityId } from "../model/ids";
import type {
  ResolvedArcEntity,
  ResolvedCircleEntity,
  ResolvedSketchEntity,
} from "../model/entity";
import type { SketchPoint } from "../model/point";
import { intersectArcs, intersectLineArc } from "./arcIntersections";
import { boundaryArea, signedBoundaryCrossings, type PieceGeometry } from "./arrangementGeometry";
import { intersectCircles, intersectInfiniteLineCircle } from "./circleIntersections";
import {
  modelAngularTolerance,
  modelCoordinateEnvelope,
  modelCoordinateTolerance,
  modelGeometryDegeneracyTolerance,
  modelMinimumIntentionalFeature,
} from "./numericPolicy";
import { tracePathComponent, type PathDirection, type TracedPath } from "./pathTracing";
import { intersectLineSegments } from "./segmentIntersections";
import { angleBetween, pointAtAngle } from "./transforms";
import { add, cross, distance, dot, midpoint, scale, subtract } from "./vector";

export type OffsetSide = "inward" | "left" | "outward" | "right";

/** One edge of an offset path, in path order and direction. */
export type OffsetPiece = {
  readonly end: SketchPoint;
  readonly sourceEntityId: EntityId;
  readonly start: SketchPoint;
} & (
  | { readonly kind: "line" }
  | {
      readonly center: SketchPoint;
      readonly kind: "arc";
      readonly radius: number;
      readonly sweepDirection: "negative" | "positive";
    }
);
type OffsetArcPiece = Extract<OffsetPiece, { readonly kind: "arc" }>;

export type OffsetPlan =
  | {
      readonly kind: "path";
      readonly pieces: readonly OffsetPiece[];
      readonly topology: "closed" | "open";
    }
  | {
      readonly center: SketchPoint;
      readonly kind: "circle";
      readonly radius: number;
      readonly source: ResolvedCircleEntity;
    }
  | {
      readonly center: SketchPoint;
      readonly end: SketchPoint;
      readonly kind: "arc";
      readonly radius: number;
      readonly source: ResolvedArcEntity;
      readonly start: SketchPoint;
    };
type Rejection = { readonly message: string; readonly ok: false };
export type OffsetPlanResult = { readonly ok: true; readonly plan: OffsetPlan } | Rejection;

export function planOffset(input: {
  readonly distance: number;
  readonly entities: readonly ResolvedSketchEntity[];
  readonly seedEntityId: EntityId;
  readonly side: OffsetSide;
}): OffsetPlanResult {
  if (!Number.isFinite(input.distance) || input.distance < modelMinimumIntentionalFeature) {
    return rejected(`Offset distance must be at least ${modelMinimumIntentionalFeature}`);
  }
  const seed = input.entities.find((entity) => entity.id === input.seedEntityId);
  if (!seed) return rejected(`Offset seed ${input.seedEntityId} not found`);
  if (seed.kind === "circle") return planCircle(seed, input.distance, input.side);
  if (seed.kind === "ellipse") return rejected("Ellipse Offset is unsupported");
  const trace = tracePathComponent(input.entities, input.seedEntityId);
  if (!trace.ok) return trace;
  const { path } = trace;
  if (seed.kind === "arc" && path.edges.length === 1)
    return planArc(seed, input.distance, input.side);
  const source = sourcePieces(input.entities, path);
  if (!source.ok) return source;
  if (path.kind === "open" && source.pieces.some((piece) => piece.kind === "arc"))
    return rejected("Mixed Line/Arc Offset requires a closed contour");
  return planPath(source.pieces, path, input.distance, input.side);
}

function planCircle(
  source: ResolvedCircleEntity,
  offset: number,
  side: OffsetSide,
): OffsetPlanResult {
  if (side !== "inward" && side !== "outward") {
    return rejected("Circle Offset requires inward or outward side intent");
  }
  const radius = source.radius + (side === "outward" ? offset : -offset);
  if (radius < modelMinimumIntentionalFeature) {
    return rejected(
      `Inward Circle Offset exceeds feasible maximum ${source.radius - modelMinimumIntentionalFeature}`,
    );
  }
  return { ok: true, plan: { center: source.center, kind: "circle", radius, source } };
}

function planArc(source: ResolvedArcEntity, offset: number, side: OffsetSide): OffsetPlanResult {
  if (side !== "left" && side !== "right") {
    return rejected("Open Arc Offset requires left or right side intent");
  }
  const inward = source.sweepDirection === "positive" ? side === "left" : side === "right";
  const radius = source.radius + (inward ? -offset : offset);
  if (radius < modelMinimumIntentionalFeature) return arcTooSmall(source.radius);
  return {
    ok: true,
    plan: {
      center: source.center,
      end: pointAtAngle(source.center, radius, source.endAngle),
      kind: "arc",
      radius,
      source,
      start: pointAtAngle(source.center, radius, source.startAngle),
    },
  };
}

/** Moves every edge sideways, meets neighbours again, and refuses what no longer is the shape. */
function planPath(
  source: readonly OffsetPiece[],
  path: TracedPath,
  amount: number,
  side: OffsetSide,
): OffsetPlanResult {
  const closed = path.kind === "closed";
  if (closed && side !== "inward" && side !== "outward")
    return rejected("Closed path Offset requires inward or outward side intent");
  if (!closed && side !== "left" && side !== "right")
    return rejected("Open path Offset requires left or right side intent");
  const sourceCrossing = firstCrossing(source, path.kind);
  if (sourceCrossing) return rejected(`Offset source: ${crossingMessage(sourceCrossing)}`);
  const left = closed
    ? (side === "inward") === signedArea(source) > 0
    : (side === "left") === (path.seedDirection === "forward");
  const moved: OffsetPiece[] = [];
  for (const [index, piece] of source.entries()) {
    const offset = movePiece(piece, left ? amount : -amount, index);
    if (!offset.ok) return offset;
    moved.push(offset.piece);
  }
  const joined = joinPieces(moved, path.kind);
  if (!joined.ok) return joined;
  const issue = outputIssue(source, joined.pieces, path.kind, side);
  if (issue) return rejected(issue);
  return { ok: true, plan: { kind: "path", pieces: joined.pieces, topology: path.kind } };
}

function sourcePieces(
  entities: readonly ResolvedSketchEntity[],
  path: TracedPath,
): { readonly ok: true; readonly pieces: readonly OffsetPiece[] } | Rejection {
  const byId = new Map(entities.map((entity) => [entity.id, entity]));
  const pieces: OffsetPiece[] = [];
  for (const edge of path.edges) {
    const entity = byId.get(edge.entityId);
    if (entity?.kind === "bezier")
      return rejected("Bezier Offset requires a fitted-curve policy and is not yet supported");
    if (!entity || (entity.kind !== "line" && entity.kind !== "arc"))
      return rejected(`Offset source ${edge.entityId} is not an exact Line/Arc edge`);
    if (entity.kind === "arc" && !arcEndsOnCircle(entity))
      return rejected(`Arc ${entity.id} endpoints do not share one radius`);
    pieces.push(sourcePiece(entity, edge.direction));
  }
  return { ok: true, pieces };
}

function sourcePiece(
  entity: Extract<ResolvedSketchEntity, { readonly kind: "arc" | "line" }>,
  direction: PathDirection,
): OffsetPiece {
  const forward = direction === "forward";
  const ends = {
    end: forward ? entity.end : entity.start,
    sourceEntityId: entity.id,
    start: forward ? entity.start : entity.end,
  };
  if (entity.kind === "line") return { ...ends, kind: "line" };
  const positive = (entity.sweepDirection === "positive") === forward;
  return {
    ...ends,
    center: entity.center,
    kind: "arc",
    radius: entity.radius,
    sweepDirection: positive ? "positive" : "negative",
  };
}

function arcEndsOnCircle(arc: ResolvedArcEntity) {
  const radii = [distance(arc.center, arc.start), distance(arc.center, arc.end)];
  const tolerance = modelCoordinateTolerance(
    [arc.center, arc.start, arc.end],
    Math.max(arc.radius, ...radii),
  );
  return radii.every((radius) => Math.abs(radius - arc.radius) <= tolerance);
}

function movePiece(
  piece: OffsetPiece,
  amount: number,
  index: number,
): { readonly ok: true; readonly piece: OffsetPiece } | Rejection {
  if (piece.kind === "line") {
    const length = distance(piece.start, piece.end);
    if (length <= modelGeometryDegeneracyTolerance)
      return rejected(`Offset source edge ${index} is degenerate`);
    const normal = {
      x: (-(piece.end.y - piece.start.y) / length) * amount,
      y: ((piece.end.x - piece.start.x) / length) * amount,
    };
    return {
      ok: true,
      piece: { ...piece, end: add(piece.end, normal), start: add(piece.start, normal) },
    };
  }
  const radius = piece.radius - (piece.sweepDirection === "positive" ? amount : -amount);
  if (radius < modelMinimumIntentionalFeature) return arcTooSmall(piece.radius);
  const onNewCircle = (point: SketchPoint) =>
    pointAtAngle(piece.center, radius, angleBetween(piece.center, point));
  return {
    ok: true,
    piece: { ...piece, end: onNewCircle(piece.end), radius, start: onNewCircle(piece.start) },
  };
}

function joinPieces(
  pieces: readonly OffsetPiece[],
  topology: "closed" | "open",
): { readonly ok: true; readonly pieces: readonly OffsetPiece[] } | Rejection {
  // Vertex i is where piece i starts; an open path keeps its two free ends.
  const vertices: SketchPoint[] = [];
  for (const [index, piece] of pieces.entries()) {
    if (topology === "open" && index === 0) {
      vertices.push(piece.start);
      continue;
    }
    const previous = pieces[(index - 1 + pieces.length) % pieces.length]!;
    const joint = meetingPoint(previous, piece);
    if (!joint.ok)
      return rejected(`Offset joint ${topology === "open" ? index - 1 : index}${joint.message}`);
    vertices.push(joint.point);
  }
  vertices.push(topology === "open" ? pieces.at(-1)!.end : vertices[0]!);
  return {
    ok: true,
    pieces: pieces.map((piece, index) => ({
      ...piece,
      end: vertices[index + 1]!,
      start: vertices[index]!,
    })),
  };
}

function meetingPoint(
  previous: OffsetPiece,
  current: OffsetPiece,
): { readonly ok: true; readonly point: SketchPoint } | Rejection {
  if (previous.kind === "line" && current.kind === "line") return miter(previous, current);
  const result =
    previous.kind === "line"
      ? intersectInfiniteLineCircle(previous, current as OffsetArcPiece)
      : current.kind === "line"
        ? intersectInfiniteLineCircle(current, previous)
        : intersectCircles(previous, current);
  const point =
    result.kind === "tangent"
      ? result.hit.point
      : result.kind === "overlap"
        ? previous.end
        : undefined;
  return point && meetsBothEnds(point, previous, current)
    ? { ok: true, point }
    : rejected(" involving an Arc requires an exact tangent connection");
}

function meetsBothEnds(point: SketchPoint, previous: OffsetPiece, current: OffsetPiece) {
  const featureScale = Math.max(
    distance(previous.start, previous.end),
    distance(current.start, current.end),
    previous.kind === "arc" ? previous.radius : 0,
    current.kind === "arc" ? current.radius : 0,
  );
  const tolerance = modelCoordinateTolerance([previous.end, current.start, point], featureScale);
  return distance(point, previous.end) <= tolerance && distance(point, current.start) <= tolerance;
}

function miter(
  first: { readonly end: SketchPoint; readonly start: SketchPoint },
  second: { readonly end: SketchPoint; readonly start: SketchPoint },
): { readonly ok: true; readonly point: SketchPoint } | Rejection {
  const a = subtract(first.end, first.start);
  const b = subtract(second.end, second.start);
  const denominator = cross(a, b);
  const firstLength = Math.hypot(a.x, a.y);
  const secondLength = Math.hypot(b.x, b.y);
  const tolerance = modelAngularTolerance(firstLength, secondLength, [
    first.start,
    first.end,
    second.start,
    second.end,
  ]);
  if (Math.abs(denominator) <= tolerance * firstLength * secondLength) {
    if (dot(a, b) <= 0) return rejected(": parallel reversal has no unique miter");
    return { ok: true, point: midpoint(first.end, second.start) };
  }
  const parameter = cross(subtract(second.start, first.start), b) / denominator;
  return { ok: true, point: add(first.start, scale(a, parameter)) };
}

function outputIssue(
  source: readonly OffsetPiece[],
  output: readonly OffsetPiece[],
  topology: "closed" | "open",
  side: OffsetSide,
) {
  const points = output.flatMap((piece) =>
    piece.kind === "arc" ? [piece.start, piece.end, piece.center] : [piece.start, piece.end],
  );
  if (
    points.some((point) =>
      [point.x, point.y].some(
        (value) => !Number.isFinite(value) || Math.abs(value) > modelCoordinateEnvelope,
      ),
    )
  )
    return "Offset output exceeds the supported coordinate envelope";
  const small = output.findIndex((piece) => pieceLength(piece) < modelMinimumIntentionalFeature);
  if (small >= 0) return `Offset output edge ${small} is below the supported minimum feature`;
  const crossing = firstCrossing(output, topology);
  if (crossing) return `Offset output ${crossingMessage(crossing)}`;
  if (topology === "open") return null;
  const area = signedArea(output);
  if (Math.abs(area) <= modelGeometryDegeneracyTolerance || signedArea(source) * area <= 0)
    return "Offset collapses or reverses the closed contour";
  const [inner, outer] = side === "inward" ? [output, source] : [source, output];
  return inner.every((piece) => contains(outer, piece.start))
    ? null
    : `Offset ${side} containment failed`;
}

function firstCrossing(pieces: readonly OffsetPiece[], topology: "closed" | "open") {
  for (let first = 0; first < pieces.length; first += 1) {
    for (let second = first + 2; second < pieces.length; second += 1) {
      if (topology === "closed" && first === 0 && second === pieces.length - 1) continue;
      const { kind } = intersectPieces(pieces[first]!, pieces[second]!);
      if (kind !== "miss" && kind !== "degenerate") return [first, second] as const;
    }
  }
  return null;
}

function crossingMessage([first, second]: readonly [number, number]) {
  return `self-intersects between edges ${first} and ${second}`;
}

function intersectPieces(first: OffsetPiece, second: OffsetPiece) {
  if (first.kind === "line")
    return second.kind === "line"
      ? intersectLineSegments(first, second)
      : intersectLineArc(first, intersectionArc(second));
  return second.kind === "line"
    ? intersectLineArc(second, intersectionArc(first))
    : intersectArcs(intersectionArc(first), intersectionArc(second));
}

function intersectionArc(piece: OffsetArcPiece) {
  const { startAngle, sweep } = arcGeometry(piece);
  return { ...piece, endAngle: startAngle + sweep, startAngle };
}

function arcGeometry(piece: OffsetArcPiece): Extract<PieceGeometry, { readonly kind: "arc" }> {
  const fullTurn = 2 * Math.PI;
  const sign = piece.sweepDirection === "positive" ? 1 : -1;
  const startAngle = angleBetween(piece.center, piece.start);
  const turn = sign * (angleBetween(piece.center, piece.end) - startAngle);
  return {
    center: piece.center,
    kind: "arc",
    radius: piece.radius,
    startAngle,
    sweep: sign * (((turn % fullTurn) + fullTurn) % fullTurn),
  };
}

function geometry(pieces: readonly OffsetPiece[]): readonly PieceGeometry[] {
  return pieces.map((piece) => (piece.kind === "line" ? piece : arcGeometry(piece)));
}

function pieceLength(piece: OffsetPiece) {
  return piece.kind === "line"
    ? distance(piece.start, piece.end)
    : Math.abs(arcGeometry(piece).sweep) * piece.radius;
}

function signedArea(pieces: readonly OffsetPiece[]) {
  return boundaryArea(geometry(pieces));
}

function contains(pieces: readonly OffsetPiece[], point: SketchPoint) {
  const passed = signedBoundaryCrossings(geometry(pieces), point.y).filter(
    (crossing) => crossing.x > point.x,
  );
  return passed.length % 2 === 1;
}

function arcTooSmall(radius: number) {
  return rejected(
    `Inward Arc Offset exceeds feasible maximum ${radius - modelMinimumIntentionalFeature}`,
  );
}

function rejected(message: string): Rejection {
  return { message, ok: false };
}
