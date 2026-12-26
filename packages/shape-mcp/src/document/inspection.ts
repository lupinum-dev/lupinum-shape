import { createHash } from "node:crypto";
import { Effect, Schema } from "effect";
import { analyzeSketchConstraints } from "@lupinum/shape/constraints";
import {
  classifyPointInRegion,
  computeEntitiesBounds,
  computeEntityBounds,
  distance,
  distanceToResolvedEntity,
  rebuildRegions,
} from "@lupinum/shape/geometry";
import {
  constraintTargets,
  dimensionEntityIds,
  dimensionMode,
  dimensionValue,
  entityPointIds,
  resolveEntities,
  resolveEntity,
  targetEntityIds,
  type EntityId,
  type ResolvedSketchEntity,
  type SelectionRef,
  type ShapeDocument,
} from "@lupinum/shape/model";
import { currentExportSummary, projectExportInputFromDocument } from "@lupinum/shape/export";
import type { InspectObjectsInput, QueryGeometryInput } from "../protocol";
import {
  AgentInputError,
  AgentObjectNotFoundError,
  AgentStaleRevisionError,
  DocumentRevisionSchema,
} from "../protocol";
import { documentRevision } from "./revision";
import { strictDecodeOptions } from "@lupinum/shape/schema";

const maximumCursorLength = 2_048;
const CursorPayloadSchema = Schema.Struct({
  filterFingerprint: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  offset: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
  ),
  revision: DocumentRevisionSchema,
});

export function inspectWorkspace(
  document: ShapeDocument,
  savedRevision: string,
  selection: readonly SelectionRef[],
  history: {
    readonly canRedo: boolean;
    readonly canUndo: boolean;
  },
) {
  const resolved = resolveEntities(document.sketch);
  const entityKinds = countEntityKinds(resolved);
  const solver = analyzeSketchConstraints(document.sketch);
  const exportResult = currentExportSummary(projectExportInputFromDocument(document));
  const revision = documentRevision(document);

  return {
    revision,
    document: {
      bounds: computeEntitiesBounds(resolved),
      dirty: revision !== savedRevision,
      title: document.title,
      version: document.version,
    },
    counts: {
      constraints: document.sketch.constraints.length,
      dimensions: document.sketch.dimensions.length,
      entities: document.sketch.entities.length,
      entityKinds,
      points: document.sketch.points.length,
      regions: document.sketch.regions.length,
    },
    export: {
      bounds: exportResult.bounds,
      entityCount: exportResult.entityCount,
      pathCount: exportResult.pathCount,
      roleCounts: exportResult.roleCounts,
      svgObjectCount: exportResult.svgObjectCount,
      viewBox: exportResult.viewBox,
      warnings: exportResult.warnings,
    },
    history,
    selection,
    solver,
  };
}

export const inspectObjects = Effect.fn("Agent.inspectObjects")(function* (
  document: ShapeDocument,
  input: InspectObjectsInput,
) {
  const filterFingerprint = inspectionFilterFingerprint(input);
  const offset = yield* decodeCursor(input.cursor, filterFingerprint);
  const revision = documentRevision(document);
  if (offset.revision !== null && offset.revision !== revision) {
    return yield* Effect.fail(
      AgentStaleRevisionError.make({
        actualRevision: revision,
        expectedRevision: offset.revision,
        message: "Object cursor belongs to an older document revision; inspect again",
      }),
    );
  }
  const limit = input.limit ?? 50;
  const entityIdFilter = input.entityIds ? new Set(input.entityIds) : null;
  const kindFilter = input.kinds ? new Set(input.kinds) : null;
  const entities = resolveEntities(document.sketch).filter(
    (entity) =>
      (!entityIdFilter || entityIdFilter.has(entity.id)) &&
      (!kindFilter || kindFilter.has(entity.kind)),
  );
  const indexes = createInspectionIndexes(document);
  const page = entities
    .slice(offset.offset, offset.offset + limit)
    .map((entity) => inspectResolvedEntity(document, entity, indexes));
  const nextOffset = offset.offset + page.length;

  return {
    items: page,
    nextCursor:
      nextOffset < entities.length ? encodeCursor(revision, nextOffset, filterFingerprint) : null,
    revision,
    total: entities.length,
  };
});

