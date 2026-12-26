import type { ResolvedArcEntity, ResolvedSketchEntity, SketchPoint } from "@lupinum/shape/model";
import {
  intersectCircles,
  intersectInfiniteLineArc,
  intersectInfiniteLineCircle,
  intersectArcs,
  intersectCircleArc,
} from "@lupinum/shape/geometry";

const turn = Math.PI * 2;

export function dist(a: SketchPoint, b: SketchPoint) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function sub(a: SketchPoint, b: SketchPoint): SketchPoint {
  return { x: a.x - b.x, y: a.y - b.y };
}

export function add(a: SketchPoint, b: SketchPoint): SketchPoint {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function scale(a: SketchPoint, factor: number): SketchPoint {
  return { x: a.x * factor, y: a.y * factor };
}

export function lerp(a: SketchPoint, b: SketchPoint, t: number): SketchPoint {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

export function normalize(a: SketchPoint): SketchPoint {
  const length = Math.hypot(a.x, a.y);
  return length === 0 ? { x: 0, y: 0 } : { x: a.x / length, y: a.y / length };
}

export function cross(a: SketchPoint, b: SketchPoint) {
  return a.x * b.y - a.y * b.x;
}

export function polar(origin: SketchPoint, length: number, angle: number): SketchPoint {
  return { x: origin.x + Math.cos(angle) * length, y: origin.y + Math.sin(angle) * length };
}

export function angleOf(from: SketchPoint, to: SketchPoint) {
  return Math.atan2(to.y - from.y, to.x - from.x);
}

export function positiveAngle(angle: number) {
  const value = angle % turn;
  return value < 0 ? value + turn : value;
}

/** Directional travel from an arc's start to `angle`, following its sweep. */
export function arcTravel(arc: ResolvedArcEntity, angle: number) {
  return positiveAngle(
    arc.sweepDirection === "positive" ? angle - arc.startAngle : arc.startAngle - angle,
  );
}

export function arcSpan(arc: ResolvedArcEntity) {
  const span = arcTravel(arc, arc.endAngle);
  return span < 1e-9 ? turn : span;
}

export function arcContainsAngle(arc: ResolvedArcEntity, angle: number) {
  return arcTravel(arc, angle) <= arcSpan(arc) + 1e-9;
}

export function arcMidpoint(arc: ResolvedArcEntity): SketchPoint {
  const direction = arc.sweepDirection === "positive" ? 1 : -1;
  return polar(arc.center, arc.radius, arc.startAngle + (direction * arcSpan(arc)) / 2);
}

export function bezierPoint(
  entity: Extract<ResolvedSketchEntity, { kind: "bezier" }>,
  t: number,
): SketchPoint {
  const u = 1 - t;
  return {
    x:
      u * u * u * entity.start.x +
      3 * u * u * t * entity.control1.x +
      3 * u * t * t * entity.control2.x +
      t * t * t * entity.end.x,
    y:
      u * u * u * entity.start.y +
      3 * u * u * t * entity.control1.y +
      3 * u * t * t * entity.control2.y +
      t * t * t * entity.end.y,
  };
}

export type NearestOnEntity = {
  readonly point: SketchPoint;
  readonly distance: number;
  /** Line: 0..1 along start→end. Others: an entity-specific parameter. */
  readonly parameter: number;
};

export function nearestOnSegment(point: SketchPoint, start: SketchPoint, end: SketchPoint) {
  const direction = sub(end, start);
  const lengthSquared = direction.x ** 2 + direction.y ** 2;
  const t =
    lengthSquared === 0
      ? 0
      : Math.min(
          1,
          Math.max(
            0,
            ((point.x - start.x) * direction.x + (point.y - start.y) * direction.y) / lengthSquared,
          ),
        );
  const nearest = lerp(start, end, t);
  return { distance: dist(point, nearest), parameter: t, point: nearest };
}

export function nearestOnInfiniteLine(point: SketchPoint, start: SketchPoint, end: SketchPoint) {
  const direction = sub(end, start);
  const lengthSquared = direction.x ** 2 + direction.y ** 2;
  const t =
    lengthSquared === 0
      ? 0
      : ((point.x - start.x) * direction.x + (point.y - start.y) * direction.y) / lengthSquared;
  const nearest = lerp(start, end, t);
  return { distance: dist(point, nearest), parameter: t, point: nearest };
}

export function nearestOnEntity(
  point: SketchPoint,
  entity: ResolvedSketchEntity,
  infiniteHelpers = false,
): NearestOnEntity {
  switch (entity.kind) {
    case "line":
      return infiniteHelpers && entity.construction && entity.infinite === true
        ? nearestOnInfiniteLine(point, entity.start, entity.end)
        : nearestOnSegment(point, entity.start, entity.end);
    case "circle": {
      const angle = angleOf(entity.center, point);
      const nearest = polar(entity.center, entity.radius, angle);
      return { distance: dist(point, nearest), parameter: angle, point: nearest };
    }
    case "ellipse": {
      const angle = Math.atan2(
        (point.y - entity.center.y) / entity.radiusY,
        (point.x - entity.center.x) / entity.radiusX,
      );
      const nearest = {
        x: entity.center.x + Math.cos(angle) * entity.radiusX,
        y: entity.center.y + Math.sin(angle) * entity.radiusY,
      };
      return { distance: dist(point, nearest), parameter: angle, point: nearest };
    }
    case "arc": {
      const angle = angleOf(entity.center, point);
      if (arcContainsAngle(entity, angle)) {
        const nearest = polar(entity.center, entity.radius, angle);
        return { distance: dist(point, nearest), parameter: angle, point: nearest };
      }
      const toStart = dist(point, entity.start);
      const toEnd = dist(point, entity.end);
      return toStart <= toEnd
        ? { distance: toStart, parameter: entity.startAngle, point: entity.start }
        : { distance: toEnd, parameter: entity.endAngle, point: entity.end };
    }
    case "bezier": {
      let best = { distance: Number.POSITIVE_INFINITY, parameter: 0, point: entity.start };
      for (let index = 0; index <= 48; index += 1) {
        const t = index / 48;
        const candidate = bezierPoint(entity, t);
        const distance = dist(point, candidate);
        if (distance < best.distance) best = { distance, parameter: t, point: candidate };
      }
      // Narrow down around the best sample, so a point placed there lies on the curve.
      let low = Math.max(0, best.parameter - 1 / 48);
      let high = Math.min(1, best.parameter + 1 / 48);
      for (let step = 0; step < 60; step += 1) {
        const a = low + (high - low) / 3;
        const b = high - (high - low) / 3;
        if (dist(point, bezierPoint(entity, a)) < dist(point, bezierPoint(entity, b))) high = b;
        else low = a;
      }
      const t = (low + high) / 2;
      const refined = bezierPoint(entity, t);
      const distance = dist(point, refined);
      return distance < best.distance ? { distance, parameter: t, point: refined } : best;
    }
  }
}

export function entityMidpoint(entity: ResolvedSketchEntity): SketchPoint {
  switch (entity.kind) {
    case "line":
      return lerp(entity.start, entity.end, 0.5);
    case "circle":
      return polar(entity.center, entity.radius, Math.PI / 4);
    case "ellipse":
      return {
        x: entity.center.x + entity.radiusX * 0.7071,
        y: entity.center.y + entity.radiusY * 0.7071,
      };
    case "arc":
      return arcMidpoint(entity);
    case "bezier":
      return bezierPoint(entity, 0.5);
  }
}

/** Outward-ish unit normal at the entity's label anchor, in model space. */
export function entityNormal(entity: ResolvedSketchEntity): SketchPoint {
  switch (entity.kind) {
    case "line": {
      const direction = normalize(sub(entity.end, entity.start));
      return { x: -direction.y, y: direction.x };
    }
    case "bezier": {
      const direction = normalize(sub(bezierPoint(entity, 0.52), bezierPoint(entity, 0.48)));
      return { x: -direction.y, y: direction.x };
    }
    default:
      return normalize(sub(entityMidpoint(entity), entity.center));
  }
}

type Curve =
  | {
      readonly kind: "line";
      readonly start: SketchPoint;
      readonly end: SketchPoint;
      readonly infinite: boolean;
    }
  | { readonly kind: "circle"; readonly center: SketchPoint; readonly radius: number }
  | { readonly kind: "arc"; readonly entity: ResolvedArcEntity };

function curveOf(entity: ResolvedSketchEntity, infiniteHelpers: boolean): Curve | null {
  switch (entity.kind) {
    case "line":
      return {
        end: entity.end,
        infinite: infiniteHelpers && entity.construction && entity.infinite === true,
        kind: "line",
        start: entity.start,
      };
    case "circle":
      return { center: entity.center, kind: "circle", radius: entity.radius };
    case "arc":
      return { entity, kind: "arc" };
    default:
      return null;
  }
}

function lineLineIntersection(
  a: Extract<Curve, { kind: "line" }>,
  b: Extract<Curve, { kind: "line" }>,
): SketchPoint[] {
  const r = sub(a.end, a.start);
  const s = sub(b.end, b.start);
  const denominator = cross(r, s);
  if (Math.abs(denominator) < 1e-12) return [];
  const qp = sub(b.start, a.start);
  const t = cross(qp, s) / denominator;
  const u = cross(qp, r) / denominator;
  const within = (value: number, infinite: boolean) =>
    infinite || (value >= -1e-9 && value <= 1 + 1e-9);
  return within(t, a.infinite) && within(u, b.infinite) ? [lerp(a.start, a.end, t)] : [];
}

type HitResult<Hit> =
  | { readonly kind: "intersections"; readonly hits: readonly Hit[] }
  | { readonly kind: "tangent"; readonly hit: Hit }
  | { readonly kind: "degenerate" | "miss" | "overlap" | "unsupported" };

function hitsOf<Hit>(result: HitResult<Hit>): readonly Hit[] {
  if (result.kind === "intersections") return result.hits;
  if (result.kind === "tangent") return [result.hit];
  return [];
}

function onLine(line: Extract<Curve, { kind: "line" }>, parameter: number) {
  return line.infinite || (parameter >= -1e-9 && parameter <= 1 + 1e-9);
}

function lineCircleIntersection(
  line: Extract<Curve, { kind: "line" }>,
  circle: { readonly center: SketchPoint; readonly radius: number },
): SketchPoint[] {
  return hitsOf(intersectInfiniteLineCircle({ end: line.end, start: line.start }, circle))
    .filter((hit) => onLine(line, hit.segmentParameter))
    .map((hit) => hit.point);
}

function lineArcIntersection(
  line: Extract<Curve, { kind: "line" }>,
  arc: ResolvedArcEntity,
): SketchPoint[] {
  return hitsOf(intersectInfiniteLineArc({ end: line.end, start: line.start }, arcShape(arc)))
    .filter((hit) => onLine(line, hit.segmentParameter))
    .map((hit) => hit.point);
}

function arcShape(arc: ResolvedArcEntity) {
  return {
    center: arc.center,
    endAngle: arc.endAngle,
    radius: arc.radius,
    startAngle: arc.startAngle,
    sweepDirection: arc.sweepDirection,
  };
}

/** All intersection points between two entities; flagged helper lines may count as infinite. */
export function intersectEntities(
  first: ResolvedSketchEntity,
  second: ResolvedSketchEntity,
  infiniteHelpers = true,
): SketchPoint[] {
  const a = curveOf(first, infiniteHelpers);
  const b = curveOf(second, infiniteHelpers);
  if (!a || !b) return [];
  if (a.kind === "line" && b.kind === "line") return lineLineIntersection(a, b);
  if (a.kind === "line" && b.kind === "circle") return lineCircleIntersection(a, b);
  if (a.kind === "circle" && b.kind === "line") return lineCircleIntersection(b, a);
  if (a.kind === "line" && b.kind === "arc") return lineArcIntersection(a, b.entity);
  if (a.kind === "arc" && b.kind === "line") return lineArcIntersection(b, a.entity);
  if (a.kind === "circle" && b.kind === "circle")
    return hitsOf(intersectCircles(a, b)).map((hit) => hit.point);
  if (a.kind === "circle" && b.kind === "arc")
    return hitsOf(intersectCircleArc(a, arcShape(b.entity))).map((hit) => hit.point);
  if (a.kind === "arc" && b.kind === "circle")
    return hitsOf(intersectCircleArc(b, arcShape(a.entity))).map((hit) => hit.point);
  if (a.kind === "arc" && b.kind === "arc")
    return hitsOf(intersectArcs(arcShape(a.entity), arcShape(b.entity))).map((hit) => hit.point);
  return [];
}

/** Where the infinite line through `start` and `end` crosses an entity. */
export function infiniteLineCrossings(
  start: SketchPoint,
  end: SketchPoint,
  entity: ResolvedSketchEntity,
): SketchPoint[] {
  const line = { end, infinite: true, kind: "line" as const, start };
  const curve = curveOf(entity, true);
  if (!curve) return [];
  if (curve.kind === "line") return lineLineIntersection(line, curve);
  if (curve.kind === "circle") return lineCircleIntersection(line, curve);
  return lineArcIntersection(line, curve.entity);
}

/** Clips an infinite line through two points to a box; used to draw helpers edge to edge. */
export function clipInfiniteLine(
  start: SketchPoint,
  end: SketchPoint,
  box: { minX: number; minY: number; maxX: number; maxY: number },
): [SketchPoint, SketchPoint] | null {
  const direction = sub(end, start);
  if (Math.hypot(direction.x, direction.y) < 1e-12) return null;
  let t0 = Number.NEGATIVE_INFINITY;
  let t1 = Number.POSITIVE_INFINITY;
  const clip = (p: number, q: number) => {
    if (Math.abs(p) < 1e-15) return q >= 0;
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r);
    else t1 = Math.min(t1, r);
    return true;
  };
  if (
    !clip(-direction.x, start.x - box.minX) ||
    !clip(direction.x, box.maxX - start.x) ||
    !clip(-direction.y, start.y - box.minY) ||
    !clip(direction.y, box.maxY - start.y)
  )
    return null;
  if (t0 > t1 || !Number.isFinite(t0) || !Number.isFinite(t1)) return null;
  return [lerp(start, end, t0), lerp(start, end, t1)];
}

export function formatNumber(value: number, digits = 2) {
  const rounded = Number(value.toFixed(digits));
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

/**
 * Angles people type and read run counter-clockwise on screen, as in CAD.
 * Model space has y down, so the screen angle is the negated model angle.
 */
export function screenAngleOf(from: SketchPoint, to: SketchPoint) {
  return positiveAngle(-angleOf(from, to));
}

export function degrees(radians: number) {
  return (radians * 180) / Math.PI;
}

export function radians(degreesValue: number) {
  return (degreesValue * Math.PI) / 180;
}
