import type { SketchConstraint } from "./constraint";
import type { SketchDimension } from "./dimension";
import type { EntityBase } from "./entity";
import type { PointId } from "./ids";
import type { SketchPointRecord } from "./point";
import { cloneSketchRegion, cloneSketchConstraint, type SketchState } from "./sketch";
import type { SketchRegion } from "./region";

type MutableEntityBase = EntityBase;

export type MutableSketchEntity = MutableEntityBase &
  (
    | { kind: "line"; infinite?: true; startPointId: PointId; endPointId: PointId }
    | { kind: "circle"; centerPointId: PointId; radius: number }
    | { kind: "ellipse"; centerPointId: PointId; radiusX: number; radiusY: number }
    | {
        kind: "arc";
        centerPointId: PointId;
        startPointId: PointId;
        endPointId: PointId;
        sweepDirection: "negative" | "positive";
      }
    | {
        kind: "bezier";
        startPointId: PointId;
        control1PointId: PointId;
        control2PointId: PointId;
        endPointId: PointId;
      }
  );

export type MutableSketchConstraint = SketchConstraint;

export type MutableSketchDimension = SketchDimension;

/** Private working representation. Durable documents remain deeply readonly. */
export type MutableSketchState = {
  points: SketchPointRecord[];
  entities: MutableSketchEntity[];
  constraints: MutableSketchConstraint[];
  dimensions: MutableSketchDimension[];
  regions: SketchRegion[];
};

export function createMutableSketchDraft(sketch: SketchState): MutableSketchState {
  return {
    points: sketch.points.map((point) => ({ ...point })),
    constraints: sketch.constraints.map(cloneSketchConstraint),
    dimensions: sketch.dimensions.map((dimension) => ({ ...dimension })),
    entities: sketch.entities.map(cloneEntity),
    regions: sketch.regions.map(cloneSketchRegion),
  };
}

function cloneEntity(entity: SketchState["entities"][number]): MutableSketchEntity {
  const base: MutableEntityBase = {
    id: entity.id,
    construction: entity.construction,
    ...(entity.appearance === undefined ? {} : { appearance: { ...entity.appearance } }),
    ...(entity.exportRole === undefined ? {} : { exportRole: entity.exportRole }),
    ...(entity.hidden === undefined ? {} : { hidden: entity.hidden }),
    ...(entity.locked === undefined ? {} : { locked: entity.locked }),
    ...(entity.label === undefined ? {} : { label: entity.label }),
  };

  switch (entity.kind) {
    case "line":
      return {
        ...base,
        kind: "line",
        ...(entity.infinite ? { infinite: entity.infinite } : {}),
        startPointId: entity.startPointId,
        endPointId: entity.endPointId,
      };
    case "circle":
      return {
        ...base,
        kind: "circle",
        centerPointId: entity.centerPointId,
        radius: entity.radius,
      };
    case "ellipse":
      return {
        ...base,
        kind: "ellipse",
        centerPointId: entity.centerPointId,
        radiusX: entity.radiusX,
        radiusY: entity.radiusY,
      };
    case "arc":
      return {
        ...base,
        kind: "arc",
        centerPointId: entity.centerPointId,
        startPointId: entity.startPointId,
        endPointId: entity.endPointId,
        sweepDirection: entity.sweepDirection,
      };
    case "bezier":
      return {
        ...base,
        kind: "bezier",
        startPointId: entity.startPointId,
        control1PointId: entity.control1PointId,
        control2PointId: entity.control2PointId,
        endPointId: entity.endPointId,
      };
  }
}
