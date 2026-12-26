import type { ResolvedSketchEntity } from "../model/entity";
import type { EntityId, PointId } from "../model/ids";
import type { SketchState } from "../model/sketch";
import type { SketchPoint } from "../model/point";
import { resolveEntitySelection } from "../model/resolveEntity";
import { rebuildClosedContours, type DerivedContour } from "./connectivity";
import { contourCornerJunction } from "./contourPaths";
import type { CornerRounding } from "./cornerRounding";
import { resolvedArcSpan, resolvedArcTravel } from "./arcSweep";
import { intersectLineSegments } from "./segmentIntersections";
import { intersectLineCircle, intersectCircles } from "./circleIntersections";
import { intersectArcs, intersectCircleArc } from "./arcIntersections";
import { intersectCubicBezierLine } from "./bezierLineIntersections";
import {
  intersectCubicBezierArc,
  intersectCubicBezierCircle,
  intersectCubicBeziers,
  cubicSelfIntersection,
  cubicParametersAt,
  type CurveIntersectionHit,
} from "./curveIntersections";
import {
  modelCoordinateTolerance,
  modelParameterTolerance,
  modelPointsCoincide,
} from "./numericPolicy";
import {
  boundaryArea,
  boundaryPath,
  interiorSample,
  piecePoint,
  pieceDerivative,
  sourcePiece,
  strictlyContains,
  type ArrangementSource,
  type PieceGeometry,
} from "./arrangementGeometry";

export type ArrangementPiece = {
  readonly entityId: EntityId;
  /** Parameters follow boundary traversal: reverse pieces have t0 > t1. */
  readonly t0: number;
  readonly t1: number;
  /** Circles contribute exact circular arcs. */
  readonly kind: "line" | "arc" | "bezier";
};
export type ArrangementFace = {
  readonly id: string;
  /** In path order; holes follow the outer boundary in separate SVG subpaths. */
  readonly pieces: readonly ArrangementPiece[];
  readonly d: string;
  readonly area: number;
  readonly samplePoint: SketchPoint;
};
export type ArrangementDiagnostic = {
  readonly code: "unsupported" | "degenerate" | "overlap" | "no-interior";
  readonly entityIds: readonly EntityId[];
  readonly message: string;
};
export type ArrangementResult = {
  readonly faces: readonly ArrangementFace[];
  readonly diagnostics: readonly ArrangementDiagnostic[];
};
type Cut = { t: number; point: SketchPoint };
type GraphPiece = {
  source: ArrangementSource;
  t0: number;
  t1: number;
  start: number;
  end: number;
  geometry: PieceGeometry;
};
type HalfEdge = { piece: GraphPiece; forward: boolean; from: number; to: number; twin: HalfEdge };
type Boundary = { edges: HalfEdge[]; geometry: PieceGeometry[]; area: number; component: number };

/**
 * Derives crossings and bounded faces without editing the sketch. Part 1 uses
 * resolved sharp edges: point corner roundings are deliberately ignored.
 * Coincident pieces have one graph edge and an overlap diagnostic.
 */
export function buildArrangement(sketch: SketchState): ArrangementResult {
  return buildArrangementFromEntities(
    resolveEntitySelection(
      sketch,
      sketch.entities.filter((entity) => !entity.hidden && !entity.construction),
    ),
  );
}

