import type { EntityId, PointId } from "../model/ids";
import type { ResolvedSketchEntity } from "../model/entity";
import { resolvedArcSpan } from "./arcSweep";
import { approximateClosedContour } from "./contourApproximation";
import { cubicBezierPoint, pointAtAngle } from "./transforms";

export type ContourDirection = "forward" | "reverse";
export type ContourEdge = { readonly direction: ContourDirection; readonly entityId: EntityId };
export type DerivedContour =
  | {
      readonly edges: readonly ContourEdge[];
      readonly entityIds: readonly EntityId[];
      readonly id: string;
      readonly kind: "cycle";
      readonly pointIds: readonly PointId[];
    }
  | {
      readonly edges: readonly [{ readonly direction: "forward"; readonly entityId: EntityId }];
      readonly entityIds: readonly [EntityId];
      readonly id: string;
      readonly kind: "intrinsic";
      readonly pointIds: readonly [];
    };

export type ConnectivityDiagnostic = {
  readonly code: "branched" | "duplicate-edge" | "open" | "unsupported";
  readonly entityIds: readonly EntityId[];
  readonly message: string;
  readonly pointIds: readonly PointId[];
};

type PathEntity = Extract<ResolvedSketchEntity, { kind: "arc" | "bezier" | "line" }>;
type Incidence = {
  readonly endpoint: "end" | "start";
  readonly entityId: EntityId;
  readonly pointId: PointId;
};

export function rebuildClosedContours(entities: readonly ResolvedSketchEntity[]) {
  const diagnostics: ConnectivityDiagnostic[] = [];
  const contours: DerivedContour[] = [];
  const unique = uniqueEntities(entities, diagnostics);
  const pathEntities = unique
    .filter(
      (entity): entity is PathEntity =>
        entity.kind === "line" || entity.kind === "arc" || entity.kind === "bezier",
    )
    .sort(compareEntity);

  for (const entity of unique
    .filter((candidate) => candidate.kind === "circle")
    .sort(compareEntity)) {
    contours.push({
      edges: [{ direction: "forward", entityId: entity.id }],
      entityIds: [entity.id],
      id: `contour-${entity.id}`,
      kind: "intrinsic",
      pointIds: [],
    });
  }
  for (const entity of unique
    .filter((candidate) => candidate.kind === "ellipse")
    .sort(compareEntity)) {
    diagnostics.push({
      code: "unsupported",
      entityIds: [entity.id],
      message: "Ellipse topology is deferred",
      pointIds: [],
    });
  }

  const duplicateLineIds = duplicateLineIdsFor(pathEntities, diagnostics);
  const degenerateIds = degenerateIdsFor(pathEntities, diagnostics);
  const unusableIds = new Set([...duplicateLineIds, ...degenerateIds]);
  const usable = pathEntities.filter((entity) => !unusableIds.has(entity.id));
  const entityById = new Map(usable.map((entity) => [entity.id, entity]));
  const incidencesByPointId = new Map<PointId, Incidence[]>();
  for (const entity of usable) {
    const endpoints = endpointIds(entity);
    addIncidence(incidencesByPointId, {
      endpoint: "start",
      entityId: entity.id,
      pointId: endpoints.start,
    });
    addIncidence(incidencesByPointId, {
      endpoint: "end",
      entityId: entity.id,
      pointId: endpoints.end,
    });
  }
  for (const incidences of incidencesByPointId.values()) incidences.sort(compareIncidence);

  const visited = new Set<EntityId>();
  for (const entity of usable) {
    if (visited.has(entity.id)) continue;
    const componentIds = collectComponent(entity.id, entityById, incidencesByPointId);
    componentIds.forEach((id) => visited.add(id));
    const componentPointIds = componentPoints(componentIds, entityById);
    const invalid = invalidDegreeDiagnostic(componentIds, componentPointIds, incidencesByPointId);
    if (invalid) {
      const faces = traceFaces(componentIds, entityById, incidencesByPointId);
      if (faces.length > 0) contours.push(...faces);
      else diagnostics.push(invalid);
      continue;
    }
    const contour = traverseCycle(componentIds, entityById, incidencesByPointId);
    if (contour) contours.push(contour);
  }

  contours.sort((first, second) => first.id.localeCompare(second.id));
  diagnostics.sort((first, second) => diagnosticKey(first).localeCompare(diagnosticKey(second)));
  return { contours, diagnostics };
}

