import type { CoreCommand } from "./commandHandler";
import { modelCoordinateTolerance } from "../geometry/numericPolicy";
import { resolveEntities } from "../model/resolveEntity";
import type { ShapeDocument } from "../model/shapeDocument";
import type { ResolvedSketchEntity } from "../model/entity";
import type { EntityId } from "../model/ids";
import type { SketchPoint } from "../model/point";
import { resolvedArcTravel } from "../geometry/arcSweep";
import { cubicBezierPoint, pointAtAngle } from "../geometry/transforms";
import { distance } from "../geometry/vector";
import {
  rebuildClosedContours,
  type DerivedContour,
  type ContourDirection,
} from "../geometry/connectivity";

const turn = 2 * Math.PI;

/**
 * Returns the next automatic connection or hole edit, with welding first.
 * Execute it against `after`, then call again with the original `before` and
 * the committed result until null. Include those transactions in the same undo step.
 */
export function followUpCommands(before: ShapeDocument, after: ShapeDocument): CoreCommand | null {
  return nextWeld(before, after) ?? nextHole(before, after);
}

/**
 * A new point that lands on an edge joins it, as in a Figma vector network:
 * the edge splits there, so the shapes on either side can be filled face by
 * face. Returns the next split, or null when no new point lies on an edge.
 */
function nextWeld(before: ShapeDocument, after: ShapeDocument): CoreCommand | null {
  const known = new Set(before.sketch.points.map((point) => point.id));
  const drawn = resolveEntities(after.sketch).filter((entity) => !entity.construction);
  const edges = drawn.flatMap((entity) =>
    entity.kind === "line" || entity.kind === "arc" || entity.kind === "bezier" ? [entity] : [],
  );
  const circles = drawn.flatMap((entity) => (entity.kind === "circle" ? [entity] : []));
  const ends = new Set(edges.flatMap((edge) => [edge.startPointId, edge.endPointId]));
  for (const point of after.sketch.points) {
    if (known.has(point.id) || !ends.has(point.id)) continue;
    const tolerance = modelCoordinateTolerance([point]);
    // Another edge ends on the same spot (a split can make one there): one point.
    const twin = after.sketch.points.find(
      (other) =>
        other.id !== point.id &&
        ends.has(other.id) &&
        Math.abs(other.x - point.x) <= tolerance &&
        Math.abs(other.y - point.y) <= tolerance,
    );
    if (twin) return { payload: { keep: twin.id, remove: point.id }, type: "mergePoints" };
    for (const edge of edges) {
      if (edge.startPointId === point.id || edge.endPointId === point.id) continue;
      const nearest = nearestOnEntity(point, edge);
      if (nearest.distance > tolerance) continue;
      const parameter =
        edge.kind === "arc"
          ? (((((edge.sweepDirection === "positive" ? 1 : -1) *
              (nearest.parameter - edge.startAngle)) %
              turn) +
              turn) %
              turn) /
            Math.abs(edge.endAngle - edge.startAngle)
          : nearest.parameter;
      if (parameter <= 1e-9 || parameter >= 1 - 1e-9) continue;
      return {
        payload: { entityId: edge.id, parameter, splitPointId: point.id },
        type: "splitEdge",
      };
    }
    // A circle splits at the angle of the point, measured from the positive x axis.
    for (const circle of circles) {
      if (
        Math.abs(Math.hypot(point.x - circle.center.x, point.y - circle.center.y) - circle.radius) >
        tolerance
      )
        continue;
      const angle = Math.atan2(point.y - circle.center.y, point.x - circle.center.x);
      return {
        payload: {
          entityId: circle.id,
          parameter: (((angle / turn) % 1) + 1) % 1,
          splitPointId: point.id,
        },
        type: "splitEdge",
      };
    }
  }
  return null;
}

type PathEdge = Extract<ResolvedSketchEntity, { kind: "line" | "arc" | "bezier" }>;

function nearestOnEntity(point: SketchPoint, edge: PathEdge) {
  if (edge.kind === "line") {
    const dx = edge.end.x - edge.start.x;
    const dy = edge.end.y - edge.start.y;
    const squared = dx * dx + dy * dy;
    const parameter =
      squared === 0
        ? 0
        : Math.min(
            1,
            Math.max(0, ((point.x - edge.start.x) * dx + (point.y - edge.start.y) * dy) / squared),
          );
    return {
      parameter,
      distance: distance(point, {
        x: edge.start.x + dx * parameter,
        y: edge.start.y + dy * parameter,
      }),
    };
  }
  if (edge.kind === "arc") {
    const angle = Math.atan2(point.y - edge.center.y, point.x - edge.center.x);
    const span = resolvedArcTravel(edge, edge.endAngle);
    if (resolvedArcTravel(edge, angle) <= (span < 1e-9 ? turn : span) + 1e-9) {
      return {
        parameter: angle,
        distance: distance(point, pointAtAngle(edge.center, edge.radius, angle)),
      };
    }
    const toStart = distance(point, edge.start);
    const toEnd = distance(point, edge.end);
    return toStart <= toEnd
      ? { parameter: edge.startAngle, distance: toStart }
      : { parameter: edge.endAngle, distance: toEnd };
  }
  let best = { distance: Number.POSITIVE_INFINITY, parameter: 0 };
  for (let index = 0; index <= 48; index += 1) {
    const parameter = index / 48;
    const gap = distance(point, cubicBezierPoint(edge, parameter));
    if (gap < best.distance) best = { distance: gap, parameter };
  }
  let low = Math.max(0, best.parameter - 1 / 48);
  let high = Math.min(1, best.parameter + 1 / 48);
  for (let step = 0; step < 60; step += 1) {
    const a = low + (high - low) / 3;
    const b = high - (high - low) / 3;
    if (distance(point, cubicBezierPoint(edge, a)) < distance(point, cubicBezierPoint(edge, b)))
      high = b;
    else low = a;
  }
  const parameter = (low + high) / 2;
  const gap = distance(point, cubicBezierPoint(edge, parameter));
  return gap < best.distance ? { distance: gap, parameter } : best;
}