export const queryGeometry = Effect.fn("Agent.queryGeometry")(function* (
  document: ShapeDocument,
  input: QueryGeometryInput,
) {
  const query = input.query;

  switch (query.kind) {
    case "distance":
      return {
        kind: query.kind,
        revision: documentRevision(document),
        value: distance(query.first, query.second),
      };
    case "connected": {
      const entity = document.sketch.entities.find((candidate) => candidate.id === query.entityId);
      if (!entity) {
        return yield* objectNotFound("entity", query.entityId);
      }
      return {
        entityIds: connectedEntityIds(document, entity.id),
        kind: query.kind,
        revision: documentRevision(document),
        seedEntityId: entity.id,
      };
    }
    case "constraint": {
      const constraint = document.sketch.constraints.find(
        (candidate) => candidate.id === query.constraintId,
      );
      if (!constraint) {
        return yield* objectNotFound("constraint", query.constraintId);
      }
      return {
        constraint,
        dimensionIds: document.sketch.dimensions
          .filter((dimension) => dimension.constraintId === constraint.id)
          .map((dimension) => dimension.id)
          .sort(),
        entityIds: [
          ...new Set(
            constraintTargets(constraint).flatMap((target) =>
              targetEntityIds(document.sketch, target),
            ),
          ),
        ].sort(),
        kind: query.kind,
        revision: documentRevision(document),
      };
    }
    case "dimension": {
      const dimension = document.sketch.dimensions.find(
        (candidate) => candidate.id === query.dimensionId,
      );
      if (!dimension) {
        return yield* objectNotFound("dimension", query.dimensionId);
      }
      const constraint = document.sketch.constraints.find(
        (candidate) => candidate.id === dimension.constraintId,
      );
      return {
        constraint: constraint ?? null,
        dimension,
        entityIds: dimensionEntityIds(document.sketch, dimension),
        kind: query.kind,
        mode: dimensionMode(document.sketch, dimension),
        revision: documentRevision(document),
        value: dimensionValue(document.sketch, dimension),
      };
    }
    case "entity": {
      const entity = document.sketch.entities.find((candidate) => candidate.id === query.entityId);
      if (!entity) {
        return yield* objectNotFound("entity", query.entityId);
      }
      return {
        item: inspectResolvedEntity(document, resolveEntity(document.sketch, entity)),
        kind: query.kind,
        revision: documentRevision(document),
      };
    }
    case "extreme": {
      return {
        direction: query.direction,
        kind: query.kind,
        match: extremeEntity(resolveEntities(document.sketch), query.direction),
        revision: documentRevision(document),
      };
    }
    case "hitTest": {
      const matches = resolveEntities(document.sketch)
        .map((entity) => distanceCandidate(query.point, entity))
        .filter((candidate) => candidate.distanceEstimate <= query.tolerance)
        .sort(
          (first, second) =>
            first.distanceEstimate - second.distanceEstimate ||
            first.entityId.localeCompare(second.entityId),
        )
        .slice(0, 20);
      return {
        kind: query.kind,
        matches,
        revision: documentRevision(document),
      };
    }
    case "nearest": {
      const match =
        resolveEntities(document.sketch)
          .map((entity) => distanceCandidate(query.point, entity))
          .sort(
            (first, second) =>
              first.distanceEstimate - second.distanceEstimate ||
              first.entityId.localeCompare(second.entityId),
          )[0] ?? null;
      return {
        kind: query.kind,
        match,
        revision: documentRevision(document),
      };
    }
    case "point": {
      const point = document.sketch.points.find((candidate) => candidate.id === query.pointId);
      if (!point) {
        return yield* objectNotFound("point", query.pointId);
      }
      return {
        incidentEntityIds: document.sketch.entities
          .filter((entity) => entityPointIds(entity).includes(point.id))
          .map((entity) => entity.id)
          .sort(),
        kind: query.kind,
        point,
        revision: documentRevision(document),
      };
    }
    case "region": {
      const region = document.sketch.regions.find((candidate) => candidate.id === query.regionId);
      if (!region) {
        return yield* objectNotFound("region", query.regionId);
      }
      const rebuilt = rebuildRegions(document.sketch);
      return {
        derived: rebuilt.regions.find((candidate) => candidate.id === region.id) ?? null,
        diagnostics: rebuilt.diagnostics.filter((diagnostic) => diagnostic.regionId === region.id),
        kind: query.kind,
        region,
        revision: documentRevision(document),
      };
    }
    case "regionMembership": {
      const region = document.sketch.regions.find((candidate) => candidate.id === query.regionId);
      if (!region) {
        return yield* objectNotFound("region", query.regionId);
      }
      return {
        ...classifyPointInRegion(document.sketch, region.id, query.point),
        kind: query.kind,
        point: query.point,
        revision: documentRevision(document),
      };
    }
  }
});

export function inspectResolvedEntity(
  document: ShapeDocument,
  entity: ResolvedSketchEntity,
  indexes = createInspectionIndexes(document),
) {
  return {
    ...entity,
    relatedConstraintIds: indexes.constraintIdsByEntityId.get(entity.id) ?? [],
    relatedDimensionIds: indexes.dimensionIdsByEntityId.get(entity.id) ?? [],
    relatedRegionIds: indexes.regionIdsByEntityId.get(entity.id) ?? [],
  };
}

function createInspectionIndexes(document: ShapeDocument) {
  const constraintIdsByEntityId = new Map<string, string[]>();
  const dimensionIdsByEntityId = new Map<string, string[]>();
  const regionIdsByEntityId = new Map<string, string[]>();

  for (const constraint of document.sketch.constraints) {
    const entityIds = new Set(
      constraintTargets(constraint).flatMap((target) => targetEntityIds(document.sketch, target)),
    );
    for (const entityId of entityIds) {
      pushIndexed(constraintIdsByEntityId, entityId, constraint.id);
    }
  }

  for (const dimension of document.sketch.dimensions) {
    for (const entityId of dimensionEntityIds(document.sketch, dimension)) {
      pushIndexed(dimensionIdsByEntityId, entityId, dimension.id);
    }
  }

  for (const region of rebuildRegions(document.sketch).regions) {
    for (const entityId of region.entityIds) {
      pushIndexed(regionIdsByEntityId, entityId, region.id);
    }
  }

  return {
    constraintIdsByEntityId,
    dimensionIdsByEntityId,
    regionIdsByEntityId,
  };
}

