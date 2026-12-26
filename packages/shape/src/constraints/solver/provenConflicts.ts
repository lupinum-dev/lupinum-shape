import { isDrivingDimensionConstraint } from "../dimensions";
import {
  modelAngularTolerance,
  modelCoordinateTolerance,
  modelGeometryDegeneracyTolerance,
  modelMinimumIntentionalFeature,
} from "../../geometry/numericPolicy";
import { distance } from "../../geometry/vector";
import { entityPointIds } from "../../model/entity";
import type { DrivingDimensionalSketchConstraint } from "../../model/constraint";
import type { ConstraintId, EntityId, PointId } from "../../model/ids";
import type { SketchPoint } from "../../model/point";
import { getEntity, getPoint, type SketchState } from "../../model/sketch";
import { resolveEntity } from "../../model/resolveEntity";

export type ProvenConflict =
  | {
      readonly constraintIds: readonly [ConstraintId, ConstraintId];
      readonly evidence: {
        readonly entityId: EntityId;
        readonly lineLength: number;
        readonly minimumLineLength: number;
      };
      readonly reason: "nondegenerate-line-cannot-be-horizontal-and-vertical";
    }
  | {
      readonly constraintIds: readonly [ConstraintId, ConstraintId];
      readonly evidence: {
        readonly canonicalValues: readonly [number, number];
        readonly measurementKey: string;
        readonly tolerance: number;
        readonly types: readonly [
          DrivingDimensionalSketchConstraint["type"],
          DrivingDimensionalSketchConstraint["type"],
        ];
      };
      readonly reason: "incompatible-driving-measurements";
    }
  | {
      readonly constraintIds: readonly [ConstraintId, ConstraintId];
      readonly evidence: {
        readonly dimensionalType: "horizontalDistance" | "verticalDistance";
        readonly pointIds: readonly [PointId, PointId];
        readonly tolerance: number;
        readonly value: number;
      };
      readonly reason: "aligned-points-cannot-have-nonzero-driving-axis-distance";
    }
  | {
      readonly constraintIds: readonly [ConstraintId, ConstraintId, ConstraintId];
      readonly evidence: {
        readonly entityIds: readonly [EntityId, EntityId];
        readonly lengths: readonly [number, number];
        readonly tolerance: number;
      };
      readonly reason: "equal-lines-cannot-have-different-driving-lengths";
    }
  | {
      readonly constraintIds: readonly [ConstraintId, ConstraintId];
      readonly evidence: {
        readonly entityIds: readonly [EntityId, EntityId];
        readonly lengths: readonly [number, number];
        readonly minimumLineLength: number;
      };
      readonly reason: "nondegenerate-lines-cannot-be-parallel-and-perpendicular";
    }
  | {
      readonly constraintIds: readonly [ConstraintId, ConstraintId];
      readonly evidence: {
        readonly dimensionalType: "distance" | "horizontalDistance" | "verticalDistance";
        readonly pointIds: readonly [PointId, PointId];
        readonly tolerance: number;
        readonly value: number;
      };
      readonly reason: "coincident-points-cannot-have-nonzero-driving-distance";
    }
  | {
      readonly constraintIds: readonly [ConstraintId, ConstraintId, ConstraintId];
      readonly evidence: {
        readonly entityIds: readonly [EntityId, EntityId];
        readonly radii: readonly [number, number];
        readonly tolerance: number;
      };
      readonly reason: "equal-radii-cannot-have-different-driving-radii";
    };

export type ProvenRedundancy = {
  readonly constraintIds: readonly [ConstraintId, ConstraintId];
  readonly evidence: {
    readonly canonicalValue: number;
    readonly measurementKey: string;
    readonly tolerance: number;
  };
  readonly reason: "equal-driving-measurements";
};

export type ProvenConflictPreflight = {
  readonly conflicts: readonly ProvenConflict[];
  readonly redundancies: readonly ProvenRedundancy[];
};

/**
 * Proves only registered algebraic contradictions. An absent result means this
 * preflight has no theorem for the pair; it is never evidence of consistency.
 */
