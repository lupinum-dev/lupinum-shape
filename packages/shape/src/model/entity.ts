import type {
  ArcEntitySchema,
  BezierEntitySchema,
  CircleEntitySchema,
  EllipseEntitySchema,
  EntityAppearanceSchema,
  LineEntitySchema,
  SketchEntitySchema,
} from "../schema/shapeDocument";
import type { SketchPoint } from "./point";
import type { PointId } from "./ids";

export const nodeKinds = [
  "start",
  "end",
  "center",
  "midpoint",
  "radius",
  "radiusX",
  "radiusY",
  "arcMid",
  "arcStart",
  "arcEnd",
  "bezierMid",
  "control1",
  "control2",
] as const;

export type NodeKind = (typeof nodeKinds)[number];

export const entityExportRoles = ["source", "final"] as const;

export type EntityExportRole = (typeof entityExportRoles)[number];
export type EffectiveEntityExportRole = "construction" | EntityExportRole;

export type EntityAppearance = EntityAppearanceSchema;
export type SketchEntity = SketchEntitySchema;
export type LineEntity = LineEntitySchema;
export type CircleEntity = CircleEntitySchema;
export type EllipseEntity = EllipseEntitySchema;
export type ArcEntity = ArcEntitySchema;
export type BezierEntity = BezierEntitySchema;
export type EntityBase = Pick<
  SketchEntity,
  "appearance" | "construction" | "exportRole" | "hidden" | "id" | "label" | "locked"
>;

export type ResolvedLineEntity = EntityBase & {
  readonly infinite?: true;
  readonly kind: "line";
  readonly startPointId: PointId;
  readonly endPointId: PointId;
  readonly start: SketchPoint;
  readonly end: SketchPoint;
};

export type ResolvedCircleEntity = EntityBase & {
  readonly kind: "circle";
  readonly centerPointId: PointId;
  readonly center: SketchPoint;
  readonly radius: number;
};

export type ResolvedEllipseEntity = EntityBase & {
  readonly kind: "ellipse";
  readonly centerPointId: PointId;
  readonly center: SketchPoint;
  readonly radiusX: number;
  readonly radiusY: number;
};

export type ResolvedArcEntity = EntityBase & {
  readonly kind: "arc";
  readonly centerPointId: PointId;
  readonly startPointId: PointId;
  readonly endPointId: PointId;
  readonly sweepDirection: "negative" | "positive";
  readonly center: SketchPoint;
  readonly start: SketchPoint;
  readonly end: SketchPoint;
  readonly radius: number;
  readonly startAngle: number;
  readonly endAngle: number;
};

export type ResolvedBezierEntity = EntityBase & {
  readonly kind: "bezier";
  readonly startPointId: PointId;
  readonly control1PointId: PointId;
  readonly control2PointId: PointId;
  readonly endPointId: PointId;
  readonly start: SketchPoint;
  readonly control1: SketchPoint;
  readonly control2: SketchPoint;
  readonly end: SketchPoint;
};

export type ResolvedSketchEntity =
  | ResolvedLineEntity
  | ResolvedCircleEntity
  | ResolvedEllipseEntity
  | ResolvedArcEntity
  | ResolvedBezierEntity;

export function entityPointIds(entity: SketchEntity): readonly PointId[] {
  switch (entity.kind) {
    case "line":
      return [entity.startPointId, entity.endPointId];
    case "circle":
    case "ellipse":
      return [entity.centerPointId];
    case "arc":
      return [entity.centerPointId, entity.startPointId, entity.endPointId];
    case "bezier":
      return [
        entity.startPointId,
        entity.control1PointId,
        entity.control2PointId,
        entity.endPointId,
      ];
  }
}

export function pointIdForEntityNode(entity: SketchEntity, node: NodeKind): PointId | null {
  if (entity.kind === "line") {
    return node === "start" ? entity.startPointId : node === "end" ? entity.endPointId : null;
  }
  if (entity.kind === "bezier") {
    return node === "start"
      ? entity.startPointId
      : node === "control1"
        ? entity.control1PointId
        : node === "control2"
          ? entity.control2PointId
          : node === "end"
            ? entity.endPointId
            : null;
  }
  if (entity.kind === "circle" || entity.kind === "ellipse") {
    return node === "center" ? entity.centerPointId : null;
  }
  if (entity.kind === "arc") {
    return node === "center"
      ? entity.centerPointId
      : node === "arcStart"
        ? entity.startPointId
        : node === "arcEnd"
          ? entity.endPointId
          : null;
  }
  return null;
}

export function entityExportRole(entity: EntityBase): EffectiveEntityExportRole {
  if (entity.construction) {
    return "construction";
  }
  return entity.exportRole ?? "final";
}

export function entityAppearance(entity: EntityBase): Required<EntityAppearance> {
  return {
    stroke: entity.appearance?.stroke ?? "currentColor",
    strokeWidth: entity.appearance?.strokeWidth ?? 1,
  };
}

export function isEntityHidden(entity: EntityBase) {
  return entity.hidden === true;
}

export function isEntityLocked(entity: EntityBase) {
  return entity.locked === true;
}