/** Resolved counterpart used by rendering projections without reconstructing durable state. */
export function buildArrangementFromEntities(
  entities: readonly ResolvedSketchEntity[],
): ArrangementResult {
  const diagnostics: ArrangementDiagnostic[] = [];
  const sources = drawnSources(entities, diagnostics);
  const cuts = new Map(sources.map((source) => [source.id, initialCuts(source)]));
  for (let i = 0; i < sources.length; i++) {
    const a = sources[i]!;
    if (a.kind === "bezier") {
      const self = cubicSelfIntersection(a);
      if (self)
        cuts
          .get(a.id)!
          .push(
            { t: self.firstParameter, point: self.point },
            { t: self.secondParameter, point: self.point },
          );
    }
    for (let j = i + 1; j < sources.length; j++) {
      const b = sources[j]!;
      const { hits, overlap } = pairIntersections(a, b);
      if (overlap) {
        diagnostics.push({
          code: "overlap",
          entityIds: [a.id, b.id],
          message: "Coincident drawn edges share a boundary",
        });
        // Carrier overlaps must split at both sources' endpoints as well.
        for (const [first, second] of [
          [a, b],
          [b, a],
        ]) {
          for (const cut of initialCuts(first!)) {
            const t = parameterAt(second!, cut.point);
            if (t !== null && onSource(second!, cut.point))
              cuts.get(second!.id)!.push({ t, point: cut.point });
          }
        }
      }
      for (const hit of hits) {
        cuts.get(a.id)!.push({ t: hit.firstParameter, point: hit.point });
        cuts.get(b.id)!.push({ t: hit.secondParameter, point: hit.point });
      }
    }
  }
  const vertices: SketchPoint[] = [];
  const vertex = (point: SketchPoint) => {
    const index = vertices.findIndex((p) => modelPointsCoincide(p, point));
    if (index >= 0) return index;
    vertices.push(point);
    return vertices.length - 1;
  };
  const pieces: GraphPiece[] = [];
  for (const source of sources) {
    const endpoints = initialCuts(source);
    const sorted = cuts
      .get(source.id)!
      // Singular cubic endpoints can yield several numerically distinct roots.
      // Canonicalize contacts at a model-coincident endpoint before graph tracing,
      // so a zero-length self-loop cannot consume the enclosing face walk.
      .map(
        (cut) =>
          endpoints
            .filter((endpoint) => modelPointsCoincide(endpoint.point, cut.point))
            .sort((a, b) => Math.abs(a.t - cut.t) - Math.abs(b.t - cut.t))[0] ?? cut,
      )
      .sort((a, b) => a.t - b.t)
      .filter((cut, i, all) => i === 0 || cut.t - all[i - 1]!.t > modelParameterTolerance);
    for (let i = 1; i < sorted.length; i++) {
      const a = sorted[i - 1]!,
        b = sorted[i]!;
      const geometry = sourcePiece(source, a.t, b.t);
      const piece = {
        source,
        t0: a.t,
        t1: b.t,
        start: vertex(a.point),
        end: vertex(b.point),
        geometry,
      };
      if (!pieces.some((previous) => samePiece(previous, piece))) pieces.push(piece);
    }
  }
  const boundaries = traceBoundaries(pieces);
  const bounded = boundaries.filter((boundary) => boundary.area < 0);
  const holes = new Map<Boundary, Boundary[]>();
  for (const boundary of boundaries.filter((candidate) => candidate.area > 0)) {
    // The outside walk of a disconnected component is a hole in its enclosing face.
    const witness = piecePoint(boundary.geometry[0]!, 0.5);
    const parent = bounded
      .filter(
        (candidate) =>
          candidate.component !== boundary.component &&
          strictlyContains([candidate.geometry], witness),
      )
      .sort((a, b) => Math.abs(a.area) - Math.abs(b.area))[0];
    if (parent) {
      const entries = holes.get(parent) ?? [];
      entries.push(boundary);
      holes.set(parent, entries);
    }
  }
  const faces: ArrangementFace[] = [];
  for (const outer of bounded) {
    const rings = [outer, ...(holes.get(outer) ?? [])];
    const geometry = rings.map((ring) => ring.geometry);
    const facePieces = rings.flatMap((ring) => ring.edges.map(publicPiece));
    const samplePoint = interiorSample(geometry);
    if (!samplePoint) {
      diagnostics.push({
        code: "no-interior",
        entityIds: [...new Set(facePieces.map((piece) => piece.entityId))].sort(),
        message: "Face has no interior wider than the coordinate tolerance",
      });
      continue;
    }
    faces.push({
      id: faceId(facePieces),
      pieces: facePieces,
      d: geometry.map((ring) => boundaryPath(ring)).join(" "),
      area: -rings.reduce((sum, ring) => sum + ring.area, 0),
      samplePoint,
    });
  }
  faces.sort((a, b) => a.id.localeCompare(b.id));
  diagnostics.sort((a, b) =>
    `${a.code}:${a.entityIds.join(":")}`.localeCompare(`${b.code}:${b.entityIds.join(":")}`),
  );
  return { faces, diagnostics };
}

