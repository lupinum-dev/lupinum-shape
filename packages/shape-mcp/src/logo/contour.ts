import { LogoError } from "./errors";
import {
  cross,
  crossings,
  distance,
  fixed,
  tangent,
  tau,
  type Loop,
  type Piece,
  type Point,
} from "./outline";

/** One stretch of a contour: a circle run through clockwise or back, or a straight line. */
export type Guide =
  | {
      readonly kind: "circle";
      readonly name: string;
      readonly c: Point;
      readonly r: number;
      readonly back: boolean;
    }
  | { readonly kind: "line"; readonly name: string; readonly p: Point; readonly direction: number };
export type Stop = { readonly guide: Guide; readonly hint?: Point };

const far = 1e5;
const asPiece = (guide: Guide): Exclude<Piece, { kind: "cubic" }> =>
  guide.kind === "circle"
    ? {
        kind: "arc",
        c: guide.c,
        r: guide.r,
        from: guide.back ? tau : 0,
        to: guide.back ? 0 : tau,
      }
    : {
        kind: "line",
        a: {
          x: guide.p.x - far * Math.cos(guide.direction),
          y: guide.p.y - far * Math.sin(guide.direction),
        },
        b: {
          x: guide.p.x + far * Math.cos(guide.direction),
          y: guide.p.y + far * Math.sin(guide.direction),
        },
      };

/**
 * An outline that runs from circle to circle and line to line. It changes over where two of them
 * touch; where they cross it takes the outer outline of both, or the crossing nearest a hint.
 * `hint` of a stop belongs to the change to the next one.
 */
export function followContour(stops: readonly Stop[], where: string): Loop {
  if (stops.length < 2) throw new LogoError(`${where}: an outline needs two or more parts`);
  const changes = stops.map(({ guide, hint }, i) =>
    changeOver(guide, stops[(i + 1) % stops.length]!.guide, hint, where),
  );
  const pieces = stops.flatMap(({ guide }, i): Piece[] => {
    const a = changes.at(i - 1)!;
    const b = changes[i]!;
    if (distance(a, b) < 1e-9) return [];
    if (guide.kind === "line") return [{ kind: "line", a, b }];
    const from = Math.atan2(a.y - guide.c.y, a.x - guide.c.x);
    let turn = Math.atan2(b.y - guide.c.y, b.x - guide.c.x) - from;
    if (guide.back) while (turn >= 0) turn -= tau;
    else while (turn <= 0) turn += tau;
    // More than most of a circle means the outline ran past the change: the order is wrong.
    if (Math.abs(turn) > tau * 0.97)
      throw new LogoError(
        `${where}: runs almost all the way round "${guide.name}"; check the order, or write "-${guide.name}" to run it the other way`,
      );
    return [{ kind: "arc", c: guide.c, r: guide.r, from, to: from + turn }];
  });
  return { kind: "pieces", pieces };
}

function changeOver(a: Guide, b: Guide, hint: Point | undefined, where: string): Point {
  const names = `"${a.name}" and "${b.name}"`;
  const touch = touchPoint(a, b);
  if (touch) return touch;
  const found = crossings(asPiece(a), asPiece(b));
  if (!found.length) {
    const gap =
      a.kind === "circle" && b.kind === "circle"
        ? `; ${fixed(gapBetween(a, b))} apart. Move them, or join them with a "tangent" circle`
        : "";
    throw new LogoError(`${where}: ${names} do not meet${gap}`);
  }
  if (hint) return [...found].sort((p, q) => distance(p, hint) - distance(q, hint))[0]!;
  if (found.length === 1) return found[0]!;
  if (a.kind === "circle" && b.kind === "circle") {
    // Leaving `a` to its outer side: turn left at the crossing when running clockwise.
    const outer = found.find((p) => {
      const heading = (guide: typeof a) => {
        const angle = Math.atan2(p.y - guide.c.y, p.x - guide.c.x);
        return tangent(
          { kind: "arc", c: guide.c, r: guide.r, from: angle, to: angle + (guide.back ? -1 : 1) },
          0,
        );
      };
      return cross(heading(a), heading(b)) < 0;
    });
    if (outer && !a.back && !b.back) return outer;
  }
  throw new LogoError(
    `${where}: ${names} cross at ${found.map((p) => `[${fixed(p.x)}, ${fixed(p.y)}]`).join(" and ")}; put the one you want between them in the list`,
  );
}

const gapBetween = (a: { c: Point; r: number }, b: { c: Point; r: number }) => {
  const d = distance(a.c, b.c);
  return d > a.r + b.r ? d - a.r - b.r : Math.abs(a.r - b.r) - d;
};

function touchPoint(a: Guide, b: Guide): Point | null {
  const close = 1e-6;
  if (a.kind === "circle" && b.kind === "circle") {
    const d = distance(a.c, b.c);
    const size = Math.max(a.r, b.r);
    const outside = Math.abs(d - a.r - b.r) < close * size;
    if (!outside && (Math.abs(d - Math.abs(a.r - b.r)) > close * size || d < close * size))
      return null;
    const sign = outside || a.r > b.r ? 1 : -1;
    return {
      x: a.c.x + ((b.c.x - a.c.x) / d) * a.r * sign,
      y: a.c.y + ((b.c.y - a.c.y) / d) * a.r * sign,
    };
  }
  if (a.kind === "line" && b.kind === "line") return null;
  const [circle, line] = a.kind === "circle" ? [a, b] : [b, a];
  if (circle.kind !== "circle" || line.kind !== "line") return null;
  const u = { x: Math.cos(line.direction), y: Math.sin(line.direction) };
  const along = (circle.c.x - line.p.x) * u.x + (circle.c.y - line.p.y) * u.y;
  const foot = { x: line.p.x + u.x * along, y: line.p.y + u.y * along };
  return Math.abs(distance(foot, circle.c) - circle.r) < close * circle.r ? foot : null;
}
