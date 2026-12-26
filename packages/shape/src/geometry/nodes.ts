import { clonePoint, cubicBezierPoint, pointAtAngle } from "./transforms";
import { midpoint } from "./vector";
import type { SketchPoint } from "../model/point";
import type { NodeKind, ResolvedSketchEntity } from "../model/entity";

export function getNodePoint(entity: ResolvedSketchEntity, node: NodeKind): SketchPoint | null {
  if (entity.kind === "line") {
    if (node === "start") return clonePoint(entity.start);
    if (node === "end") return clonePoint(entity.end);
    if (node === "midpoint") return midpoint(entity.start, entity.end);
    return null;
  }

  if (entity.kind === "bezier") {
    if (node === "start") return clonePoint(entity.start);
    if (node === "control1") return clonePoint(entity.control1);
    if (node === "control2") return clonePoint(entity.control2);
    if (node === "end") return clonePoint(entity.end);
    if (node === "bezierMid") return cubicBezierPoint(entity, 0.5);
    if (node === "midpoint") return midpoint(entity.start, entity.end);
    return null;
  }

  if (entity.kind === "circle") {
    if (node === "center") return clonePoint(entity.center);
    if (node === "radius") return { x: entity.center.x + entity.radius, y: entity.center.y };
    return null;
  }

  if (entity.kind === "ellipse") {
    if (node === "center") return clonePoint(entity.center);
    if (node === "radiusX") return { x: entity.center.x + entity.radiusX, y: entity.center.y };
    if (node === "radiusY") return { x: entity.center.x, y: entity.center.y + entity.radiusY };
    return null;
  }

  if (node === "center") return clonePoint(entity.center);
  if (node === "radius") {
    return pointAtAngle(entity.center, entity.radius, (entity.startAngle + entity.endAngle) / 2);
  }
  if (node === "arcStart") return pointAtAngle(entity.center, entity.radius, entity.startAngle);
  if (node === "arcEnd") return pointAtAngle(entity.center, entity.radius, entity.endAngle);
  if (node === "arcMid") {
    return pointAtAngle(entity.center, entity.radius, (entity.startAngle + entity.endAngle) / 2);
  }

  return null;
}
