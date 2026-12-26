import type { ConstraintId, EntityId, PointId } from "../model/ids";
import { entityPointIds, type SketchEntity } from "../model/entity";
import type { SketchState } from "../model/sketch";
import { getEntity } from "../model/sketch";

export type SolverPointParameter = {
  readonly axis: "x" | "y";
  readonly fixedBy: readonly SolverFixedOwner[];
  readonly id: `point:${PointId}:${"x" | "y"}`;
  readonly kind: "pointCoordinate";
  readonly pointId: PointId;
  readonly value: number;
};

export type SolverEntityScalarParameter = {
  readonly entityId: EntityId;
  readonly fixedBy: readonly SolverFixedOwner[];
  readonly id: `entity:${EntityId}:${"radius" | "radiusX" | "radiusY"}`;
  readonly kind: "entityScalar";
  readonly scalar: "radius" | "radiusX" | "radiusY";
  readonly value: number;
};

export type SolverParameter = SolverEntityScalarParameter | SolverPointParameter;

export type SolverFixedOwner =
  | { readonly kind: "entityLock"; readonly entityId: EntityId }
  | {
      readonly constraintId: ConstraintId;
      readonly entityId: EntityId;
      readonly kind: "fixedConstraint";
    }
  | { readonly kind: "pointLock"; readonly pointId: PointId };

export type SolverMaterializationResult =
  | { readonly ok: true; readonly state: SketchState }
  | { readonly ok: false; readonly reason: string };

/**
 * Builds the solver-neutral scalar identity map from canonical durable points.
 * Entity incidence never allocates parameters: welded entities that share one
 * PointId therefore share exactly one X/Y parameter pair.
 */
export function mapSketchPointParameters(state: SketchState): readonly SolverPointParameter[] {
  const ownership = solverFixedOwnership(state);
  return [...state.points]
    .sort((first, second) => first.id.localeCompare(second.id))
    .flatMap((point): readonly SolverPointParameter[] => [
      {
        axis: "x",
        fixedBy: ownership.pointOwners.get(point.id) ?? [],
        id: `point:${point.id}:x`,
        kind: "pointCoordinate",
        pointId: point.id,
        value: point.x,
      },
      {
        axis: "y",
        fixedBy: ownership.pointOwners.get(point.id) ?? [],
        id: `point:${point.id}:y`,
        kind: "pointCoordinate",
        pointId: point.id,
        value: point.y,
      },
    ]);
}

/** Maps every independently mutable canonical scalar exactly once. */
export function mapSketchSolverParameters(state: SketchState): readonly SolverParameter[] {
  const ownership = solverFixedOwnership(state);
  const entityScalars = [...state.entities]
    .sort((first, second) => first.id.localeCompare(second.id))
    .flatMap((entity): readonly SolverEntityScalarParameter[] => {
      if (entity.kind === "circle") {
        return [
          entityScalar(
            entity.id,
            "radius",
            entity.radius,
            ownership.entityOwners.get(entity.id) ?? [],
          ),
        ];
      }
      if (entity.kind === "ellipse") {
        return [
          entityScalar(
            entity.id,
            "radiusX",
            entity.radiusX,
            ownership.entityOwners.get(entity.id) ?? [],
          ),
          entityScalar(
            entity.id,
            "radiusY",
            entity.radiusY,
            ownership.entityOwners.get(entity.id) ?? [],
          ),
        ];
      }
      return [];
    });
  return [...mapSketchPointParameters(state), ...entityScalars];
}

