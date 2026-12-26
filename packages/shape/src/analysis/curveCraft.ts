import type { ShapeDocument } from "../model/shapeDocument";
import { modelJoins } from "./joins";
import { insideFill, sampleEdge, type Outline, type Point } from "./outline";
import { distance } from "../geometry/vector";

/**
 * How a drawn outline is made, measured from the outline alone: how thick the mark is along its
 * edge, where it comes to a point, and how its curves join. These are measurements, not rules:
 * a slide may say them, and nothing in the model has to keep them.
 */
export type CurveCraft = {
  /** Local thickness along the outline, away from corners. */
  readonly samples: readonly Thickness[];
  /** Corners sharper than a tip: where the mark comes to a point. */
  readonly tips: readonly { readonly point: Point; readonly angle: number }[];
  /** Joins between curves and arcs: how many are smooth, and how many keep their curvature. */
  readonly joins: {
    readonly smooth: number;
    readonly curvature: number;
    readonly corners: number;
  };
};

export type Thickness = {
  readonly point: Point;
  /** Diameter of the largest circle inside the mark that touches the outline here. */
  readonly width: number;
};

/** A corner this sharp (interior angle, degrees) reads as a point, not as a corner. */
const tipAngle = 25;
/** Tangent directions within this many degrees meet without a corner the eye can see. */
const smoothAngle = 2;

export function curveCraft(outline: Outline, document: ShapeDocument): CurveCraft {
  const { frame, edges, pieces } = outline;
  const step = frame.size / 240;
  const joins = modelJoins(document);
  const corners = joins.filter((join) => join.turn > smoothAngle);
  const tips = corners
    .filter(
      (join) =>
        join.pieces === 2 &&
        180 - join.turn <= tipAngle &&
        join.wedge !== null &&
        // The mark fills the angle: a point of the mark, not a notch cut into it.
        insideFill(add(join.point, join.wedge, frame.tight * 4), pieces),
    )
    .map((join) => ({ point: join.point, angle: 180 - join.turn }));

  const points = edges.flatMap((edge) => sampleEdge(edge, step));
  const grid = pointGrid(points, step * 4);
  const samples: Thickness[] = [];
  for (const edge of edges) {
    const along = sampleEdge(edge, step);
    for (let index = 1; index < along.length - 1; index += 1) {
      const point = along[index]!;
      const before = along[index - 1]!;
      const after = along[index + 1]!;
      const tangent = unit(after.x - before.x, after.y - before.y);
      if (!tangent) continue;
      let normal = { x: -tangent.y, y: tangent.x };
      const probe = step / 2;
      const left = insideFill(add(point, normal, probe), pieces);
      const right = insideFill(add(point, normal, -probe), pieces);
      if (left === right) continue;
      if (right) normal = { x: -normal.x, y: -normal.y };
      const width = 2 * inscribed(point, normal, grid, step, frame.size / 2);
      // Near a corner the circle is pinched by the corner itself, not by the other side.
      if (corners.some((join) => distance(join.point, point) < width)) continue;
      samples.push({ point, width });
    }
  }
  const smooth = joins.filter((join) => join.pieces === 2 && join.turn <= smoothAngle);
  return {
    samples,
    tips,
    joins: {
      smooth: smooth.length,
      curvature: smooth.filter((join) => join.bends).length,
      corners: corners.length,
    },
  };
}

/**
 * Radius of the largest circle that touches the outline at `point` and lies inside the mark,
 * its centre along the inward `normal`. Points near `point` lie on the circle's edge, so they
 * count as outside only when clearly inside it. The radius grows by doubling, then narrows.
 */
function inscribed(
  point: Point,
  normal: Point,
  grid: PointGrid,
  step: number,
  limit: number,
): number {
  const fits = (radius: number) => !grid.within(add(point, normal, radius), radius - step / 32);
  let low = 0;
  let high = step;
  while (high < limit && fits(high)) {
    low = high;
    high *= 2;
  }
  high = Math.min(high, limit);
  while (high - low > step / 32) {
    const radius = (low + high) / 2;
    if (fits(radius)) low = radius;
    else high = radius;
  }
  // The true radius lies between the two bounds; either one alone is biased.
  return (low + high) / 2;
}

type PointGrid = { within: (point: Point, radius: number) => boolean };

/** Points bucketed by cell, to ask whether any lies within a distance of a point. */
function pointGrid(points: readonly Point[], cell: number): PointGrid {
  const cells = new Map<number, Map<number, Point[]>>();
  for (const point of points) {
    const i = Math.floor(point.x / cell);
    const j = Math.floor(point.y / cell);
    const column = cells.get(i) ?? new Map<number, Point[]>();
    cells.set(i, column);
    const bucket = column.get(j);
    if (bucket) bucket.push(point);
    else column.set(j, [point]);
  }
  return {
    within(point, radius) {
      if (radius <= 0) return false;
      const i0 = Math.floor((point.x - radius) / cell);
      const i1 = Math.floor((point.x + radius) / cell);
      const j0 = Math.floor((point.y - radius) / cell);
      const j1 = Math.floor((point.y + radius) / cell);
      for (let i = i0; i <= i1; i += 1) {
        const column = cells.get(i);
        if (!column) continue;
        for (let j = j0; j <= j1; j += 1)
          for (const other of column.get(j) ?? []) if (distance(point, other) < radius) return true;
      }
      return false;
    },
  };
}

function add(point: Point, direction: Point, length: number): Point {
  return { x: point.x + direction.x * length, y: point.y + direction.y * length };
}

function unit(x: number, y: number) {
  const length = Math.hypot(x, y);
  return length > 0 ? { x: x / length, y: y / length } : null;
}