function pushIndexed(index: Map<string, string[]>, key: string, value: string) {
  const values = index.get(key) ?? [];
  values.push(value);
  values.sort();
  index.set(key, values);
}

function countEntityKinds(entities: readonly ResolvedSketchEntity[]) {
  const counts = {
    arc: 0,
    bezier: 0,
    circle: 0,
    ellipse: 0,
    line: 0,
  };
  for (const entity of entities) {
    counts[entity.kind] += 1;
  }
  return counts;
}

function distanceCandidate(
  point: { readonly x: number; readonly y: number },
  entity: ResolvedSketchEntity,
) {
  return {
    distanceEstimate: distanceToResolvedEntity(point, entity),
    entityId: entity.id,
    entityKind: entity.kind,
    method: "exact",
  };
}

function extremeEntity(
  entities: readonly ResolvedSketchEntity[],
  direction: "bottommost" | "leftmost" | "rightmost" | "topmost",
) {
  const candidates = entities.map((entity) => {
    const bounds = computeEntityBounds(entity);
    return {
      bounds,
      coordinate:
        direction === "leftmost"
          ? bounds.minX
          : direction === "rightmost"
            ? bounds.maxX
            : direction === "topmost"
              ? bounds.minY
              : bounds.maxY,
      entityId: entity.id,
      entityKind: entity.kind,
    };
  });
  const sign = direction === "rightmost" || direction === "bottommost" ? -1 : 1;
  return (
    candidates.sort(
      (first, second) =>
        sign * (first.coordinate - second.coordinate) ||
        first.entityId.localeCompare(second.entityId),
    )[0] ?? null
  );
}

function decodeCursor(cursor: string | undefined, filterFingerprint: string) {
  if (cursor === undefined || cursor === "") {
    return Effect.succeed({ offset: 0, revision: null });
  }
  if (cursor.length > maximumCursorLength) {
    return Effect.fail(
      AgentInputError.make({
        message: "Object cursor is malformed",
      }),
    );
  }
  return Effect.try({
    try: () => JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
    catch: () =>
      AgentInputError.make({
        message: "Object cursor is malformed",
      }),
  }).pipe(
    Effect.flatMap((value) =>
      Schema.decodeUnknownEffect(CursorPayloadSchema)(value, strictDecodeOptions).pipe(
        Effect.mapError(() =>
          AgentInputError.make({
            message: "Object cursor is malformed",
          }),
        ),
      ),
    ),
    Effect.flatMap((decoded) =>
      decoded.filterFingerprint === filterFingerprint
        ? Effect.succeed(decoded)
        : Effect.fail(
            AgentInputError.make({
              message: "Object cursor does not match the current filters",
            }),
          ),
    ),
  );
}

function objectNotFound(kind: string, id: string) {
  return Effect.fail(
    AgentObjectNotFoundError.make({
      id,
      kind,
      message: `${kind} ${id} was not found`,
    }),
  );
}

function encodeCursor(revision: string, offset: number, filterFingerprint: string) {
  return Buffer.from(JSON.stringify({ filterFingerprint, offset, revision }), "utf8").toString(
    "base64url",
  );
}

function inspectionFilterFingerprint(input: InspectObjectsInput) {
  const normalized = {
    entityIds: input.entityIds ? [...new Set(input.entityIds)].sort() : null,
    kinds: input.kinds ? [...new Set(input.kinds)].sort() : null,
  };
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

function connectedEntityIds(
  document: ShapeDocument,
  seedEntityId: ShapeDocument["sketch"]["entities"][number]["id"],
) {
  const entitiesById = new Map(document.sketch.entities.map((entity) => [entity.id, entity]));
  const entityIdsByPointId = new Map<string, EntityId[]>();
  for (const entity of document.sketch.entities) {
    for (const pointId of entityPointIds(entity)) {
      const ids = entityIdsByPointId.get(pointId) ?? [];
      ids.push(entity.id);
      entityIdsByPointId.set(pointId, ids);
    }
  }

  const connected = new Set<EntityId>();
  const queue = [seedEntityId];
  while (queue.length > 0) {
    const entityId = queue.shift();
    if (!entityId || connected.has(entityId)) continue;
    connected.add(entityId);
    const entity = entitiesById.get(entityId);
    if (!entity) continue;
    for (const pointId of entityPointIds(entity)) {
      for (const candidateId of entityIdsByPointId.get(pointId) ?? []) {
        if (!connected.has(candidateId)) queue.push(candidateId);
      }
    }
  }
  return [...connected].sort();
}
