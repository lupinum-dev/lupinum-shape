import type { EntityId, PointId } from "../model/ids";
import type { ResolvedSketchEntity } from "../model/entity";

export type PathDirection = "forward" | "reverse";
export type TracedPathEdge = {
  readonly direction: PathDirection;
  readonly entityId: EntityId;
  readonly endPointId: PointId;
  readonly startPointId: PointId;
};
export type TracedPath = {
  readonly edges: readonly TracedPathEdge[];
  readonly endPointId: PointId;
  readonly kind: "closed" | "open";
  readonly seedDirection: PathDirection;
  readonly startPointId: PointId;
};
export type PathTraceResult =
  | { readonly ok: true; readonly path: TracedPath }
  | { readonly message: string; readonly ok: false };

type PathEntity = Extract<ResolvedSketchEntity, { kind: "arc" | "bezier" | "line" }>;
type Incidence = { readonly entityId: EntityId; readonly pointId: PointId };

/** Traces exactly one nonbranched PointId-connected path component from a seed entity. */
export function tracePathComponent(
  entities: readonly ResolvedSketchEntity[],
  seedEntityId: EntityId,
): PathTraceResult {
  const duplicateId = duplicateEntityId(entities);
  if (duplicateId) return rejected(`Duplicate entity ${duplicateId}`);
  const pathEntities = entities.filter(isPathEntity);
  const byId = new Map(pathEntities.map((entity) => [entity.id, entity]));
  const seed = byId.get(seedEntityId);
  if (!seed) return rejected(`Offset seed ${seedEntityId} is not a path entity`);
  const incidences = incidenceIndex(pathEntities);
  const componentIds = collectComponent(seed.id, byId, incidences);
  const component = componentIds.map((id) => byId.get(id)!).filter(Boolean);
  const componentPointIds = [...new Set(component.flatMap(endpointPointIds))].sort();

  for (const entity of component) {
    if (entity.startPointId === entity.endPointId) {
      return rejected(`Path entity ${entity.id} has the same start and end PointId`);
    }
  }
  const branched = componentPointIds.find((pointId) => incidenceDegree(incidences, pointId) > 2);
  if (branched) return rejected(`Path component branches at Point ${branched}`);
  const openPoints = componentPointIds.filter(
    (pointId) => incidenceDegree(incidences, pointId) === 1,
  );
  if (openPoints.length !== 0 && openPoints.length !== 2) {
    return rejected("Path component has invalid endpoint incidence");
  }
  const kind = openPoints.length === 2 ? "open" : "closed";
  const startPointId = kind === "open" ? openPoints[0]! : seed.startPointId;
  const firstEntity =
    kind === "closed" ? seed : byId.get(incidences.get(startPointId)?.[0]?.entityId ?? seed.id);
  if (!firstEntity) return rejected("Path start incidence is missing");
  const traced = traverse(firstEntity, startPointId, componentIds.length, byId, incidences);
  if (!traced.ok) return traced;
  const endPointId = traced.edges.at(-1)?.endPointId;
  if (!endPointId) return rejected("Path component is empty");
  if (kind === "closed" && endPointId !== startPointId) {
    return rejected("Closed path does not return to its start PointId");
  }
  if (kind === "open" && endPointId !== openPoints[1]) {
    return rejected("Open path does not terminate at its second endpoint");
  }
  const seedEdge = traced.edges.find((edge) => edge.entityId === seed.id);
  if (!seedEdge) return rejected(`Path does not contain seed ${seed.id}`);
  return {
    ok: true,
    path: {
      edges: traced.edges,
      endPointId,
      kind,
      seedDirection: seedEdge.direction,
      startPointId,
    },
  };
}

function traverse(
  first: PathEntity,
  startPointId: PointId,
  expectedCount: number,
  entities: ReadonlyMap<EntityId, PathEntity>,
  incidences: ReadonlyMap<PointId, readonly Incidence[]>,
):
  | { readonly edges: readonly TracedPathEdge[]; readonly ok: true }
  | { readonly message: string; readonly ok: false } {
  const edges: TracedPathEdge[] = [];
  const visited = new Set<EntityId>();
  let entity = first;
  let pointId = startPointId;
  while (!visited.has(entity.id)) {
    const direction: PathDirection = entity.startPointId === pointId ? "forward" : "reverse";
    const endPointId = direction === "forward" ? entity.endPointId : entity.startPointId;
    edges.push({ direction, endPointId, entityId: entity.id, startPointId: pointId });
    visited.add(entity.id);
    pointId = endPointId;
    if (visited.size === expectedCount) break;
    const next = (incidences.get(pointId) ?? []).find(
      (candidate) => !visited.has(candidate.entityId),
    );
    if (!next) return rejected("Path component ends before every entity is visited");
    const nextEntity = entities.get(next.entityId);
    if (!nextEntity) return rejected(`Path entity ${next.entityId} is missing`);
    entity = nextEntity;
  }
  if (visited.size !== expectedCount) return rejected("Path component contains an early cycle");
  return { edges, ok: true };
}

function incidenceIndex(entities: readonly PathEntity[]) {
  const index = new Map<PointId, Incidence[]>();
  for (const entity of entities) {
    for (const pointId of endpointPointIds(entity)) {
      const values = index.get(pointId) ?? [];
      values.push({ entityId: entity.id, pointId });
      values.sort((first, second) => first.entityId.localeCompare(second.entityId));
      index.set(pointId, values);
    }
  }
  return index;
}

function collectComponent(
  seedId: EntityId,
  entities: ReadonlyMap<EntityId, PathEntity>,
  incidences: ReadonlyMap<PointId, readonly Incidence[]>,
) {
  const found = new Set<EntityId>();
  const pending = [seedId];
  while (pending.length > 0) {
    const entityId = pending.shift()!;
    if (found.has(entityId)) continue;
    found.add(entityId);
    const entity = entities.get(entityId);
    if (!entity) continue;
    for (const pointId of endpointPointIds(entity)) {
      for (const incidence of incidences.get(pointId) ?? []) pending.push(incidence.entityId);
    }
  }
  return [...found].sort();
}

function endpointPointIds(entity: PathEntity): readonly PointId[] {
  return [entity.startPointId, entity.endPointId];
}

function incidenceDegree(index: ReadonlyMap<PointId, readonly Incidence[]>, pointId: PointId) {
  return index.get(pointId)?.length ?? 0;
}

function isPathEntity(entity: ResolvedSketchEntity): entity is PathEntity {
  return entity.kind === "line" || entity.kind === "arc" || entity.kind === "bezier";
}

function duplicateEntityId(entities: readonly ResolvedSketchEntity[]) {
  const seen = new Set<EntityId>();
  for (const entity of entities) {
    if (seen.has(entity.id)) return entity.id;
    seen.add(entity.id);
  }
  return null;
}

function rejected(message: string): { readonly message: string; readonly ok: false } {
  return { message, ok: false };
}