function loopKey(loop: DerivedContour) {
  return [...loop.entityIds].sort().join(" ");
}

function nextHole(before: ShapeDocument, after: ShapeDocument): CoreCommand | null {
  // Preserve drawing-only adoption: an unrelated edit does not change fill intent.
  if (
    after.sketch.regions.length === 0 ||
    after.sketch.entities.length <= before.sketch.entities.length
  )
    return null;
  const drawn = (document: ShapeDocument) =>
    resolveEntities(document.sketch).filter((entity) => !entity.hidden && !entity.construction);
  const known = new Set(rebuildClosedContours(drawn(before)).contours.map(loopKey));
  const entities = drawn(after);
  const byId = new Map(entities.map((entity) => [entity.id, entity]));
  const loops = rebuildClosedContours(entities).contours;
  const fresh = loops.filter((loop) => !known.has(loopKey(loop)));
  if (fresh.length === 0) return null;
  const seededLoop = (id: EntityId, direction?: ContourDirection) => {
    const matches = loops.filter((loop) =>
      loop.edges.some(
        (edge) => edge.entityId === id && (!direction || edge.direction === direction),
      ),
    );
    return matches.length === 1 ? matches[0] : undefined;
  };
  // Keep Studio's sampling resolution so containment and area comparisons
  // preserve the drawing behavior during this ownership change.
  const polygons = new Map(loops.map((loop) => [loop, sampleContour(loop, byId)]));
  const area = (loop: DerivedContour) => {
    const points = polygons.get(loop)!;
    let sum = 0;
    for (let index = 0; index < points.length; index += 1) {
      const a = points[index]!;
      const b = points[(index + 1) % points.length]!;
      sum += a.x * b.y - b.x * a.y;
    }
    return Math.abs(sum / 2);
  };
  const inside = (outer: DerivedContour, inner: DerivedContour) =>
    inner.entityIds.every((id) => {
      const entity = byId.get(id);
      if (!entity) return false;
      const probe =
        entity.kind === "line" || entity.kind === "bezier" || entity.kind === "arc"
          ? entity.start
          : { x: entity.center.x + ("radius" in entity ? entity.radius : 0), y: entity.center.y };
      return polygonContains(polygons.get(outer)!, probe);
    });
  for (const region of after.sketch.regions) {
    if (region.area) continue;
    const outer = seededLoop(region.outerSeedEntityId, region.outerSeedDirection);
    if (!outer) continue;
    const holes = region.holeSeedEntityIds.flatMap((id) => seededLoop(id) ?? []);
    const added = fresh.filter(
      (loop) =>
        loop !== outer &&
        area(loop) < area(outer) &&
        !loop.pointIds.some((id) => outer.pointIds.some((other) => other === id)) &&
        inside(outer, loop) &&
        !holes.some((hole) => hole === loop || inside(hole, loop)),
    );
    if (added.length === 0) continue;
    const seed = (loop: DerivedContour) =>
      (
        loop.edges.find(
          (edge) =>
            !loops.some((other) => other !== loop && other.entityIds.includes(edge.entityId)),
        ) ?? loop.edges[0]!
      ).entityId;
    return {
      type: "setRegionIntent",
      payload: {
        fill: region.fill,
        fillRule: region.fillRule,
        holeSeedEntityIds: [...region.holeSeedEntityIds, ...added.map(seed)],
        outerSeedEntityId: region.outerSeedEntityId,
        ...(region.outerSeedDirection ? { outerSeedDirection: region.outerSeedDirection } : {}),
        regionId: region.id,
      },
    };
  }
  return null;
}

function sampleContour(contour: DerivedContour, byId: ReadonlyMap<EntityId, ResolvedSketchEntity>) {
  const samples: SketchPoint[] = [];
  for (const edge of contour.edges) {
    const entity = byId.get(edge.entityId);
    if (!entity) continue;
    const local: SketchPoint[] = [];
    if (entity.kind === "line") local.push(entity.start, entity.end);
    else if (entity.kind === "circle") {
      for (let index = 0; index < 32; index += 1)
        local.push(pointAtAngle(entity.center, entity.radius, (index / 32) * turn));
    } else if (entity.kind === "arc") {
      const direction = entity.sweepDirection === "positive" ? 1 : -1;
      const raw = direction * (entity.endAngle - entity.startAngle);
      const span = ((raw % turn) + turn) % turn || turn;
      for (let index = 0; index <= 16; index += 1)
        local.push(
          pointAtAngle(
            entity.center,
            entity.radius,
            entity.startAngle + direction * span * (index / 16),
          ),
        );
    } else if (entity.kind === "bezier") {
      for (let index = 0; index <= 16; index += 1) local.push(cubicBezierPoint(entity, index / 16));
    }
    if (edge.direction === "reverse") local.reverse();
    samples.push(...local);
  }
  return samples;
}

function polygonContains(polygon: readonly SketchPoint[], point: SketchPoint) {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const a = polygon[index]!;
    const b = polygon[previous]!;
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    )
      inside = !inside;
  }
  return inside;
}