export function findProvenConstraintConflicts(state: SketchState): ProvenConflictPreflight {
  const conflicts: ProvenConflict[] = [
    ...axisConflicts(state),
    ...directionRelationConflicts(state),
    ...coincidentDistanceConflicts(state),
    ...pointAlignmentDistanceConflicts(state),
    ...equalLineLengthConflicts(state),
    ...equalRadiusConflicts(state),
  ];
  const redundancies: ProvenRedundancy[] = [];
  const dimensions = state.constraints
    .filter(isDrivingDimensionConstraint)
    .map((constraint) => canonicalMeasurement(state, constraint))
    .filter((measurement) => measurement !== null)
    .sort((first, second) => first.constraint.id.localeCompare(second.constraint.id));

  for (let firstIndex = 0; firstIndex < dimensions.length; firstIndex += 1) {
    const first = dimensions[firstIndex];
    if (!first) continue;
    for (let secondIndex = firstIndex + 1; secondIndex < dimensions.length; secondIndex += 1) {
      const second = dimensions[secondIndex];
      if (!second || first.key !== second.key) continue;
      const constraintIds = orderedPair(first.constraint.id, second.constraint.id);
      const tolerance = Math.max(first.tolerance, second.tolerance);
      const difference =
        first.quantity === "angle"
          ? angularDifference(first.value, second.value)
          : Math.abs(first.value - second.value);
      if (difference <= tolerance) {
        redundancies.push({
          constraintIds,
          evidence: {
            canonicalValue: first.value,
            measurementKey: first.key,
            tolerance,
          },
          reason: "equal-driving-measurements",
        });
      } else {
        conflicts.push({
          constraintIds,
          evidence: {
            canonicalValues: [first.value, second.value],
            measurementKey: first.key,
            tolerance,
            types: [first.constraint.type, second.constraint.type],
          },
          reason: "incompatible-driving-measurements",
        });
      }
    }
  }

  return {
    conflicts: conflicts.sort(comparePairs),
    redundancies: redundancies.sort(comparePairs),
  };
}

type CanonicalMeasurement = {
  readonly constraint: DrivingDimensionalSketchConstraint;
  readonly key: string;
  readonly quantity: "angle" | "length";
  readonly tolerance: number;
  readonly value: number;
};

function canonicalMeasurement(
  state: SketchState,
  constraint: DrivingDimensionalSketchConstraint,
): CanonicalMeasurement | null {
  if (constraint.type === "pointLineDistance") {
    const point = getPoint(state, constraint.targets[0].pointId);
    const entity = getEntity(state, constraint.targets[1].entityId);
    if (!point || entity?.kind !== "line") return null;
    const points = [point, ...pointsForEntities(state, [entity.id])];
    return {
      constraint,
      key: `pointLineDistance:${point.id}:${entity.id}`,
      quantity: "length",
      tolerance: modelCoordinateTolerance(points, constraint.value),
      value: constraint.side * constraint.value,
    };
  }
  if (constraint.type === "angle") {
    const [firstTarget, secondTarget] = constraint.targets;
    const first = getEntity(state, firstTarget.entityId);
    const second = getEntity(state, secondTarget.entityId);
    if (!first || !second || first.kind !== "line" || second.kind !== "line") return null;
    const firstLine = resolveEntity(state, first);
    const secondLine = resolveEntity(state, second);
    if (firstLine.kind !== "line" || secondLine.kind !== "line") return null;
    const firstLength = distance(firstLine.start, firstLine.end);
    const secondLength = distance(secondLine.start, secondLine.end);
    if (
      firstLength <= modelGeometryDegeneracyTolerance ||
      secondLength <= modelGeometryDegeneracyTolerance
    )
      return null;
    const points = pointsForEntities(state, [first.id, second.id]);
    return {
      constraint,
      key: `angle:${[first.id, second.id].sort().join("|")}`,
      quantity: "angle",
      tolerance: modelAngularTolerance(firstLength, secondLength, points),
      value: normalizeAngle(constraint.value),
    };
  }
  if (
    constraint.type === "distance" ||
    constraint.type === "horizontalDistance" ||
    constraint.type === "verticalDistance"
  ) {
    const [first, second] = constraint.targets;
    const points = [getPoint(state, first.pointId), getPoint(state, second.pointId)].filter(
      (point) => point !== undefined,
    );
    if (points.length !== 2) return null;
    return {
      constraint,
      key: `${constraint.type}:${[first.pointId, second.pointId].sort().join("|")}`,
      quantity: "length",
      tolerance: modelCoordinateTolerance(points, Math.abs(constraint.value)),
      value: constraint.value,
    };
  }
  if (constraint.type !== "radius" && constraint.type !== "diameter") return null;
  const target = constraint.targets[0];
  const entity = getEntity(state, target.entityId);
  if (!entity || (entity.kind !== "circle" && entity.kind !== "arc")) return null;
  const value = constraint.type === "diameter" ? constraint.value / 2 : constraint.value;
  const points = pointsForEntities(state, [entity.id]);
  return {
    constraint,
    key: `radius:${entity.id}`,
    quantity: "length",
    tolerance: modelCoordinateTolerance(points, Math.abs(value)),
    value,
  };
}

