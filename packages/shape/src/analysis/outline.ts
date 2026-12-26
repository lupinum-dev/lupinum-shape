import type { ShapeDocument } from "../model/shapeDocument";
import type { EntityId, PointId } from "../model/ids";
import { resolveEntities } from "../model/resolveEntity";
import { planCornerRoundings, trimmedArc, trimmedLine } from "../geometry/cornerRounding";
import { resolvedArcSpan } from "../geometry/arcSweep";
import { cubicBezierPoint } from "../geometry/transforms";
import type { PieceGeometry } from "../geometry/arrangementGeometry";
import { angleOnSweep, distanceToSegment } from "../geometry/distanceToEntity";
import { fills, pathLoops, piecesBounds } from "../geometry/pathLoops";
import { buildExportScene, type ExportScene } from "../export/exportScene";
import { fitCurve } from "../fit/fitCurve";

export type Point = { readonly x: number; readonly y: number };

/** Where an outline piece comes from in the model. */
export type EdgeSource =
  | { readonly kind: "entity"; readonly entityId: EntityId }
  | { readonly kind: "corner"; readonly pointId: PointId };

/** The drawn outline of a mark, piece by piece, after corner rounding. */
export type Edge =
  | {
      readonly kind: "line";
      readonly source: EdgeSource;
      readonly start: Point;
      readonly end: Point;
    }
  | {
      readonly kind: "arc";
      readonly source: EdgeSource;
      readonly center: Point;
      readonly radius: number;
      readonly startAngle: number;
      /** Signed travel in radians; a full circle is ±2π. */
      readonly sweep: number;
    }
  | {
      readonly kind: "curve";
      readonly source: EdgeSource;
      /** The curve as a fine polyline, for measuring; its first and last points are its ends. */
      readonly points: readonly Point[];
    };

/** A circle the outline uses: a drawn circle or arc, or a corner rounding. */
export type Circle = {
  readonly center: Point;
  readonly radius: number;
  readonly source: EdgeSource;
  readonly origin: "circle" | "arc" | "corner";
  readonly construction: boolean;
};

/** One filled piece of the mark, as closed loops, for asking what is inside. */
export type Piece = {
  readonly loops: readonly (readonly PieceGeometry[])[];
  readonly rule: "evenodd" | "nonzero";
  /** The piece's drawn extent: where it starts and stops on each axis. */
  readonly extent: Bounds;
};

export type Bounds = {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
};

/**
 * Tolerances relative to the mark, so the same rule holds for a 16-unit icon and a
 * 1000-unit emblem. `size` is the diagonal of the drawn outline.
 * - exact: numerical noise; the model makes it true.
 * - tight: invisible at 1000 px across the mark (0.2 % of the diagonal, 0.3°).
 * - loose: close enough to suggest making it exact (1 %, 1°).
 */
/** Tight tier: a departure this small, as a share of the mark's diagonal, the eye cannot see. */
export const tightShare = 2e-3;
/** Loose tier: close enough that the designer probably meant the ideal. */
export const looseShare = 1e-2;

export type MarkFrame = {
  readonly bounds: Bounds;
  readonly center: Point;
  readonly size: number;
  readonly exact: number;
  readonly tight: number;
  readonly loose: number;
  readonly tightAngle: number;
  readonly looseAngle: number;
};

export type Outline = {
  readonly frame: MarkFrame;
  /** Drawn, non-construction edges: the outline people see. */
  readonly edges: readonly Edge[];
  /** Every circle the model holds, construction circles included. */
  readonly circles: readonly Circle[];
  /** Construction lines, as drawn segments. */
  readonly constructionLines: readonly { readonly start: Point; readonly end: Point }[];
  readonly pieces: readonly Piece[];
  /** Points along the outline, spaced by about 1/300 of the mark, weighted equally. */
  readonly samples: readonly Point[];
};

const turn = 2 * Math.PI;

/** Reads the drawn outline of a document without changing or solving it. */
export type OutlineOptions = {
  /**
   * Read curves that are close to an arc or a line (within the loose tolerance) as that arc or
   * line, as "Make exact" would make them. The document is not changed.
   */
  readonly fitCurves?: boolean;
};

