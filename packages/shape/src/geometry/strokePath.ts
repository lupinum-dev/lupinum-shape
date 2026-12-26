import type { ResolvedSketchEntity } from "../model/entity";
import type { EntityId, PointId, StrokeId } from "../model/ids";
import { resolveEntities } from "../model/resolveEntity";
import type { SketchState } from "../model/sketch";
import type { SketchStroke } from "../model/stroke";
import type { ContourEdge } from "./connectivity";
import { serializeContourPath } from "./contourPaths";
import { planCornerRoundings } from "./cornerRounding";

export type StrokePath = {
  readonly edges: readonly ContourEdge[];
  readonly entityIds: readonly EntityId[];
  readonly closed: boolean;
  readonly d: string;
};
export type StrokePathDiagnostic = {
  readonly strokeId: StrokeId;
  readonly message: string;
};
export type StrokePathResult = {
  readonly path: StrokePath | null;
  readonly diagnostics: readonly StrokePathDiagnostic[];
};

type Edge = Extract<ResolvedSketchEntity, { kind: "line" | "arc" | "bezier" }>;
type Endpoint = {
  readonly entity: Edge;
  readonly direction: ContourEdge["direction"];
};

function outgoingAngle({ entity, direction }: Endpoint): number {
  const forward = direction === "forward";
  const point = forward ? entity.start : entity.end;
  if (entity.kind === "arc") {
    const sign = (entity.sweepDirection === "positive" ? 1 : -1) * (forward ? 1 : -1);
    return Math.atan2(sign * (point.x - entity.center.x), -sign * (point.y - entity.center.y));
  }
  const targets =
    entity.kind === "bezier"
      ? forward
        ? [entity.control1, entity.control2, entity.end]
        : [entity.control2, entity.control1, entity.start]
      : [forward ? entity.end : entity.start];
  // Coincident controls have zero first derivative; use the first nonzero derivative.
  const target = targets.find((candidate) => candidate.x !== point.x || candidate.y !== point.y);
  return target ? Math.atan2(target.y - point.y, target.x - point.x) : 0;
}

function pairEndpoints(incident: readonly Endpoint[], pairs: Map<Endpoint, Endpoint>): void {
  if (incident.length % 2 !== 0) return;
  const remaining = [...incident].sort((a, b) =>
    a.entity.id < b.entity.id
      ? -1
      : a.entity.id > b.entity.id
        ? 1
        : a.direction < b.direction
          ? -1
          : a.direction > b.direction
            ? 1
            : 0,
  );
  // Fix reciprocal pairs before walking so the seed and traversal direction cannot change them.
  while (remaining.length >= 2) {
    let bestAngle = Infinity;
    let firstIndex = 0;
    let secondIndex = 1;
    for (let i = 0; i < remaining.length; i++) {
      for (let j = i + 1; j < remaining.length; j++) {
        const a = remaining[i];
        const b = remaining[j];
        if (!a || !b) continue;
        const delta = outgoingAngle(b) - outgoingAngle(a) - Math.PI;
        const angle = Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta)));
        if (angle < bestAngle - 1e-6) {
          bestAngle = angle;
          firstIndex = i;
          secondIndex = j;
        }
      }
    }
    const first = remaining[firstIndex];
    const second = remaining[secondIndex];
    if (!first || !second) break;
    pairs.set(first, second);
    pairs.set(second, first);
    remaining.splice(secondIndex, 1);
    remaining.splice(firstIndex, 1);
  }
}

/** Walks endpoint identity, pairing even junctions by their straightest tangents. */
export function strokePath(
  sketch: SketchState,
  stroke: SketchStroke,
  format: (value: number) => string = String,
): StrokePathResult {
  const seed = sketch.entities.find((entity) => entity.id === stroke.seedEntityId);
  const skipped = (reason: string): StrokePathResult => ({
    path: null,
    diagnostics: [{ strokeId: stroke.id, message: "Stroke " + stroke.id + ": " + reason }],
  });
  if (!seed) return skipped("seed " + stroke.seedEntityId + " not found");
  if (seed.construction) return skipped("seed is construction geometry");

  const entities = resolveEntities(sketch);
  let edges: ContourEdge[] = [{ entityId: seed.id, direction: "forward" }];
  let closed = seed.kind === "circle" || seed.kind === "ellipse";
  if ("startPointId" in seed) {
    const incidences = new Map<PointId, Endpoint[]>();
    const endpoints = new Map<EntityId, readonly [Endpoint, Endpoint]>();
    for (const entity of entities) {
      if (entity.construction || !("startPointId" in entity)) continue;
      const start: Endpoint = { entity, direction: "forward" };
      const end: Endpoint = { entity, direction: "reverse" };
      endpoints.set(entity.id, [start, end]);
      for (const [pointId, endpoint] of [
        [entity.startPointId, start],
        [entity.endPointId, end],
      ] as const) {
        const incident = incidences.get(pointId) ?? [];
        incident.push(endpoint);
        incidences.set(pointId, incident);
      }
    }
    const pairs = new Map<Endpoint, Endpoint>();
    for (const incident of incidences.values()) pairEndpoints(incident, pairs);
    const visited = new Set<EntityId>([seed.id]);
    const seedEnds = endpoints.get(seed.id);
    const walk = (start: Endpoint | undefined) => {
      const tail: ContourEdge[] = [];
      let incoming = start;
      while (incoming) {
        const next = pairs.get(incoming);
        if (!next) break;
        if (visited.has(next.entity.id)) {
          if (next === seedEnds?.[0]) closed = true;
          break;
        }
        tail.push({ entityId: next.entity.id, direction: next.direction });
        visited.add(next.entity.id);
        const nextEnds = endpoints.get(next.entity.id);
        incoming = next.direction === "forward" ? nextEnds?.[1] : nextEnds?.[0];
      }
      return tail;
    };
    edges.push(...walk(seedEnds?.[1]));
    if (!closed) {
      const backward = walk(seedEnds?.[0]);
      edges = [
        ...backward.reverse().map((edge): ContourEdge => ({
          entityId: edge.entityId,
          direction: edge.direction === "forward" ? "reverse" : "forward",
        })),
        ...edges,
      ];
    }
  }
  const entityIds = edges.map((edge) => edge.entityId);
  const d = serializeContourPath(
    { edges, entityIds, kind: "startPointId" in seed ? "cycle" : "intrinsic" },
    entities,
    format,
    false,
    planCornerRoundings(sketch.points, entities).roundings,
    closed,
  );
  if (d === null) return skipped("path geometry cannot be resolved");
  return { path: { edges, entityIds, closed, d }, diagnostics: [] };
}