function axisConflicts(state: SketchState): ProvenConflict[] {
  const byEntity = new Map<
    EntityId,
    { readonly horizontal: ConstraintId[]; readonly vertical: ConstraintId[] }
  >();
  for (const constraint of state.constraints) {
    if (constraint.type !== "horizontal" && constraint.type !== "vertical") continue;
    const entityId = constraint.targets[0].entityId;
    const entry = byEntity.get(entityId) ?? { horizontal: [], vertical: [] };
    entry[constraint.type].push(constraint.id);
    byEntity.set(entityId, entry);
  }
  const conflicts: ProvenConflict[] = [];
  for (const [entityId, axes] of [...byEntity].sort(([first], [second]) =>
    first.localeCompare(second),
  )) {
    const entity = getEntity(state, entityId);
    if (!entity || entity.kind !== "line") continue;
    const line = resolveEntity(state, entity);
    if (line.kind !== "line") continue;
    const lineLength = distance(line.start, line.end);
    if (lineLength <= modelGeometryDegeneracyTolerance) continue;
    for (const horizontal of [...axes.horizontal].sort()) {
      for (const vertical of [...axes.vertical].sort()) {
        conflicts.push({
          constraintIds: orderedPair(horizontal, vertical),
          evidence: {
            entityId,
            lineLength,
            minimumLineLength: modelGeometryDegeneracyTolerance,
          },
          reason: "nondegenerate-line-cannot-be-horizontal-and-vertical",
        });
      }
    }
  }
  return conflicts;
}

function directionRelationConflicts(state: SketchState): ProvenConflict[] {
  const relations = new Map<
    string,
    {
      readonly entityIds: readonly [EntityId, EntityId];
      readonly parallel: ConstraintId[];
      readonly perpendicular: ConstraintId[];
    }
  >();
  for (const constraint of state.constraints) {
    if (constraint.type !== "parallel" && constraint.type !== "perpendicular") continue;
    const entityIds = orderedEntityPair(
      constraint.targets[0].entityId,
      constraint.targets[1].entityId,
    );
    if (entityIds[0] === entityIds[1]) continue;
    const key = entityIds.join("|");
    const relation = relations.get(key) ?? { entityIds, parallel: [], perpendicular: [] };
    relation[constraint.type].push(constraint.id);
    relations.set(key, relation);
  }
  const conflicts: ProvenConflict[] = [];
  for (const relation of [...relations.values()].sort((first, second) =>
    first.entityIds.join("|").localeCompare(second.entityIds.join("|")),
  )) {
    const resolved = relation.entityIds.map((entityId) => {
      const entity = getEntity(state, entityId);
      return entity?.kind === "line" ? resolveEntity(state, entity) : null;
    });
    const first = resolved[0];
    const second = resolved[1];
    if (!first || !second || first.kind !== "line" || second.kind !== "line") continue;
    const lengths: [number, number] = [
      distance(first.start, first.end),
      distance(second.start, second.end),
    ];
    if (lengths.some((length) => length <= modelGeometryDegeneracyTolerance)) continue;
    for (const parallel of [...relation.parallel].sort()) {
      for (const perpendicular of [...relation.perpendicular].sort()) {
        conflicts.push({
          constraintIds: orderedPair(parallel, perpendicular),
          evidence: {
            entityIds: relation.entityIds,
            lengths,
            minimumLineLength: modelGeometryDegeneracyTolerance,
          },
          reason: "nondegenerate-lines-cannot-be-parallel-and-perpendicular",
        });
      }
    }
  }
  return conflicts;
}