/** Writes one complete, validated solver vector back into canonical document fields. */
export function materializeSolverParameters(
  state: SketchState,
  parameters: readonly SolverParameter[],
): SolverMaterializationResult {
  const values = new Map<string, number>();
  for (const parameter of parameters) {
    if (values.has(parameter.id))
      return { ok: false, reason: `Duplicate parameter ${parameter.id}` };
    if (!Number.isFinite(parameter.value))
      return { ok: false, reason: `Parameter ${parameter.id} must be finite` };
    if (parameter.kind === "entityScalar" && parameter.value <= 0)
      return { ok: false, reason: `Parameter ${parameter.id} must be positive` };
    values.set(parameter.id, parameter.value);
  }
  const expectedCount =
    state.points.length * 2 +
    state.entities.reduce(
      (count, entity) => count + (entity.kind === "circle" ? 1 : entity.kind === "ellipse" ? 2 : 0),
      0,
    );
  if (values.size !== expectedCount)
    return { ok: false, reason: "Solver parameter vector is incomplete" };
  const expectedIds = new Set<string>();
  for (const point of state.points) {
    expectedIds.add(`point:${point.id}:x`);
    expectedIds.add(`point:${point.id}:y`);
  }
  for (const entity of state.entities) {
    if (entity.kind === "circle") expectedIds.add(`entity:${entity.id}:radius`);
    if (entity.kind === "ellipse") {
      expectedIds.add(`entity:${entity.id}:radiusX`);
      expectedIds.add(`entity:${entity.id}:radiusY`);
    }
  }
  for (const parameterId of expectedIds) {
    if (!values.has(parameterId))
      return { ok: false, reason: `Solver parameter ${parameterId} is missing` };
  }
  const points: SketchState["points"][number][] = [];
  for (const point of state.points) {
    const x = values.get(`point:${point.id}:x`);
    const y = values.get(`point:${point.id}:y`);
    if (x === undefined || y === undefined)
      return { ok: false, reason: `Solver point ${point.id} is incomplete` };
    points.push(point.x === x && point.y === y ? point : { ...point, x, y });
  }
  const entities: SketchEntity[] = [];
  for (const entity of state.entities) {
    if (entity.kind === "circle") {
      const radius = values.get(`entity:${entity.id}:radius`);
      if (radius === undefined)
        return { ok: false, reason: `Solver circle ${entity.id} is incomplete` };
      entities.push({ ...entity, radius });
    } else if (entity.kind === "ellipse") {
      const radiusX = values.get(`entity:${entity.id}:radiusX`);
      const radiusY = values.get(`entity:${entity.id}:radiusY`);
      if (radiusX === undefined || radiusY === undefined)
        return { ok: false, reason: `Solver ellipse ${entity.id} is incomplete` };
      entities.push({ ...entity, radiusX, radiusY });
    } else entities.push(entity);
  }
  return { ok: true, state: { ...state, entities, points } };
}

export function isSolverParameterFixed(parameter: SolverParameter): boolean {
  return parameter.fixedBy.length > 0;
}

export function solverFixedOwnerKey(owner: SolverFixedOwner): string {
  if (owner.kind === "pointLock") return `pointLock:${owner.pointId}`;
  if (owner.kind === "entityLock") return `entityLock:${owner.entityId}`;
  return `fixedConstraint:${owner.constraintId}:${owner.entityId}`;
}

function solverFixedOwnership(state: SketchState): {
  readonly entityOwners: ReadonlyMap<EntityId, readonly SolverFixedOwner[]>;
  readonly pointOwners: ReadonlyMap<PointId, readonly SolverFixedOwner[]>;
} {
  const pointOwners = new Map<PointId, SolverFixedOwner[]>();
  const entityOwners = new Map<EntityId, SolverFixedOwner[]>();
  for (const point of state.points) {
    if (point.locked) addOwner(pointOwners, point.id, { kind: "pointLock", pointId: point.id });
  }
  for (const entity of state.entities) {
    if (!entity.locked) continue;
    const owner: SolverFixedOwner = { entityId: entity.id, kind: "entityLock" };
    addOwner(entityOwners, entity.id, owner);
    entityPointIds(entity).forEach((pointId) => addOwner(pointOwners, pointId, owner));
  }
  for (const constraint of state.constraints) {
    if (constraint.type !== "fixed") continue;
    const target = constraint.targets[0];
    const entity = getEntity(state, target.entityId);
    if (!entity) continue;
    const owner: SolverFixedOwner = {
      constraintId: constraint.id,
      entityId: entity.id,
      kind: "fixedConstraint",
    };
    addOwner(entityOwners, entity.id, owner);
    entityPointIds(entity).forEach((pointId) => addOwner(pointOwners, pointId, owner));
  }
  return {
    entityOwners: sortedOwners(entityOwners),
    pointOwners: sortedOwners(pointOwners),
  };
}

function addOwner<Id>(owners: Map<Id, SolverFixedOwner[]>, id: Id, owner: SolverFixedOwner): void {
  const current = owners.get(id) ?? [];
  if (!current.some((candidate) => solverFixedOwnerKey(candidate) === solverFixedOwnerKey(owner)))
    current.push(owner);
  owners.set(id, current);
}

function sortedOwners<Id>(
  owners: ReadonlyMap<Id, readonly SolverFixedOwner[]>,
): ReadonlyMap<Id, readonly SolverFixedOwner[]> {
  return new Map(
    [...owners].map(([id, values]) => [
      id,
      [...values].sort((first, second) =>
        solverFixedOwnerKey(first).localeCompare(solverFixedOwnerKey(second)),
      ),
    ]),
  );
}

function entityScalar(
  entityId: EntityId,
  scalar: SolverEntityScalarParameter["scalar"],
  value: number,
  fixedBy: readonly SolverFixedOwner[],
): SolverEntityScalarParameter {
  return {
    entityId,
    fixedBy,
    id: `entity:${entityId}:${scalar}`,
    kind: "entityScalar",
    scalar,
    value,
  };
}
