import type { SketchEntity } from "../model/entity";
import { entityPointIds } from "../model/entity";
import type { EntityId, PointId } from "../model/ids";
import type { SketchRegion, RegionArea, LoopSeed } from "../model/region";
import type { SketchState } from "../model/sketch";
import { resolveEntities } from "../model/resolveEntity";
import { decodeRegionId } from "../schema/ids";
import {
  buildArrangement,
  containingLoopsFromEntities,
  type ArrangementFace,
} from "../geometry/arrangement";
import { boundaryWinding, sourcePiece } from "../geometry/arrangementGeometry";
import { rebuildClosedContours, type DerivedContour } from "../geometry/connectivity";
import {
  modelPointsCoincide,
  modelScalarsDiffer,
  modelParameterTolerance,
} from "../geometry/numericPolicy";
import type { SupportedSvgLoss } from "./svgImportTypes";

export type SvgPathPaint = {
  readonly name: string;
  readonly entities: readonly SketchEntity[];
  readonly fill: SketchRegion["fill"];
  readonly fillRule: SketchRegion["fillRule"];
};

type Result =
  | { readonly ok: true; readonly sketch: SketchState }
  | { readonly ok: false; readonly losses: readonly SupportedSvgLoss[] };

/** Keep classic imports intact unless paths share topology or painted area. */
export function importSvgArrangement(
  classic: SketchState,
  paints: readonly SvgPathPaint[],
): Result {
  if (paints.length < 2) return { ok: true, sketch: classic };
  const welded = weld(classic, paints);
  const arrangement = buildArrangement(welded);
  // Source edges retain document traversal and multiplicity, before welding changes connectivity.
  const sources = paints.map((paint) => ({
    ...paint,
    pieces: resolveEntities({ ...classic, entities: paint.entities }).flatMap((entity) =>
      entity.kind === "ellipse" ? [] : [sourcePiece(entity, 0, 1)],
    ),
  }));
  let overlap = false;
  const coveredSources = new Set<SvgPathPaint>();
  const painted = arrangement.faces.map((face) => {
    const covering = sources.filter((source) => {
      if (source.fill === "none") return false;
      const winding = boundaryWinding(source.pieces, face.samplePoint);
      return source.fillRule === "evenodd" ? Math.abs(winding) % 2 === 1 : winding !== 0;
    });
    for (const source of covering) coveredSources.add(source);
    overlap ||= covering.length > 1;
    return { face, paint: covering.at(-1) };
  });
  if (!overlap && welded === classic) return { ok: true, sketch: classic };
  const failure = (name: string, detail: string): Result => ({
    ok: false,
    losses: [{ code: "invalid-topology", detail: `${name}: ${detail}` }],
  });
  const unusable = arrangement.diagnostics.find((diagnostic) => diagnostic.code !== "overlap");
  if (unusable) {
    const owner = paints.find((paint) =>
      paint.entities.some((entity) => unusable.entityIds.includes(entity.id)),
    );
    return failure(owner?.name ?? sources[0]!.name, unusable.message);
  }

  const uncovered = sources.find((source) => source.fill !== "none" && !coveredSources.has(source));
  if (uncovered)
    return failure(uncovered.name, "Source paint has no representable arrangement face");

  const represented = new Set(
    arrangement.faces.flatMap((face) => face.pieces.map((piece) => piece.entityId)),
  );
  const paintedEntityIds = new Set(
    sources
      .filter((source) => source.fill !== "none")
      .flatMap((source) => source.entities.map((entity) => entity.id)),
  );
  const missing = welded.entities.find(
    (entity) => paintedEntityIds.has(entity.id) && !represented.has(entity.id),
  );
  if (missing) {
    const owner = paints.find((paint) => paint.entities.some((entity) => entity.id === missing.id));
    return failure(
      owner?.name ?? sources[0]!.name,
      "Source boundary is missing from the painted arrangement",
    );
  }

  const resolved = resolveEntities(welded);
  const loops = rebuildClosedContours(resolved).contours;
  const clauses = new Map<string, { signature: string; clause: RegionArea }>();
  for (const { face, paint } of painted) {
    // This is the engine's loop-membership authority used to evaluate Fill intent.
    const containing = new Set(
      containingLoopsFromEntities(resolved, face.samplePoint).map((loop) => loop.id),
    );
    const inside = loops.filter((loop) => containing.has(loop.id));
    if (inside.length === 0) {
      if (paint)
        return failure(paint.name, "Painted face cannot be expressed with closed loop seeds");
      continue;
    }
    const clause: RegionArea = {
      inside: inside.map((loop) => loopSeed(loop, loops)),
      outside: loops
        .filter((loop) => !containing.has(loop.id))
        .map((loop) => loopSeed(loop, loops)),
    };
    clauses.set(face.id, { clause, signature: [...containing].sort().join("|") });
  }
  // A clause selects every face with its loop memberships. Refuse any ambiguity,
  // including a painted and an unpainted face with the same membership.
  const bySignature = new Map<string, (typeof painted)[number]>();
  for (const entry of painted) {
    const signature = clauses.get(entry.face.id)?.signature;
    if (signature === undefined) continue;
    const previous = bySignature.get(signature);
    if (previous && paintKey(previous.paint?.fill) !== paintKey(entry.paint?.fill)) {
      return failure(
        entry.paint?.name ?? previous.paint!.name,
        "Face paint cannot be distinguished by closed loop seeds",
      );
    }
    bySignature.set(signature, entry);
  }

  const regions: SketchRegion[] = [];
  const remaining = painted.filter((entry) => entry.paint !== undefined);
  while (remaining.length) {
    const first = remaining.shift()!;
    const group = [first];
    for (let index = 0; index < group.length; index++) {
      for (let candidate = remaining.length - 1; candidate >= 0; candidate--) {
        const entry = remaining[candidate]!;
        if (
          paintKey(entry.paint!.fill) === paintKey(first.paint!.fill) &&
          facesMeet(group[index]!.face, entry.face)
        ) {
          group.push(entry);
          remaining.splice(candidate, 1);
        }
      }
    }
    const signatures = new Set(group.map(({ face }) => clauses.get(face.id)!.signature));
    if (remaining.some(({ face }) => signatures.has(clauses.get(face.id)!.signature))) {
      return failure(
        first.paint!.name,
        "Disconnected painted faces cannot be distinguished by closed loop seeds",
      );
    }
    const unique = new Map(
      group.map(({ face }) => {
        const entry = clauses.get(face.id)!;
        return [entry.signature, entry.clause];
      }),
    );
    const [initial, ...alternatives] = [...unique.values()];
    const seed = initial!.inside[0]!;
    regions.push({
      id: decodeRegionId(`svg-r${regions.length + 1}`),
      fill: first.paint!.fill,
      fillRule: "evenodd",
      outerSeedEntityId: seed.entityId,
      ...(seed.direction === undefined ? {} : { outerSeedDirection: seed.direction }),
      holeSeedEntityIds: [],
      area: { ...initial!, ...(alternatives.length ? { alternatives } : {}) },
    });
  }
  return { ok: true, sketch: { ...welded, regions } };
}