function pointAlignmentDistanceConflicts(state: SketchState): ProvenConflict[] {
  const conflicts: ProvenConflict[] = [];
  for (const relation of state.constraints) {
    if (relation.type !== "alignHorizontal" && relation.type !== "alignVertical") continue;
    const [first, second] = relation.targets.map((target) => target.pointId).sort();
    if (!first || !second || first === second) continue;
    const points = [getPoint(state, first), getPoint(state, second)];
    if (!points[0] || !points[1]) continue;
    const dimensionType =
      relation.type === "alignHorizontal" ? "verticalDistance" : "horizontalDistance";
    for (const dimension of state.constraints) {
      if (!isDrivingDimensionConstraint(dimension) || dimension.type !== dimensionType) continue;
      const ids = dimension.targets.map((target) => target.pointId).sort();
      if (ids[0] !== first || ids[1] !== second) continue;
      const tolerance = modelCoordinateTolerance([points[0], points[1]], Math.abs(dimension.value));
      if (Math.abs(dimension.value) <= tolerance) continue;
      conflicts.push({
        constraintIds: orderedPair(relation.id, dimension.id),
        evidence: {
          dimensionalType: dimension.type,
          pointIds: [first, second],
          tolerance,
          value: dimension.value,
        },
        reason: "aligned-points-cannot-have-nonzero-driving-axis-distance",
      });
    }
  }
  return conflicts;
}

function coincidentDistanceConflicts(state: SketchState): ProvenConflict[] {
  const coincidenceByPair = new Map<string, ConstraintId[]>();
  for (const constraint of state.constraints) {
    if (constraint.type !== "coincident") continue;
    const pointIds = constraint.targets.map((target) => target.pointId).sort();
    const first = pointIds[0];
    const second = pointIds[1];
    if (!first || !second || first === second) continue;
    const ids = coincidenceByPair.get(`${first}|${second}`) ?? [];
    ids.push(constraint.id);
    coincidenceByPair.set(`${first}|${second}`, ids);
  }
  const conflicts: ProvenConflict[] = [];
  for (const constraint of state.constraints) {
    if (
      !isDrivingDimensionConstraint(constraint) ||
      (constraint.type !== "distance" &&
        constraint.type !== "horizontalDistance" &&
        constraint.type !== "verticalDistance")
    )
      continue;
    const pointIds = constraint.targets.map((target) => target.pointId).sort();
    const first = pointIds[0];
    const second = pointIds[1];
    if (!first || !second || first === second) continue;
    const points = [getPoint(state, first), getPoint(state, second)].filter(
      (point) => point !== undefined,
    );
    if (points.length !== 2) continue;
    const tolerance = modelCoordinateTolerance(points, Math.abs(constraint.value));
    if (Math.abs(constraint.value) <= tolerance) continue;
    for (const coincidentId of [...(coincidenceByPair.get(`${first}|${second}`) ?? [])].sort()) {
      conflicts.push({
        constraintIds: orderedPair(coincidentId, constraint.id),
        evidence: {
          dimensionalType: constraint.type,
          pointIds: [first, second],
          tolerance,
          value: constraint.value,
        },
        reason: "coincident-points-cannot-have-nonzero-driving-distance",
      });
    }
  }
  return conflicts;
}