function traceFaces(
  componentIds: readonly EntityId[],
  entities: ReadonlyMap<EntityId, PathEntity>,
  incidences: ReadonlyMap<PointId, readonly Incidence[]>,
): DerivedContour[] {
  const retained = new Set(componentIds);
  const outgoing = new Map<PointId, Incidence[]>();
  for (const pointId of componentPoints(componentIds, entities)) {
    outgoing.set(pointId, [...(incidences.get(pointId) ?? [])]);
  }
  // Peel entire dangling chains, including branches exposed by an earlier removal.
  const dangling = [...outgoing.keys()].filter((id) => outgoing.get(id)?.length === 1);
  while (dangling.length > 0) {
    const pointId = dangling.pop()!;
    const entries = outgoing.get(pointId)!;
    if (entries.length !== 1) continue;
    const entityId = entries[0]!.entityId;
    retained.delete(entityId);
    for (const endpoint of Object.values(endpointIds(entities.get(entityId)!))) {
      const remaining = outgoing.get(endpoint)!.filter((entry) => entry.entityId !== entityId);
      outgoing.set(endpoint, remaining);
      if (remaining.length === 1) dangling.push(endpoint);
    }
  }
  for (const entries of outgoing.values()) {
    entries.sort(
      (first, second) =>
        outgoingAngle(first, entities.get(first.entityId)!) -
          outgoingAngle(second, entities.get(second.entityId)!) || compareIncidence(first, second),
    );
  }

  const visited = new Set<Incidence>();
  const faces: DerivedContour[] = [];
  for (const entityId of [...retained].sort()) {
    const entity = entities.get(entityId)!;
    for (const pointId of Object.values(endpointIds(entity))) {
      const start = outgoing.get(pointId)!.find((entry) => entry.entityId === entityId)!;
      if (visited.has(start)) continue;
      let current = start;
      const edges: ContourEdge[] = [];
      const pointIds: PointId[] = [];
      do {
        if (visited.has(current)) return [];
        visited.add(current);
        const edgeEntity = entities.get(current.entityId)!;
        const forward = current.endpoint === "start";
        edges.push({ entityId: current.entityId, direction: forward ? "forward" : "reverse" });
        pointIds.push(current.pointId);
        const nextPointId = forward ? edgeEntity.endPointId : edgeEntity.startPointId;
        const nextEntries = outgoing.get(nextPointId)!;
        const reverseIndex = nextEntries.findIndex((entry) => entry.entityId === current.entityId);
        // Successor in SVG-coordinate angular order keeps bounded faces at negative area.
        current = nextEntries[(reverseIndex + 1) % nextEntries.length]!;
      } while (current !== start);
      pointIds.push(start.pointId);
      const entityIds = [...new Set(edges.map((edge) => edge.entityId))].sort();
      const contour: DerivedContour = {
        edges,
        entityIds,
        id: `face-${entityIds.map((id) => `${id.length}:${id}`).join("|")}`,
        kind: "cycle",
        pointIds,
      };
      const approximation = approximateClosedContour(contour, entities);
      if (!approximation.ok) return [];
      // The unbounded face traverses the component in the opposite orientation.
      if (approximation.value.signedArea < 0) faces.push(contour);
    }
  }
  return faces;
}

function outgoingAngle(incidence: Incidence, entity: PathEntity) {
  const forward = incidence.endpoint === "start";
  const origin = forward ? entity.start : entity.end;
  const parameter = forward ? 1e-3 : 1 - 1e-3;
  const sample =
    entity.kind === "arc"
      ? pointAtAngle(
          entity.center,
          entity.radius,
          entity.startAngle +
            (entity.sweepDirection === "positive" ? 1 : -1) * resolvedArcSpan(entity) * parameter,
        )
      : entity.kind === "bezier"
        ? cubicBezierPoint(entity, parameter)
        : forward
          ? entity.end
          : entity.start;
  return Math.atan2(sample.y - origin.y, sample.x - origin.x);
}

function degenerateIdsFor(entities: readonly PathEntity[], diagnostics: ConnectivityDiagnostic[]) {
  const ids = new Set<EntityId>();
  for (const entity of entities) {
    const endpoints = endpointIds(entity);
    if (endpoints.start !== endpoints.end) continue;
    ids.add(entity.id);
    diagnostics.push({
      code: "unsupported",
      entityIds: [entity.id],
      message: `${entity.kind} has the same start and end PointId`,
      pointIds: [endpoints.start],
    });
  }
  return ids;
}

function uniqueEntities(
  entities: readonly ResolvedSketchEntity[],
  diagnostics: ConnectivityDiagnostic[],
) {
  const byId = new Map<EntityId, ResolvedSketchEntity>();
  for (const entity of [...entities].sort(compareEntity)) {
    if (byId.has(entity.id)) {
      diagnostics.push({
        code: "duplicate-edge",
        entityIds: [entity.id],
        message: `Duplicate entity ${entity.id}`,
        pointIds: [],
      });
    } else byId.set(entity.id, entity);
  }
  return [...byId.values()];
}

function duplicateLineIdsFor(
  entities: readonly PathEntity[],
  diagnostics: ConnectivityDiagnostic[],
) {
  const groups = new Map<string, PathEntity[]>();
  for (const entity of entities) {
    if (entity.kind !== "line") continue;
    const endpoints = endpointIds(entity);
    const pair = [endpoints.start, endpoints.end].sort().join(":");
    const group = groups.get(pair) ?? [];
    group.push(entity);
    groups.set(pair, group);
  }
  const duplicateIds = new Set<EntityId>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const entityIds = group.map((entity) => entity.id).sort();
    const pointIds = Object.values(endpointIds(group[0]!)).sort();
    entityIds.forEach((id) => duplicateIds.add(id));
    diagnostics.push({
      code: "duplicate-edge",
      entityIds,
      message: "Duplicate Line edges share the same endpoint pair",
      pointIds,
    });
  }
  return duplicateIds;
}

