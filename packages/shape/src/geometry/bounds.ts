import type { SketchPoint } from "../model/point";
import type { ResolvedBezierEntity, ResolvedSketchEntity } from "../model/entity";
import { cubicBezierPoint, pointAtAngle } from "./transforms";
import { modelParameterTolerance } from "./numericPolicy";
import { resolvedArcSpan, resolvedArcTravel, type ResolvedArcSweep } from "./arcSweep";

export type Bounds = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
};

const cardinalAngles = [0, Math.PI / 2, Math.PI, -Math.PI / 2];

type GeometryBoundsInput =
  | { kind: "line"; start: SketchPoint; end: SketchPoint }
  | { kind: "circle"; center: SketchPoint; radius: number }
  | { kind: "ellipse"; center: SketchPoint; radiusX: number; radiusY: number }
  | ({ kind: "arc"; center: SketchPoint; radius: number } & ResolvedArcSweep)
  | Pick<ResolvedBezierEntity, "kind" | "start" | "control1" | "control2" | "end">;

export function computeEntityBounds(entity: GeometryBoundsInput): Bounds {
  if (entity.kind === "line") {
    return pointsBounds([entity.start, entity.end]);
  }

  if (entity.kind === "circle") {
    return {
      minX: entity.center.x - entity.radius,
      minY: entity.center.y - entity.radius,
      maxX: entity.center.x + entity.radius,
      maxY: entity.center.y + entity.radius,
    };
  }

  if (entity.kind === "ellipse") {
    return {
      minX: entity.center.x - entity.radiusX,
      minY: entity.center.y - entity.radiusY,
      maxX: entity.center.x + entity.radiusX,
      maxY: entity.center.y + entity.radiusY,
    };
  }

  if (entity.kind === "arc") {
    const points = [
      pointAtAngle(entity.center, entity.radius, entity.startAngle),
      pointAtAngle(entity.center, entity.radius, entity.endAngle),
    ];

    for (const angle of cardinalAngles) {
      if (angleInArcSweep(angle, entity)) {
        points.push(pointAtAngle(entity.center, entity.radius, angle));
      }
    }

    return pointsBounds(points);
  }

  return bezierBounds(entity);
}

export function computeEntitiesBounds(entities: ResolvedSketchEntity[]) {
  let bounds: Bounds | null = null;

  for (const entity of entities) {
    bounds = mergeBounds(bounds, computeEntityBounds(entity));
  }

  return bounds;
}

export function pointsBounds(points: SketchPoint[]): Bounds {
  return points.reduce(
    (bounds, point) => ({
      minX: Math.min(bounds.minX, point.x),
      minY: Math.min(bounds.minY, point.y),
      maxX: Math.max(bounds.maxX, point.x),
      maxY: Math.max(bounds.maxY, point.y),
    }),
    {
      minX: Infinity,
      minY: Infinity,
      maxX: -Infinity,
      maxY: -Infinity,
    },
  );
}

export function mergeBounds(current: Bounds | null, next: Bounds) {
  if (!current) {
    return next;
  }

  return {
    minX: Math.min(current.minX, next.minX),
    minY: Math.min(current.minY, next.minY),
    maxX: Math.max(current.maxX, next.maxX),
    maxY: Math.max(current.maxY, next.maxY),
  };
}

export function paddedBounds(bounds: Bounds, padding: number) {
  return {
    minX: bounds.minX - padding,
    minY: bounds.minY - padding,
    maxX: bounds.maxX + padding,
    maxY: bounds.maxY + padding,
  };
}

function bezierBounds(
  entity: Pick<ResolvedBezierEntity, "start" | "control1" | "control2" | "end">,
) {
  const tValues = new Set([0, 1]);

  cubicExtrema(entity.start.x, entity.control1.x, entity.control2.x, entity.end.x).forEach((t) =>
    tValues.add(t),
  );
  cubicExtrema(entity.start.y, entity.control1.y, entity.control2.y, entity.end.y).forEach((t) =>
    tValues.add(t),
  );

  return pointsBounds([...tValues].map((t) => cubicBezierPoint(entity, t)));
}

function cubicExtrema(p0: number, p1: number, p2: number, p3: number) {
  const a = -p0 + 3 * p1 - 3 * p2 + p3;
  const b = 2 * (p0 - 2 * p1 + p2);
  const c = p1 - p0;

  if (Math.abs(a) <= modelParameterTolerance) {
    if (Math.abs(b) <= modelParameterTolerance) {
      return [];
    }

    const t = -c / b;
    return t > 0 && t < 1 ? [t] : [];
  }

  const discriminant = b * b - 4 * a * c;

  if (discriminant < 0) {
    return [];
  }

  const root = Math.sqrt(discriminant);
  return [(-b + root) / (2 * a), (-b - root) / (2 * a)].filter((t) => t > 0 && t < 1);
}

function angleInArcSweep(angle: number, arc: ResolvedArcSweep) {
  const span = resolvedArcSpan(arc);
  return resolvedArcTravel(arc, angle) <= span + modelParameterTolerance;
}