export function buildOutline(document: ShapeDocument, options: OutlineOptions = {}): Outline {
  const sketch = {
    ...document.sketch,
    entities: document.sketch.entities.filter((entity) => !entity.hidden),
  };
  const scene = buildExportScene(document.sketch, { precision: 6, includeSource: false });
  const unpainted = unpaintedEntities(scene);
  const entities = resolveEntities(sketch).filter((entity) => !unpainted.has(entity.id));
  // Curve fitting needs a sense of scale before the outline exists: the points' extent.
  const xs = sketch.points.map((point) => point.x);
  const ys = sketch.points.map((point) => point.y);
  const looseFit =
    looseShare *
    (Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) || 1);
  const roundings = planCornerRoundings(sketch.points, entities).roundings;
  const edges: Edge[] = [];
  const circles: Circle[] = [];
  const constructionLines: { start: Point; end: Point }[] = [];
  for (const entity of entities) {
    const source: EdgeSource = { kind: "entity", entityId: entity.id };
    if (entity.kind === "line") {
      if (entity.construction) {
        constructionLines.push({ start: entity.start, end: entity.end });
        continue;
      }
      const { start, end } = trimmedLine(entity, roundings);
      if (Math.hypot(end.x - start.x, end.y - start.y) > 0)
        edges.push({ kind: "line", source, start, end });
    } else if (entity.kind === "circle") {
      circles.push({
        center: entity.center,
        radius: entity.radius,
        source,
        origin: "circle",
        construction: entity.construction,
      });
      if (!entity.construction)
        edges.push({
          kind: "arc",
          source,
          center: entity.center,
          radius: entity.radius,
          startAngle: 0,
          sweep: turn,
        });
    } else if (entity.kind === "arc") {
      circles.push({
        center: entity.center,
        radius: entity.radius,
        source,
        origin: "arc",
        construction: entity.construction,
      });
      if (entity.construction) continue;
      const arc = trimmedArc(entity, roundings);
      const span = resolvedArcSpan(arc);
      if (span > 0)
        edges.push({
          kind: "arc",
          source,
          center: arc.center,
          radius: arc.radius,
          startAngle: arc.startAngle,
          sweep: arc.sweepDirection === "positive" ? span : -span,
        });
    } else if (entity.kind === "bezier") {
      if (entity.construction) continue;
      const fit = options.fitCurves ? fitCurve(entity) : null;
      if (fit && fit.deviation <= looseFit) {
        if (fit.kind === "line")
          edges.push({ kind: "line", source, start: entity.start, end: entity.end });
        else {
          const angle = (point: Point) =>
            Math.atan2(point.y - fit.center.y, point.x - fit.center.x);
          const raw = angle(entity.end) - angle(entity.start);
          const span = (((fit.sweepDirection === "positive" ? raw : -raw) % turn) + turn) % turn;
          circles.push({
            center: fit.center,
            radius: fit.radius,
            source,
            origin: "arc",
            construction: false,
          });
          edges.push({
            kind: "arc",
            source,
            center: fit.center,
            radius: fit.radius,
            startAngle: angle(entity.start),
            sweep: fit.sweepDirection === "positive" ? span : -span,
          });
        }
        continue;
      }
      edges.push({
        kind: "curve",
        source,
        points: Array.from({ length: 49 }, (_, index) => cubicBezierPoint(entity, index / 48)),
      });
    } else if (entity.kind === "ellipse") {
      if (entity.construction) continue;
      edges.push({
        kind: "curve",
        source,
        points: Array.from({ length: 97 }, (_, index) => ({
          x: entity.center.x + entity.radiusX * Math.cos((index / 96) * turn),
          y: entity.center.y + entity.radiusY * Math.sin((index / 96) * turn),
        })),
      });
    }
  }
  for (const rounding of roundings.values()) {
    const source: EdgeSource = { kind: "corner", pointId: rounding.pointId };
    circles.push({
      center: rounding.center,
      radius: rounding.radius,
      source,
      origin: "corner",
      construction: false,
    });
    const [a, b] = rounding.tangents.map(([, point]) =>
      Math.atan2(point.y - rounding.center.y, point.x - rounding.center.x),
    );
    // A rounding follows the shorter way between its tangent points.
    const delta = ((b! - a! + 3 * Math.PI) % turn) - Math.PI;
    edges.push({
      kind: "arc",
      source,
      center: rounding.center,
      radius: rounding.radius,
      startAngle: a!,
      sweep: delta,
    });
  }

  const pieces = filledPieces(document, scene);
  const strokeReach = Math.max(
    0,
    ...(document.sketch.strokes ?? []).map((stroke) => stroke.width / 2),
  );
  const bounds = edgesBounds(edges, strokeReach) ?? { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  const size = Math.hypot(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) || 1;
  const frame: MarkFrame = {
    bounds,
    center: { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 },
    size,
    exact: 1e-6 * size,
    tight: tightShare * size,
    loose: looseShare * size,
    tightAngle: (0.3 * Math.PI) / 180,
    looseAngle: Math.PI / 180,
  };
  return {
    frame,
    edges,
    circles,
    constructionLines,
    pieces,
    samples: edges.flatMap((edge) => sampleEdge(edge, size / 300)),
  };
}