function collectComponent(
  firstId: EntityId,
  entities: ReadonlyMap<EntityId, PathEntity>,
  incidences: ReadonlyMap<PointId, readonly Incidence[]>,
) {
  const found = new Set<EntityId>();
  const queue = [firstId];
  while (queue.length > 0) {
    const entityId = queue.shift()!;
    if (found.has(entityId)) continue;
    found.add(entityId);
    const entity = entities.get(entityId);
    if (!entity) continue;
    for (const pointId of Object.values(endpointIds(entity))) {
      for (const incidence of incidences.get(pointId) ?? []) {
        if (!found.has(incidence.entityId)) queue.push(incidence.entityId);
      }
    }
  }
  return [...found].sort();
}

function componentPoints(ids: readonly EntityId[], entities: ReadonlyMap<EntityId, PathEntity>) {
  const points = new Set<PointId>();
  for (const id of ids) {
    const entity = entities.get(id);
    if (!entity) continue;
    const endpoints = endpointIds(entity);
    points.add(endpoints.start);
    points.add(endpoints.end);
  }
  return [...points].sort();
}

function invalidDegreeDiagnostic(
  entityIds: readonly EntityId[],
  pointIds: readonly PointId[],
  incidences: ReadonlyMap<PointId, readonly Incidence[]>,
): ConnectivityDiagnostic | null {
  const branched = pointIds.filter((pointId) => (incidences.get(pointId)?.length ?? 0) > 2);
  if (branched.length > 0) {
    return {
      code: "branched",
      entityIds,
      message: "Contour component contains a branch",
      pointIds: branched,
    };
  }
  const open = pointIds.filter((pointId) => (incidences.get(pointId)?.length ?? 0) !== 2);
  return open.length > 0
    ? { code: "open", entityIds, message: "Contour component is open", pointIds: open }
    : null;
}

function traverseCycle(
  componentIds: readonly EntityId[],
  entities: ReadonlyMap<EntityId, PathEntity>,
  incidences: ReadonlyMap<PointId, readonly Incidence[]>,
): DerivedContour | null {
  const first = entities.get(componentIds[0]!);
  if (!first) return null;
  const firstEndpoints = endpointIds(first);
  const firstDirection: ContourDirection =
    firstEndpoints.start.localeCompare(firstEndpoints.end) <= 0 ? "forward" : "reverse";
  const startPointId = firstDirection === "forward" ? firstEndpoints.start : firstEndpoints.end;
  let currentPointId = firstDirection === "forward" ? firstEndpoints.end : firstEndpoints.start;
  let currentEntityId = first.id;
  const used = new Set<EntityId>([first.id]);
  const edges: ContourEdge[] = [{ direction: firstDirection, entityId: first.id }];
  const pointIds: PointId[] = [startPointId, currentPointId];

  while (used.size < componentIds.length) {
    const next = (incidences.get(currentPointId) ?? []).find(
      (incidence) => incidence.entityId !== currentEntityId && !used.has(incidence.entityId),
    );
    if (!next) return null;
    const entity = entities.get(next.entityId);
    if (!entity) return null;
    const endpoints = endpointIds(entity);
    const direction: ContourDirection = next.endpoint === "start" ? "forward" : "reverse";
    currentPointId = direction === "forward" ? endpoints.end : endpoints.start;
    currentEntityId = entity.id;
    used.add(entity.id);
    edges.push({ direction, entityId: entity.id });
    pointIds.push(currentPointId);
  }
  if (currentPointId !== startPointId) return null;
  return {
    edges,
    entityIds: [...componentIds],
    id: `contour-${componentIds.join("-")}`,
    kind: "cycle",
    pointIds,
  };
}

function endpointIds(entity: PathEntity) {
  return { start: entity.startPointId, end: entity.endPointId };
}

function addIncidence(index: Map<PointId, Incidence[]>, incidence: Incidence) {
  const entries = index.get(incidence.pointId) ?? [];
  entries.push(incidence);
  index.set(incidence.pointId, entries);
}

function compareEntity(first: ResolvedSketchEntity, second: ResolvedSketchEntity) {
  return first.id.localeCompare(second.id);
}

function compareIncidence(first: Incidence, second: Incidence) {
  return (
    first.entityId.localeCompare(second.entityId) || first.endpoint.localeCompare(second.endpoint)
  );
}

function diagnosticKey(diagnostic: ConnectivityDiagnostic) {
  return `${diagnostic.code}:${diagnostic.entityIds.join(":")}:${diagnostic.pointIds.join(":")}`;
}