/** Union selected faces, cancelling shared edges before tracing exact boundary rings. */
export function mergeArrangementFaces(
  entities: readonly ResolvedSketchEntity[],
  faces: readonly ArrangementFace[],
  format: (value: number) => string = String,
  roundings?: ReadonlyMap<PointId, CornerRounding>,
) {
  const byId = new Map(drawnSources(entities, []).map((source) => [source.id, source]));
  const vertices: SketchPoint[] = [];
  const vertex = (point: SketchPoint) => {
    const index = vertices.findIndex((p) => modelPointsCoincide(p, point));
    if (index >= 0) return index;
    vertices.push(point);
    return vertices.length - 1;
  };
  const boundaryPieces: GraphPiece[] = [];
  for (const piece of faces.flatMap((face) => face.pieces)) {
    const source = byId.get(piece.entityId)!;
    const geometry = sourcePiece(source, piece.t0, piece.t1);
    const edge: GraphPiece = {
      source,
      t0: piece.t0,
      t1: piece.t1,
      geometry,
      start: vertex(piecePoint(geometry, 0)),
      end: vertex(piecePoint(geometry, 1)),
    };
    const shared = boundaryPieces.findIndex((previous) => samePiece(previous, edge));
    if (shared >= 0) boundaryPieces.splice(shared, 1);
    else boundaryPieces.push(edge);
  }
  // Selected faces traverse with their interior on the right. Keep that orientation
  // for both outer rings and holes, rather than filling every bounded graph cycle.
  return traceBoundaries(boundaryPieces)
    .filter((boundary) => boundary.edges.every((edge) => edge.forward))
    .map((boundary) => ({
      id: faceId(boundary.edges.map(publicPiece)),
      d: boundaryPath(
        coalescedGeometry(
          boundary.edges.map((edge) => edge.piece),
          roundings,
        ),
        format,
      ),
      area: boundary.area,
      entityIds: [...new Set(boundary.edges.map((edge) => edge.piece.source.id))],
    }));
}

