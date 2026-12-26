import type { ShapeDocument } from "../model/shapeDocument";
import { resolveEntities } from "../model/resolveEntity";
import type { Point } from "./outline";
import { distance } from "../geometry/vector";

/**
 * Every point where the drawn pieces of a mark meet or end, read from the model's exact
 * directions (handles, arc tangents), not from a drawn approximation: a hairpin turn right
 * after a smooth join is still a smooth join.
 */
export type Join = {
  readonly id: string;
  readonly point: Point;
  /** How many pieces end here: 2 for a join; 1 for an open end; more for a crossing. */
  readonly pieces: number;
  /** Change of direction across the join, in degrees: 0 runs straight on, 180 turns back. */
  readonly turn: number;
  /** Both pieces bend the same amount here, within `curvatureShare`. */
  readonly bends: boolean;
  /** Halfway between the two pieces' directions, away from the join: inside the angle. */
  readonly wedge: Point | null;
};

/** Curvatures within this share of each other meet without a visible change of bend. */
const curvatureShare = 0.15;

type End = {
  readonly id: string;
  readonly point: Point;
  /** Direction away from the point along the piece. */
  readonly leaving: Point;
  /** Signed curvature for travel away from the point along the piece. */
  readonly curvature: number;
};

export function modelJoins(document: ShapeDocument): Join[] {
  const ends: End[] = [];
  for (const entity of resolveEntities(document.sketch)) {
    if (entity.construction) continue;
    if (entity.kind === "line") {
      const along = unit(entity.end.x - entity.start.x, entity.end.y - entity.start.y);
      ends.push(
        { id: entity.startPointId, point: entity.start, leaving: along, curvature: 0 },
        { id: entity.endPointId, point: entity.end, leaving: back(along), curvature: 0 },
      );
    } else if (entity.kind === "arc") {
      // A positive sweep turns the tangent the way the angle grows: curvature +1/r.
      const turn = entity.sweepDirection === "positive" ? 1 : -1;
      const tangent = (point: Point) =>
        unit(-(point.y - entity.center.y) * turn, (point.x - entity.center.x) * turn);
      const curvature = turn / entity.radius;
      ends.push(
        { id: entity.startPointId, point: entity.start, leaving: tangent(entity.start), curvature },
        {
          id: entity.endPointId,
          point: entity.end,
          leaving: back(tangent(entity.end)),
          curvature: -curvature,
        },
      );
    } else if (entity.kind === "bezier") {
      const { start, control1, control2, end } = entity;
      // A handle shorter than 1 % of the curve is rounding left in the source file: its
      // direction is noise, and the eye follows the next control point instead.
      const short = distance(start, end) * 0.01;
      const away = (from: Point, ...towards: Point[]) => {
        const target = towards.find((point) => distance(point, from) > short) ?? towards.at(-1)!;
        return unit(target.x - from.x, target.y - from.y);
      };
      ends.push(
        {
          id: entity.startPointId,
          point: start,
          leaving: away(start, control1, control2, end),
          curvature: bezierCurvature(start, control1, control2),
        },
        {
          id: entity.endPointId,
          point: end,
          leaving: away(end, control2, control1, start),
          curvature: bezierCurvature(end, control2, control1),
        },
      );
    }
  }
  const byPoint = new Map<string, End[]>();
  for (const end of ends) byPoint.set(end.id, [...(byPoint.get(end.id) ?? []), end]);
  return [...byPoint.values()].map((meeting): Join => {
    const [a, b] = meeting;
    if (meeting.length !== 2 || !a || !b)
      return {
        id: meeting[0]!.id,
        point: meeting[0]!.point,
        pieces: meeting.length,
        turn: 180,
        bends: false,
        wedge: null,
      };
    const cosine = a.leaving.x * b.leaving.x + a.leaving.y * b.leaving.y;
    const turn = 180 - (Math.acos(Math.max(-1, Math.min(1, cosine))) * 180) / Math.PI;
    // Travelling in along a and out along b, a's curvature changes sign; b's does not.
    const before = -a.curvature;
    const after = b.curvature;
    const larger = Math.max(Math.abs(before), Math.abs(after));
    const middle = { x: a.leaving.x + b.leaving.x, y: a.leaving.y + b.leaving.y };
    const length = Math.hypot(middle.x, middle.y);
    return {
      id: a.id,
      point: a.point,
      pieces: 2,
      turn,
      bends: larger === 0 || Math.abs(before - after) <= curvatureShare * larger,
      wedge: length > 1e-9 ? { x: middle.x / length, y: middle.y / length } : null,
    };
  });
}

/**
 * Signed curvature of a cubic at its end `p0`, for travel away from it towards `p1`, `p2`:
 * k = 2/3 · (p1 − p0) × (p2 − p1) / |p1 − p0|³.
 */
function bezierCurvature(p0: Point, p1: Point, p2: Point) {
  const ax = p1.x - p0.x;
  const ay = p1.y - p0.y;
  const length = Math.hypot(ax, ay);
  if (length < 1e-9) return 0;
  const cross = ax * (p2.y - p1.y) - ay * (p2.x - p1.x);
  return ((2 / 3) * cross) / length ** 3;
}

function unit(x: number, y: number): Point {
  const length = Math.hypot(x, y);
  return length > 0 ? { x: x / length, y: y / length } : { x: 1, y: 0 };
}

function back(direction: Point): Point {
  return { x: -direction.x, y: -direction.y };
}
