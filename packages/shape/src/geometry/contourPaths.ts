import type { ResolvedSketchEntity } from "../model/entity";
import type { PointId } from "../model/ids";
import { trimmedArc, trimmedLine, type CornerRounding } from "./cornerRounding";
import type { SketchPoint } from "../model/point";
import type { ContourDirection, DerivedContour } from "./connectivity";
import { resolvedArcSpan } from "./arcSweep";

export function serializeContourPath(
  contour: Pick<DerivedContour, "edges" | "entityIds" | "kind">,
  entities: readonly ResolvedSketchEntity[],
  format: (value: number) => string = String,
  reverse = false,
  roundings?: ReadonlyMap<PointId, CornerRounding>,
  closed = true,
): string | null {
  const entityById = new Map(entities.map((entity) => [entity.id, entity]));
  if (contour.kind === "intrinsic") {
    const entity = entityById.get(contour.entityIds[0]);
    if (!entity || (entity.kind !== "circle" && entity.kind !== "ellipse")) return null;
    if (entity.kind === "ellipse") {
      const right = { x: entity.center.x + entity.radiusX, y: entity.center.y };
      const left = { x: entity.center.x - entity.radiusX, y: entity.center.y };
      const arc = (point: SketchPoint) =>
        [
          "A",
          format(entity.radiusX),
          format(entity.radiusY),
          "0",
          "1",
          reverse ? "0" : "1",
          pointData(point, format),
        ].join(" ");
      return [moveTo(right, format), arc(left), arc(right), "Z"].join(" ");
    }
    const left = { x: entity.center.x - entity.radius, y: entity.center.y };
    const right = { x: entity.center.x + entity.radius, y: entity.center.y };
    return [
      moveTo(right, format),
      arcTo(entity.radius, false, !reverse, left, format),
      arcTo(entity.radius, false, !reverse, right, format),
      "Z",
    ].join(" ");
  }

  const edges = reverse
    ? contour.edges
        .map((edge) => ({
          direction: reverseDirection(edge.direction),
          entityId: edge.entityId,
        }))
        .reverse()
    : contour.edges;
  const firstEdge = edges[0];
  if (!firstEdge) return null;
  const firstEntity = entityById.get(firstEdge.entityId);
  if (!isPathEntity(firstEntity)) return null;
  const junctions = edges.map((edge, index) => {
    if (!closed && index === edges.length - 1) return undefined;
    const incoming = entityById.get(edge.entityId);
    const nextEdge = edges[(index + 1) % edges.length]!;
    const outgoing = entityById.get(nextEdge.entityId);
    return contourCornerJunction(incoming, edge.direction, outgoing, nextEdge.direction, roundings);
  });
  const commands = [
    moveTo(junctions[edges.length - 1]?.to ?? edgeStart(firstEntity, firstEdge.direction), format),
  ];
  for (const [index, edge] of edges.entries()) {
    const entity = entityById.get(edge.entityId);
    if (!isPathEntity(entity)) return null;
    const junction = junctions[index];
    const previous =
      index > 0 ? junctions[index - 1] : closed ? junctions[edges.length - 1] : undefined;
    let drawnEntity = entity;
    if (entity.kind === "arc" && (previous || junction)) {
      const edgeRoundings = new Map<PointId, CornerRounding>();
      if (previous) edgeRoundings.set(previous.rounding.pointId, previous.rounding);
      if (junction) edgeRoundings.set(junction.rounding.pointId, junction.rounding);
      drawnEntity = trimmedArc(entity, edgeRoundings);
    }
    if (junction) {
      commands.push(
        entity.kind === "line"
          ? lineTo(junction.from, format)
          : edgeCommand(drawnEntity, edge.direction, format),
      );
      commands.push(arcTo(junction.rounding.radius, false, junction.sweep, junction.to, format));
    } else {
      if (closed && index === edges.length - 1 && entity.kind === "line") continue;
      commands.push(edgeCommand(drawnEntity, edge.direction, format));
    }
  }
  if (closed) commands.push("Z");
  return commands.join(" ");
}

/** Shared fillet geometry for whole contours and arrangement boundary pieces. */
export function contourCornerJunction(
  incoming: ResolvedSketchEntity | undefined,
  incomingDirection: ContourDirection,
  outgoing: ResolvedSketchEntity | undefined,
  outgoingDirection: ContourDirection,
  roundings?: ReadonlyMap<PointId, CornerRounding>,
) {
  if (!isRoundableEdge(incoming) || !isRoundableEdge(outgoing)) return undefined;
  const pointId = incomingDirection === "forward" ? incoming.endPointId : incoming.startPointId;
  const nextPointId = outgoingDirection === "forward" ? outgoing.startPointId : outgoing.endPointId;
  if (pointId !== nextPointId) return undefined;
  const rounding = roundings?.get(pointId);
  const from = rounding?.tangents.find(([id]) => id === incoming.id)?.[1];
  const to = rounding?.tangents.find(([id]) => id === outgoing.id)?.[1];
  if (!rounding || !from || !to) return undefined;
  return {
    incoming,
    outgoing,
    rounding,
    from,
    to,
    sweep: cornerSweep(incoming, incomingDirection, from, rounding.center),
  };
}

