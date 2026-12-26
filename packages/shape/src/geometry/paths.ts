import type { ResolvedArcEntity, ResolvedBezierEntity } from "../model/entity";
import { pointAtAngle } from "./transforms";
import { resolvedArcSpan } from "./arcSweep";

export function arcPath(entity: ResolvedArcEntity) {
  const start = pointAtAngle(entity.center, entity.radius, entity.startAngle);
  const end = pointAtAngle(entity.center, entity.radius, entity.endAngle);
  const largeArc = resolvedArcSpan(entity) > Math.PI ? 1 : 0;
  const sweep = entity.sweepDirection === "positive" ? 1 : 0;

  return `M ${start.x} ${start.y} A ${entity.radius} ${entity.radius} 0 ${largeArc} ${sweep} ${end.x} ${end.y}`;
}

export function bezierPath(entity: ResolvedBezierEntity) {
  return `M ${entity.start.x} ${entity.start.y} C ${entity.control1.x} ${entity.control1.y} ${entity.control2.x} ${entity.control2.y} ${entity.end.x} ${entity.end.y}`;
}