function coalescedGeometry(
  pieces: readonly GraphPiece[],
  roundings?: ReadonlyMap<PointId, CornerRounding>,
): PieceGeometry[] {
  // Start at a source change so the circle's artificial t=0 seam can join too.
  const change = pieces.findIndex(
    (piece, i) => piece.source.id !== pieces[(i + pieces.length - 1) % pieces.length]!.source.id,
  );
  const ordered = change < 0 ? [...pieces] : [...pieces.slice(change), ...pieces.slice(0, change)];
  const merged: GraphPiece[] = [];
  for (const piece of ordered) {
    const previous = merged.at(-1);
    const sameDirection = previous && (previous.t1 - previous.t0) * (piece.t1 - piece.t0) > 0;
    const parameterGap = previous ? previous.t1 - piece.t0 : Infinity;
    // At a cubic self-crossing, equal endpoints need not be adjacent parameters.
    // Only circles may wrap across the artificial t=0 seam.
    const contiguous =
      Math.abs(parameterGap) <= modelParameterTolerance ||
      (piece.source.kind === "circle" &&
        Math.abs(parameterGap - Math.round(parameterGap)) <= modelParameterTolerance);
    const t1 =
      previous && piece.source.kind === "circle" ? previous.t1 + piece.t1 - piece.t0 : piece.t1;
    if (
      previous &&
      previous.source.id === piece.source.id &&
      sameDirection &&
      contiguous &&
      (piece.source.kind !== "circle" || Math.abs(t1 - previous.t0) < 1 - modelParameterTolerance)
    ) {
      previous.t1 = t1;
      previous.geometry = sourcePiece(previous.source, previous.t0, t1);
    } else merged.push({ ...piece });
  }
  if (!roundings?.size) return merged.map((piece) => piece.geometry);
  // Only original point junctions can round. Arrangement crossings remain sharp;
  // coalescing first keeps internal face cuts from splitting a retained source edge.
  const junctions = merged.map((piece, index) => {
    const next = merged[(index + 1) % merged.length]!;
    const forward = piece.t1 > piece.t0;
    const nextForward = next.t1 > next.t0;
    if (
      Math.abs(piece.t1 - (forward ? 1 : 0)) > modelParameterTolerance ||
      Math.abs(next.t0 - (nextForward ? 0 : 1)) > modelParameterTolerance
    )
      return undefined;
    return contourCornerJunction(
      piece.source,
      forward ? "forward" : "reverse",
      next.source,
      nextForward ? "forward" : "reverse",
      roundings,
    );
  });
  return merged.flatMap((piece, index): PieceGeometry[] => {
    const previous = junctions[(index + merged.length - 1) % merged.length];
    const junction = junctions[index];
    const t0 = previous ? tangentParameter(previous.outgoing, previous.to) : piece.t0;
    const t1 = junction ? tangentParameter(junction.incoming, junction.from) : piece.t1;
    const geometry = sourcePiece(piece.source, t0, t1);
    if (!junction) return [geometry];
    const { center, radius } = junction.rounding;
    const startAngle = Math.atan2(junction.from.y - center.y, junction.from.x - center.x);
    const endAngle = Math.atan2(junction.to.y - center.y, junction.to.x - center.x);
    const sign = junction.sweep ? 1 : -1;
    const travel =
      (((sign * (endAngle - startAngle)) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    return [geometry, { kind: "arc", center, radius, startAngle, sweep: sign * travel }];
  });
}

function tangentParameter(
  source: Extract<ArrangementSource, { kind: "line" | "arc" }>,
  point: SketchPoint,
): number {
  if (source.kind === "line") {
    const dx = source.end.x - source.start.x;
    const dy = source.end.y - source.start.y;
    return (
      ((point.x - source.start.x) * dx + (point.y - source.start.y) * dy) / (dx * dx + dy * dy)
    );
  }
  return (
    resolvedArcTravel(source, Math.atan2(point.y - source.center.y, point.x - source.center.x)) /
    resolvedArcSpan(source)
  );
}

/** Closed source loops containing a point strictly inside, in stable contour order. */
export function containingLoopsFromEntities(
  resolved: readonly ResolvedSketchEntity[],
  point: SketchPoint,
): readonly DerivedContour[] {
  const entities = drawnSources(resolved, []);
  const byId = new Map(entities.map((entity) => [entity.id, entity]));
  return rebuildClosedContours(entities).contours.filter((contour) => {
    const geometry = contour.edges.flatMap((edge) => {
      const source = byId.get(edge.entityId)!;
      if (source.kind === "circle")
        return [sourcePiece(source, 0, 0.5), sourcePiece(source, 0.5, 1)];
      return [
        sourcePiece(
          source,
          edge.direction === "forward" ? 0 : 1,
          edge.direction === "forward" ? 1 : 0,
        ),
      ];
    });
    return strictlyContains([geometry], point);
  });
}

function drawnSources(
  resolved: readonly ResolvedSketchEntity[],
  diagnostics: ArrangementDiagnostic[],
): ArrangementSource[] {
  const entities = resolved
    .filter((entity) => !entity.construction && !entity.hidden)
    .sort((a, b) => a.id.localeCompare(b.id));
  return entities.flatMap((entity): ArrangementSource[] => {
    if (entity.kind === "ellipse") {
      diagnostics.push({
        code: "unsupported",
        entityIds: [entity.id],
        message: "Ellipse arrangements are not supported",
      });
      return [];
    }
    const geometry = sourcePiece(entity, 0, 1);
    const points = [piecePoint(geometry, 0), piecePoint(geometry, 0.5), piecePoint(geometry, 1)];
    const invalid =
      !points.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y)) ||
      (entity.kind === "circle" || entity.kind === "arc"
        ? entity.radius <= 0 || (entity.kind === "arc" && resolvedArcSpan(entity) === 0)
        : entity.kind === "line"
          ? modelPointsCoincide(entity.start, entity.end)
          : [entity.control1, entity.control2, entity.end].every((point) =>
              modelPointsCoincide(entity.start, point),
            ));
    if (invalid) {
      diagnostics.push({
        code: "degenerate",
        entityIds: [entity.id],
        message: "Drawn edge has degenerate geometry",
      });
      return [];
    }
    return [entity];
  });
}
function initialCuts(source: ArrangementSource): Cut[] {
  const parameters =
    source.kind === "circle" || (source.kind === "arc" && resolvedArcSpan(source) >= 2 * Math.PI)
      ? [0, 0.5, 1]
      : [0, 1];
  return parameters.map((t) => ({ t, point: piecePoint(sourcePiece(source, 0, 1), t) }));
}