/** Trim a plain edge and assign each fillet to its first incident edge exactly once. */
export function serializeRoundedEdgePath(
  entity: ResolvedSketchEntity,
  roundings: ReadonlyMap<PointId, CornerRounding>,
  format: (value: number) => string,
): string | null {
  if (!isRoundableEdge(entity)) return null;
  const corners = [roundings.get(entity.startPointId), roundings.get(entity.endPointId)].filter(
    (rounding) => rounding !== undefined,
  );
  if (!corners.length) return null;
  const trimmed =
    entity.kind === "line"
      ? { ...entity, ...trimmedLine(entity, roundings) }
      : trimmedArc(entity, roundings);
  const commands = [moveTo(trimmed.start, format), edgeCommand(trimmed, "forward", format)];
  for (const rounding of corners) {
    const [[ownerId, from], [, to]] = rounding.tangents;
    if (ownerId !== entity.id) continue;
    const direction = rounding.pointId === entity.endPointId ? "forward" : "reverse";
    commands.push(
      moveTo(from, format),
      arcTo(
        rounding.radius,
        false,
        cornerSweep(entity, direction, from, rounding.center),
        to,
        format,
      ),
    );
  }
  return commands.join(" ");
}

function reverseDirection(direction: ContourDirection): ContourDirection {
  return direction === "forward" ? "reverse" : "forward";
}

type PathEntity = Extract<ResolvedSketchEntity, { kind: "arc" | "bezier" | "line" }>;

function edgeCommand(
  entity: PathEntity,
  direction: ContourDirection,
  format: (value: number) => string,
) {
  const end = edgeEnd(entity, direction);
  if (entity.kind === "line") return lineTo(end, format);
  if (entity.kind === "bezier") {
    const control1 = direction === "forward" ? entity.control1 : entity.control2;
    const control2 = direction === "forward" ? entity.control2 : entity.control1;
    return `C ${pointData(control1, format)} ${pointData(control2, format)} ${pointData(end, format)}`;
  }
  const largeArc = resolvedArcSpan(entity) > Math.PI;
  const forwardSweep = entity.sweepDirection === "positive";
  const sweep = direction === "forward" ? forwardSweep : !forwardSweep;
  // One SVG arc from a point back to itself draws nothing: a full turn goes in two halves.
  if (resolvedArcSpan(entity) >= Math.PI * 2 - 1e-9) {
    const start = edgeStart(entity, direction);
    const opposite = { x: 2 * entity.center.x - start.x, y: 2 * entity.center.y - start.y };
    return `${arcTo(entity.radius, false, sweep, opposite, format)} ${arcTo(entity.radius, false, sweep, end, format)}`;
  }
  return arcTo(entity.radius, largeArc, sweep, end, format);
}

function edgeStart(entity: PathEntity, direction: ContourDirection) {
  return direction === "forward" ? entity.start : entity.end;
}

function edgeEnd(entity: PathEntity, direction: ContourDirection) {
  return direction === "forward" ? entity.end : entity.start;
}

function edgeTangent(
  entity: Extract<PathEntity, { kind: "line" | "arc" }>,
  direction: ContourDirection,
  point: SketchPoint,
) {
  const sign = direction === "forward" ? 1 : -1;
  if (entity.kind === "line")
    return { x: (entity.end.x - entity.start.x) * sign, y: (entity.end.y - entity.start.y) * sign };
  const sweep = entity.sweepDirection === "positive" ? sign : -sign;
  return { x: -(point.y - entity.center.y) * sweep, y: (point.x - entity.center.x) * sweep };
}

function cornerSweep(
  entity: Extract<PathEntity, { kind: "line" | "arc" }>,
  direction: ContourDirection,
  from: SketchPoint,
  center: SketchPoint,
) {
  const tangent = edgeTangent(entity, direction, from);
  return (from.x - center.x) * tangent.y - (from.y - center.y) * tangent.x > 0;
}

function isPathEntity(entity: ResolvedSketchEntity | undefined): entity is PathEntity {
  return entity?.kind === "line" || entity?.kind === "arc" || entity?.kind === "bezier";
}

function isRoundableEdge(
  entity: ResolvedSketchEntity | undefined,
): entity is Extract<PathEntity, { kind: "line" | "arc" }> {
  return entity?.kind === "line" || entity?.kind === "arc";
}

function moveTo(point: SketchPoint, format: (value: number) => string) {
  return `M ${pointData(point, format)}`;
}

function lineTo(point: SketchPoint, format: (value: number) => string) {
  return `L ${pointData(point, format)}`;
}

function arcTo(
  radius: number,
  largeArc: boolean,
  positiveSweep: boolean,
  end: SketchPoint,
  format: (value: number) => string,
) {
  return `A ${format(radius)} ${format(radius)} 0 ${largeArc ? 1 : 0} ${positiveSweep ? 1 : 0} ${pointData(end, format)}`;
}

function pointData(point: SketchPoint, format: (value: number) => string) {
  return `${format(point.x)} ${format(point.y)}`;
}