/** Points along an edge, at most `step` apart, ends included. */
export function sampleEdge(edge: Edge, step: number): Point[] {
  if (edge.kind === "line") {
    const count = Math.max(1, Math.ceil(distance(edge.start, edge.end) / step));
    return Array.from({ length: count + 1 }, (_, index) =>
      lerp(edge.start, edge.end, index / count),
    );
  }
  if (edge.kind === "arc") {
    const count = Math.max(2, Math.ceil((Math.abs(edge.sweep) * edge.radius) / step));
    return Array.from({ length: count + 1 }, (_, index) =>
      polar(edge.center, edge.radius, edge.startAngle + (edge.sweep * index) / count),
    );
  }
  return edge.points.flatMap((point, index) => {
    if (index === 0) return [point];
    const previous = edge.points[index - 1]!;
    const count = Math.max(1, Math.ceil(distance(previous, point) / step));
    return Array.from({ length: count }, (_, k) => lerp(previous, point, (k + 1) / count));
  });
}

/** Shortest distance from a point to an edge. */
export function distanceToEdge(point: Point, edge: Edge): number {
  if (edge.kind === "line") return distanceToSegment(point, edge.start, edge.end);
  if (edge.kind === "arc") {
    const angle = Math.atan2(point.y - edge.center.y, point.x - edge.center.x);
    if (Math.abs(edge.sweep) >= turn - 1e-9 || angleOnSweep(angle, edge.startAngle, edge.sweep))
      return Math.abs(distance(point, edge.center) - edge.radius);
    return Math.min(
      distance(point, polar(edge.center, edge.radius, edge.startAngle)),
      distance(point, polar(edge.center, edge.radius, edge.startAngle + edge.sweep)),
    );
  }
  let best = Infinity;
  for (let index = 1; index < edge.points.length; index += 1)
    best = Math.min(best, distanceToSegment(point, edge.points[index - 1]!, edge.points[index]!));
  return best;
}

/** Shortest distance from a point to the outline. */
export function distanceToOutline(point: Point, edges: readonly Edge[]): number {
  let best = Infinity;
  for (const edge of edges) best = Math.min(best, distanceToEdge(point, edge));
  return best;
}

/** Whether a point lies inside a filled piece of the mark. */
export function insideFill(point: Point, pieces: readonly Piece[]): boolean {
  return pieces.some(({ loops, rule, extent }) => {
    if (
      point.x < extent.minX ||
      point.x > extent.maxX ||
      point.y < extent.minY ||
      point.y > extent.maxY
    )
      return false;
    return fills(loops.flat(), rule, point);
  });
}

export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
export const lerp = (a: Point, b: Point, t: number): Point => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});
export const polar = (center: Point, radius: number, angle: number): Point => ({
  x: center.x + radius * Math.cos(angle),
  y: center.y + radius * Math.sin(angle),
});

function edgesBounds(edges: readonly Edge[], pad: number): Bounds | null {
  let bounds: Bounds | null = null;
  for (const edge of edges)
    for (const point of sampleEdge(edge, Infinity).concat(
      edge.kind === "arc" ? arcExtremes(edge) : [],
    )) {
      bounds = bounds
        ? {
            minX: Math.min(bounds.minX, point.x - pad),
            minY: Math.min(bounds.minY, point.y - pad),
            maxX: Math.max(bounds.maxX, point.x + pad),
            maxY: Math.max(bounds.maxY, point.y + pad),
          }
        : { minX: point.x - pad, minY: point.y - pad, maxX: point.x + pad, maxY: point.y + pad };
    }
  return bounds;
}

/** The points where an arc reaches furthest left, right, up and down, when it passes them. */
function arcExtremes(arc: {
  readonly center: Point;
  readonly radius: number;
  readonly startAngle: number;
  readonly sweep: number;
}): Point[] {
  return [0, Math.PI / 2, Math.PI, -Math.PI / 2]
    .filter(
      (angle) =>
        Math.abs(arc.sweep) >= turn - 1e-9 || angleOnSweep(angle, arc.startAngle, arc.sweep),
    )
    .map((angle) => polar(arc.center, arc.radius, angle));
}

/**
 * Entities nothing paints: outside every filled and stroked path, with no stroke of their own
 * (an artboard frame left in a source file). Nobody sees them, so they are not the mark.
 */
function unpaintedEntities(scene: ExportScene): Set<string> {
  return new Set(
    scene.objects.flatMap((object) =>
      object.kind === "entity" &&
      !object.entity.construction &&
      object.entity.appearance?.stroke === "none"
        ? [object.entity.id]
        : [],
    ),
  );
}

/** The filled pieces as the export draws them (area intent and holes resolved). */
export function filledPieces(
  document: ShapeDocument,
  scene: ExportScene = buildExportScene(document.sketch, { precision: 6, includeSource: false }),
): Piece[] {
  return scene.objects.flatMap((object) => {
    if (object.kind !== "path" || object.strokeId || object.appearance.fill === "none") return [];
    const loops = (pathLoops(object.d) ?? []).flatMap((loop) => (loop.closed ? [loop.pieces] : []));
    const extent = piecesBounds(loops.flat());
    if (!extent) return [];
    return [
      {
        loops,
        rule: object.fillRule ?? "nonzero",
        extent,
      },
    ];
  });
}