function equalLineLengthConflicts(state: SketchState): ProvenConflict[] {
  const lengthByEntity = drivingLineLengths(state);
  const conflicts: ProvenConflict[] = [];
  for (const constraint of state.constraints) {
    if (constraint.type !== "equal") continue;
    const [firstTarget, secondTarget] = constraint.targets;
    if (firstTarget.entityId === secondTarget.entityId) continue;
    const first = lengthByEntity.get(firstTarget.entityId) ?? [];
    const second = lengthByEntity.get(secondTarget.entityId) ?? [];
    for (const firstLength of first) {
      for (const secondLength of second) {
        const equalTolerance = modelCoordinateTolerance(
          [...firstLength.points, ...secondLength.points],
          Math.max(
            modelMinimumIntentionalFeature,
            firstLength.currentLength,
            secondLength.currentLength,
          ),
        );
        const tolerance = firstLength.tolerance + equalTolerance + secondLength.tolerance;
        if (Math.abs(firstLength.value - secondLength.value) <= tolerance) continue;
        const ordered = [
          { entityId: firstTarget.entityId, length: firstLength.value },
          { entityId: secondTarget.entityId, length: secondLength.value },
        ].sort((left, right) => left.entityId.localeCompare(right.entityId));
        const [firstEvidence, secondEvidence] = ordered;
        if (!firstEvidence || !secondEvidence)
          throw new Error("Expected two Equal constraint targets");
        conflicts.push({
          constraintIds: orderedIds([
            constraint.id,
            firstLength.constraintId,
            secondLength.constraintId,
          ]),
          evidence: {
            entityIds: [firstEvidence.entityId, secondEvidence.entityId],
            lengths: [firstEvidence.length, secondEvidence.length],
            tolerance,
          },
          reason: "equal-lines-cannot-have-different-driving-lengths",
        });
      }
    }
  }
  return conflicts;
}

function equalRadiusConflicts(state: SketchState): ProvenConflict[] {
  const radiusByEntity = drivingRadii(state);
  const conflicts: ProvenConflict[] = [];
  for (const constraint of state.constraints) {
    if (constraint.type !== "equal") continue;
    const entityIds = orderedEntityPair(
      constraint.targets[0].entityId,
      constraint.targets[1].entityId,
    );
    if (entityIds[0] === entityIds[1]) continue;
    const first = radiusByEntity.get(entityIds[0]) ?? [];
    const second = radiusByEntity.get(entityIds[1]) ?? [];
    for (const firstRadius of first) {
      for (const secondRadius of second) {
        const tolerance = firstRadius.tolerance + secondRadius.tolerance;
        if (Math.abs(firstRadius.value - secondRadius.value) <= tolerance) continue;
        conflicts.push({
          constraintIds: orderedIds([
            constraint.id,
            firstRadius.constraintId,
            secondRadius.constraintId,
          ]),
          evidence: {
            entityIds,
            radii: [firstRadius.value, secondRadius.value],
            tolerance,
          },
          reason: "equal-radii-cannot-have-different-driving-radii",
        });
      }
    }
  }
  return conflicts;
}

function drivingRadii(state: SketchState): ReadonlyMap<
  EntityId,
  readonly {
    readonly constraintId: ConstraintId;
    readonly tolerance: number;
    readonly value: number;
  }[]
> {
  const result = new Map<
    EntityId,
    {
      readonly constraintId: ConstraintId;
      readonly tolerance: number;
      readonly value: number;
    }[]
  >();
  for (const constraint of state.constraints) {
    if (
      !isDrivingDimensionConstraint(constraint) ||
      (constraint.type !== "radius" && constraint.type !== "diameter")
    )
      continue;
    const entityId = constraint.targets[0].entityId;
    const entity = getEntity(state, entityId);
    if (!entity || (entity.kind !== "circle" && entity.kind !== "arc")) continue;
    const value = constraint.type === "diameter" ? constraint.value / 2 : constraint.value;
    const values = result.get(entityId) ?? [];
    values.push({
      constraintId: constraint.id,
      tolerance: modelCoordinateTolerance(pointsForEntities(state, [entityId]), Math.abs(value)),
      value,
    });
    result.set(entityId, values);
  }
  return result;
}