function paintKey(fill: SketchRegion["fill"] | undefined) {
  return JSON.stringify(fill);
}

/** Same seed choice as Studio Fill: prefer an unshared edge, otherwise name its side. */
function loopSeed(loop: DerivedContour, loops: readonly DerivedContour[]): LoopSeed {
  const own = loop.edges.find(
    (edge) => !loops.some((other) => other !== loop && other.entityIds.includes(edge.entityId)),
  );
  if (own) return { entityId: own.entityId };
  return { entityId: loop.edges[0]!.entityId, direction: loop.edges[0]!.direction };
}

function facesMeet(first: ArrangementFace, second: ArrangementFace) {
  return first.pieces.some((a) =>
    second.pieces.some(
      (b) =>
        a.entityId === b.entityId &&
        Math.min(Math.max(a.t0, a.t1), Math.max(b.t0, b.t1)) -
          Math.max(Math.min(a.t0, a.t1), Math.min(b.t0, b.t1)) >
          modelParameterTolerance,
    ),
  );
}

function weld(state: SketchState, paints: readonly SvgPathPaint[]): SketchState {
  const owners = new Map<PointId, Set<number>>();
  for (const [index, paint] of paints.entries()) {
    for (const id of paint.entities.flatMap(entityPointIds)) {
      const paths = owners.get(id) ?? new Set<number>();
      paths.add(index);
      owners.set(id, paths);
    }
  }
  const points: SketchState["points"][number][] = [];
  const ids = new Map<PointId, PointId>();
  for (const point of state.points) {
    const owner = owners.get(point.id);
    const coincident = points.filter((candidate) => modelPointsCoincide(candidate, point));
    const foreign =
      owner &&
      coincident.some((candidate) =>
        [...(owners.get(candidate.id) ?? [])].some((path) => !owner.has(path)),
      );
    const existing = foreign ? coincident[0] : undefined;
    if (existing && owner) {
      // A foreign path can join several coincident points from one source path
      // (for example, the separate centres of its two semicircles).
      const aliases = new Set(coincident.map((candidate) => candidate.id));
      for (const [id, canonical] of ids) {
        if (aliases.has(canonical)) ids.set(id, existing.id);
      }
      const paths = owners.get(existing.id)!;
      for (const candidate of coincident) {
        for (const path of owners.get(candidate.id) ?? []) paths.add(path);
      }
      for (const path of owner) paths.add(path);
      for (let index = points.length - 1; index >= 0; index--) {
        if (points[index] !== existing && aliases.has(points[index]!.id)) points.splice(index, 1);
      }
    }
    ids.set(point.id, existing?.id ?? point.id);
    if (!existing) points.push(point);
  }
  const pointId = (id: PointId) => ids.get(id)!;
  const entities: SketchEntity[] = [];
  const entityIds = new Map<EntityId, EntityId>();
  for (const original of state.entities) {
    let entity: SketchEntity;
    if (original.kind === "line")
      entity = {
        ...original,
        startPointId: pointId(original.startPointId),
        endPointId: pointId(original.endPointId),
      };
    else if (original.kind === "bezier")
      entity = {
        ...original,
        startPointId: pointId(original.startPointId),
        endPointId: pointId(original.endPointId),
        control1PointId: pointId(original.control1PointId),
        control2PointId: pointId(original.control2PointId),
      };
    else if (original.kind === "arc")
      entity = {
        ...original,
        startPointId: pointId(original.startPointId),
        endPointId: pointId(original.endPointId),
        centerPointId: pointId(original.centerPointId),
      };
    else entity = { ...original, centerPointId: pointId(original.centerPointId) };
    const existing = entities.find((candidate) => sameEdge(candidate, entity));
    entityIds.set(original.id, existing?.id ?? original.id);
    if (!existing) entities.push(entity);
  }
  if (points.length === state.points.length && entities.length === state.entities.length)
    return state;
  const used = new Set(entities.flatMap(entityPointIds));
  return {
    ...state,
    entities,
    points: points.filter((point) => used.has(point.id)),
    ...(state.strokes
      ? {
          strokes: state.strokes.map((stroke) => ({
            ...stroke,
            seedEntityId: entityIds.get(stroke.seedEntityId)!,
          })),
        }
      : {}),
  };
}

function sameEdge(first: SketchEntity, second: SketchEntity): boolean {
  if (first.kind === "circle" && second.kind === "circle")
    return (
      first.centerPointId === second.centerPointId &&
      !modelScalarsDiffer(first.radius, second.radius)
    );
  if (!("startPointId" in first) || !("startPointId" in second)) return false;
  const forward =
    first.startPointId === second.startPointId && first.endPointId === second.endPointId;
  const reverse =
    first.startPointId === second.endPointId && first.endPointId === second.startPointId;
  if (first.kind === "line" && second.kind === "line") return forward || reverse;
  if (first.kind === "arc" && second.kind === "arc")
    return (
      first.centerPointId === second.centerPointId &&
      ((forward && first.sweepDirection === second.sweepDirection) ||
        (reverse && first.sweepDirection !== second.sweepDirection))
    );
  if (first.kind === "bezier" && second.kind === "bezier")
    return (
      (forward &&
        first.control1PointId === second.control1PointId &&
        first.control2PointId === second.control2PointId) ||
      (reverse &&
        first.control1PointId === second.control2PointId &&
        first.control2PointId === second.control1PointId)
    );
  return false;
}