function pairIntersections(
  a: ArrangementSource,
  b: ArrangementSource,
): { hits: readonly CurveIntersectionHit[]; overlap: boolean } {
  if (a.kind === "bezier" || b.kind === "bezier") {
    if (a.kind !== "bezier") {
      const result = pairIntersections(b, a);
      return {
        ...result,
        hits: result.hits.map((hit) => ({
          ...hit,
          firstParameter: hit.secondParameter,
          secondParameter: hit.firstParameter,
        })),
      };
    }
    if (b.kind === "line") {
      const result = intersectCubicBezierLine(a, b);
      return {
        overlap: result.kind === "overlap",
        hits:
          result.kind === "intersections" || result.kind === "tangent"
            ? result.hits.map((hit) => ({
                firstParameter: hit.bezierParameter,
                secondParameter: hit.lineParameter,
                point: hit.point,
              }))
            : [],
      };
    }
    const result =
      b.kind === "bezier"
        ? intersectCubicBeziers(a, b)
        : b.kind === "arc"
          ? intersectCubicBezierArc(a, b)
          : intersectCubicBezierCircle(a, b);
    return {
      hits: result.kind === "intersections" ? result.hits : [],
      overlap: result.kind === "overlap",
    };
  }
  if (a.kind === "line" && b.kind === "line") {
    const result = intersectLineSegments(a, b);
    return {
      hits: result.kind === "intersections" ? result.hits : [],
      overlap: result.kind === "overlap",
    };
  }
  if (a.kind === "arc" && b.kind === "arc") {
    const result = intersectArcs(a, b);
    const hits =
      result.kind === "intersections" ? result.hits : result.kind === "tangent" ? [result.hit] : [];
    return {
      overlap: result.kind === "overlap",
      hits: hits.map((hit) => ({
        firstParameter: hit.firstArcParameter,
        secondParameter: hit.secondArcParameter,
        point: hit.point,
      })),
    };
  }
  if (a.kind === "circle" && b.kind === "arc") {
    const result = intersectCircleArc(a, b);
    const hits =
      result.kind === "intersections" ? result.hits : result.kind === "tangent" ? [result.hit] : [];
    return {
      overlap: result.kind === "overlap",
      hits: hits.map((hit) => ({
        firstParameter: hit.circleParameter,
        secondParameter: hit.arcParameter,
        point: hit.point,
      })),
    };
  }
  if (a.kind === "arc" && b.kind === "circle") {
    const result = pairIntersections(b, a);
    return {
      ...result,
      hits: result.hits.map((hit) => ({
        ...hit,
        firstParameter: hit.secondParameter,
        secondParameter: hit.firstParameter,
      })),
    };
  }
  if (b.kind === "line") {
    const result = pairIntersections(b, a);
    return {
      ...result,
      hits: result.hits.map((hit) => ({
        ...hit,
        firstParameter: hit.secondParameter,
        secondParameter: hit.firstParameter,
      })),
    };
  }
  const result = a.kind === "line" ? intersectLineCircle(a, b) : intersectCircles(a, b);
  const points =
    result.kind === "intersections"
      ? result.hits.map((hit) => hit.point)
      : result.kind === "tangent"
        ? [result.hit.point]
        : [];
  const hits = points.flatMap((point) => {
    const t = parameterAt(a, point),
      u = parameterAt(b, point);
    return t === null || u === null ? [] : [{ firstParameter: t, secondParameter: u, point }];
  });
  return { hits, overlap: result.kind === "overlap" };
}
function parameterAt(source: ArrangementSource, point: SketchPoint): number | null {
  if (source.kind === "bezier") return cubicParametersAt(source, point)[0] ?? null;
  if (source.kind === "line") {
    const dx = source.end.x - source.start.x,
      dy = source.end.y - source.start.y;
    const t =
      ((point.x - source.start.x) * dx + (point.y - source.start.y) * dy) / (dx ** 2 + dy ** 2);
    return boundedParameter(t);
  }
  const angle = Math.atan2(point.y - source.center.y, point.x - source.center.x);
  if (source.kind === "circle") return (angle / (2 * Math.PI) + 1) % 1;
  const travel = resolvedArcTravel(source, angle);
  if (2 * Math.PI - travel <= modelParameterTolerance) return 0;
  return boundedParameter(travel / resolvedArcSpan(source));
}
function boundedParameter(t: number) {
  return t < -modelParameterTolerance || t > 1 + modelParameterTolerance
    ? null
    : t <= modelParameterTolerance
      ? 0
      : t >= 1 - modelParameterTolerance
        ? 1
        : t;
}
function onSource(source: ArrangementSource, point: SketchPoint) {
  const t = parameterAt(source, point);
  if (t === null) return false;
  return modelPointsCoincide(piecePoint(sourcePiece(source, 0, 1), t), point);
}
function samePiece(a: GraphPiece, b: GraphPiece) {
  const forward = a.start === b.start && a.end === b.end,
    reverse = a.start === b.end && a.end === b.start;
  return (
    (forward || reverse) &&
    [0.25, 0.5, 0.75].every((t) =>
      modelPointsCoincide(piecePoint(a.geometry, t), piecePoint(b.geometry, forward ? t : 1 - t)),
    )
  );
}

