import { resolvedArcSpan } from "./arcSweep";
import type {
  ResolvedBezierEntity,
  ResolvedLineEntity,
  ResolvedSketchEntity,
} from "../model/entity";
import type { SketchPoint } from "../model/point";

export function clonePoint(point: SketchPoint): SketchPoint {
  return { x: point.x, y: point.y };
}

export function angleBetween(center: SketchPoint, point: SketchPoint) {
  return Math.atan2(point.y - center.y, point.x - center.x);
}

export function pointAtAngle(center: SketchPoint, radius: number, angle: number): SketchPoint {
  return {
    x: center.x + Math.cos(angle) * radius,
    y: center.y + Math.sin(angle) * radius,
  };
}

export function normalizeAngle(angle: number) {
  let normalized = angle;
  while (normalized <= -Math.PI) {
    normalized += Math.PI * 2;
  }
  while (normalized > Math.PI) {
    normalized -= Math.PI * 2;
  }
  return normalized;
}

export function lineAngle(line: ResolvedLineEntity) {
  return angleBetween(line.start, line.end);
}

export function entityCenter(entity: ResolvedSketchEntity): SketchPoint {
  if (entity.kind === "line" || entity.kind === "bezier") {
    return {
      x: (entity.start.x + entity.end.x) / 2,
      y: (entity.start.y + entity.end.y) / 2,
    };
  }
  if (entity.kind === "circle" || entity.kind === "ellipse") {
    return clonePoint(entity.center);
  }
  const half = resolvedArcSpan(entity) / 2;
  return pointAtAngle(
    entity.center,
    entity.radius,
    entity.startAngle + (entity.sweepDirection === "positive" ? half : -half),
  );
}

export function includedLineAngle(first: ResolvedLineEntity, second: ResolvedLineEntity) {
  const angle = Math.abs(normalizeAngle(lineAngle(second) - lineAngle(first)));
  return angle > Math.PI ? Math.PI * 2 - angle : angle;
}

export function mirrorPoint(point: SketchPoint, axis: ResolvedLineEntity): SketchPoint {
  const dx = axis.end.x - axis.start.x;
  const dy = axis.end.y - axis.start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) {
    return clonePoint(point);
  }
  const t = ((point.x - axis.start.x) * dx + (point.y - axis.start.y) * dy) / lengthSquared;
  const projection = {
    x: axis.start.x + t * dx,
    y: axis.start.y + t * dy,
  };
  return {
    x: projection.x * 2 - point.x,
    y: projection.y * 2 - point.y,
  };
}

export function cubicBezierPoint(
  entity: Pick<ResolvedBezierEntity, "start" | "control1" | "control2" | "end">,
  t: number,
): SketchPoint {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;

  return {
    x:
      mt2 * mt * entity.start.x +
      3 * mt2 * t * entity.control1.x +
      3 * mt * t2 * entity.control2.x +
      t2 * t * entity.end.x,
    y:
      mt2 * mt * entity.start.y +
      3 * mt2 * t * entity.control1.y +
      3 * mt * t2 * entity.control2.y +
      t2 * t * entity.end.y,
  };
}
