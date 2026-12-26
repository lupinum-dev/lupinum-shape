import type { SketchConstraint } from "./constraint";
import type { SketchDimension } from "./dimension";
import type { SketchEntity } from "./entity";
import type { SketchPointRecord } from "./point";
import type { SketchState } from "./sketch";

export type SketchIndex<TEntity = SketchEntity> = {
  constraintsById: Map<string, SketchConstraint>;
  dimensionsById: Map<string, SketchDimension>;
  entitiesById: Map<string, TEntity>;
  pointsById: Map<string, SketchPointRecord>;
};

export function createSketchIndex(state: SketchState): SketchIndex {
  return {
    constraintsById: new Map(state.constraints.map((constraint) => [constraint.id, constraint])),
    dimensionsById: new Map(state.dimensions.map((dimension) => [dimension.id, dimension])),
    entitiesById: new Map(state.entities.map((entity) => [entity.id, entity])),
    pointsById: new Map(state.points.map((point) => [point.id, point])),
  };
}