function traceBoundaries(pieces: readonly GraphPiece[]): Boundary[] {
  const outgoing = new Map<number, HalfEdge[]>();
  const halfEdges: HalfEdge[] = [];
  for (const piece of pieces) {
    // The two directed incidences are linked before either is traversed.
    const forward: HalfEdge = {
      piece,
      forward: true,
      from: piece.start,
      to: piece.end,
      get twin() {
        return backward;
      },
    };
    const backward: HalfEdge = {
      piece,
      forward: false,
      from: piece.end,
      to: piece.start,
      twin: forward,
    };
    halfEdges.push(forward, backward);
    for (const edge of [forward, backward]) {
      const entries = outgoing.get(edge.from) ?? [];
      entries.push(edge);
      outgoing.set(edge.from, entries);
    }
  }
  // Remove every bridge, including dangling chains and connectors between loops.
  const bridges = graphBridges(outgoing);
  for (const [vertex, entries] of outgoing) {
    const retained = entries.filter((edge) => !bridges.has(edge.piece));
    const speeds = retained
      .map((edge) => {
        const d = pieceDerivative(edgeGeometry(edge), 0);
        return Math.hypot(d.x, d.y);
      })
      .filter((speed) => speed > 0);
    const sampleDistance = Math.min(...speeds) * 1e-5;
    outgoing.set(
      vertex,
      retained.sort((a, b) => compareOutgoing(a, b, sampleDistance)),
    );
  }
  const components = new Map<number, number>();
  for (const vertex of outgoing.keys()) {
    if (components.has(vertex)) continue;
    const stack = [vertex];
    while (stack.length) {
      const next = stack.pop()!;
      if (components.has(next)) continue;
      components.set(next, vertex);
      stack.push(...outgoing.get(next)!.map((edge) => edge.to));
    }
  }
  const visited = new Set<HalfEdge>();
  const boundaries: Boundary[] = [];
  for (const start of halfEdges) {
    if (visited.has(start) || bridges.has(start.piece)) continue;
    let current = start;
    const edges: HalfEdge[] = [];
    do {
      visited.add(current);
      edges.push(current);
      const entries = outgoing.get(current.to)!;
      current = entries[(entries.indexOf(current.twin) + 1) % entries.length]!;
    } while (current !== start);
    const geometry = edges.map(edgeGeometry);
    const area = boundaryArea(geometry);
    const anchors = geometry.map((piece) => piecePoint(piece, 0));
    const perimeterScale = geometry.reduce((sum, piece) => {
      const d = pieceDerivative(piece, 0.5);
      return sum + Math.hypot(d.x, d.y);
    }, 0);
    if (Math.abs(area) > modelCoordinateTolerance(anchors, perimeterScale) * perimeterScale)
      boundaries.push({ edges, geometry, area, component: components.get(start.from)! });
  }
  return boundaries;
}
function graphBridges(outgoing: ReadonlyMap<number, readonly HalfEdge[]>) {
  const bridges = new Set<GraphPiece>(),
    discovery = new Map<number, number>(),
    low = new Map<number, number>();
  let serial = 0;
  const visit = (vertex: number, parent?: GraphPiece) => {
    discovery.set(vertex, ++serial);
    low.set(vertex, serial);
    for (const edge of outgoing.get(vertex) ?? []) {
      if (edge.piece === parent) continue;
      if (!discovery.has(edge.to)) {
        visit(edge.to, edge.piece);
        low.set(vertex, Math.min(low.get(vertex)!, low.get(edge.to)!));
        if (low.get(edge.to)! > discovery.get(vertex)!) bridges.add(edge.piece);
      } else low.set(vertex, Math.min(low.get(vertex)!, discovery.get(edge.to)!));
    }
  };
  for (const vertex of outgoing.keys()) if (!discovery.has(vertex)) visit(vertex);
  return bridges;
}
function edgeGeometry(edge: HalfEdge) {
  return edge.forward
    ? edge.piece.geometry
    : sourcePiece(edge.piece.source, edge.piece.t1, edge.piece.t0);
}
function compareOutgoing(a: HalfEdge, b: HalfEdge, sampleDistance: number) {
  const angle = (edge: HalfEdge, sample = false) => {
    const geometry = edgeGeometry(edge),
      derivative = pieceDerivative(geometry, 0);
    const speed = Math.hypot(derivative.x, derivative.y);
    // Equal parameter steps cannot order internally tangent circles: their
    // tangent rotation is identical even when their radii differ. Sample at
    // the same travel distance so curvature orders the outgoing incidences.
    const d =
      sample || speed === 0
        ? pieceDerivative(geometry, speed === 0 ? 1e-5 : Math.min(1e-3, sampleDistance / speed))
        : derivative;
    const value = (Math.atan2(d.y, d.x) + 2 * Math.PI) % (2 * Math.PI);
    return !sample && (value < 1e-12 || 2 * Math.PI - value < 1e-12) ? 0 : value;
  };
  const first = angle(a),
    second = angle(b);
  if (Math.abs(first - second) > 1e-12) return first - second;
  const offset = (value: number, base: number) =>
    Math.atan2(Math.sin(value - base), Math.cos(value - base));
  return (
    offset(angle(a, true), first) - offset(angle(b, true), first) ||
    a.piece.source.id.localeCompare(b.piece.source.id) ||
    a.piece.t0 - b.piece.t0
  );
}
function publicPiece(edge: HalfEdge): ArrangementPiece {
  return {
    entityId: edge.piece.source.id,
    t0: edge.forward ? edge.piece.t0 : edge.piece.t1,
    t1: edge.forward ? edge.piece.t1 : edge.piece.t0,
    kind: edge.piece.geometry.kind,
  };
}
function faceId(pieces: readonly ArrangementPiece[]) {
  const identities = pieces
    .map(
      (piece) =>
        `${piece.entityId.length}:${piece.entityId}:${Math.min(piece.t0, piece.t1).toFixed(10)}:${Math.max(piece.t0, piece.t1).toFixed(10)}`,
    )
    .sort();
  return `arrangement-${identities.join("|")}`;
}