function drivingLineLengths(state: SketchState): ReadonlyMap<
  EntityId,
  readonly {
    readonly constraintId: ConstraintId;
    readonly currentLength: number;
    readonly points: readonly SketchPoint[];
    readonly tolerance: number;
    readonly value: number;
  }[]
> {
  const result = new Map<
    EntityId,
    {
      readonly constraintId: ConstraintId;
      readonly currentLength: number;
      readonly points: readonly SketchPoint[];
      readonly tolerance: number;
      readonly value: number;
    }[]
  >();
  for (const entity of state.entities) {
    if (entity.kind !== "line") continue;
    const pointIds = [...entityPointIds(entity)].sort();
    const points = pointIds.flatMap((pointId) => {
      const point = getPoint(state, pointId);
      return point ? [point] : [];
    });
    if (points.length !== 2) continue;
    const currentLength = distance(points[0], points[1]);
    for (const constraint of state.constraints) {
      if (
        !isDrivingDimensionConstraint(constraint) ||
        constraint.type !== "distance" ||
        !samePointPair(constraint.targets.map((target) => target.pointId).sort(), pointIds)
      )
        continue;
      const lengths = result.get(entity.id) ?? [];
      lengths.push({
        constraintId: constraint.id,
        currentLength,
        points,
        tolerance: modelCoordinateTolerance(
          points,
          Math.max(modelMinimumIntentionalFeature, Math.abs(constraint.value), currentLength),
        ),
        value: constraint.value,
      });
      result.set(entity.id, lengths);
    }
  }
  return result;
}

function samePointPair(first: readonly string[], second: readonly string[]): boolean {
  return first.length === 2 && first[0] === second[0] && first[1] === second[1];
}

function pointsForEntities(state: SketchState, entityIds: readonly EntityId[]): SketchPoint[] {
  const pointIds = new Set(
    entityIds.flatMap((entityId) => {
      const entity = getEntity(state, entityId);
      return entity ? entityPointIds(entity) : [];
    }),
  );
  return [...pointIds].sort().flatMap((pointId) => {
    const point = getPoint(state, pointId);
    return point ? [point] : [];
  });
}

function normalizeAngle(value: number): number {
  const wrapped = Math.atan2(Math.sin(value), Math.cos(value));
  return wrapped < 0 ? wrapped + Math.PI * 2 : wrapped;
}

function angularDifference(first: number, second: number): number {
  return Math.abs(Math.atan2(Math.sin(first - second), Math.cos(first - second)));
}

function orderedPair(first: ConstraintId, second: ConstraintId): [ConstraintId, ConstraintId] {
  return first.localeCompare(second) <= 0 ? [first, second] : [second, first];
}

function orderedEntityPair(first: EntityId, second: EntityId): [EntityId, EntityId] {
  return first.localeCompare(second) <= 0 ? [first, second] : [second, first];
}

function orderedIds(
  ids: readonly [ConstraintId, ConstraintId, ConstraintId],
): [ConstraintId, ConstraintId, ConstraintId] {
  const sorted = [...ids].sort((first, second) => first.localeCompare(second));
  const [first, second, third] = sorted;
  if (!first || !second || !third) throw new Error("Expected three conflict constraints");
  return [first, second, third];
}

function comparePairs(
  first: { readonly constraintIds: readonly ConstraintId[] },
  second: { readonly constraintIds: readonly ConstraintId[] },
): number {
  const length = Math.max(first.constraintIds.length, second.constraintIds.length);
  for (let index = 0; index < length; index += 1) {
    const order = (first.constraintIds[index] ?? "").localeCompare(
      second.constraintIds[index] ?? "",
    );
    if (order !== 0) return order;
  }
  return 0;
}
