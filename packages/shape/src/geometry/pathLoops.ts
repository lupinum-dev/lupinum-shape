import { parseSupportedSvgPath, svgIdentityMatrix } from "../export/svgPathData";
import type { SketchPoint } from "../model/point";
import { pointOnPiece, signedBoundaryCrossings, type PieceGeometry } from "./arrangementGeometry";
import { computeEntityBounds, mergeBounds, type Bounds } from "./bounds";
import { distance } from "./vector";

export type PathLoop = {
  /** The segments as drawn; a closed loop also holds the line that Z adds. */
  readonly pieces: readonly PieceGeometry[];
  readonly closed: boolean;
};

const fullTurn = 2 * Math.PI;

/** The exact pieces of an exported path: what a viewer sees, corners rounded and holes cut. */
export function pathLoops(d: string): readonly PathLoop[] | null {
  const parsed = parseSupportedSvgPath(d, svgIdentityMatrix);
  if (!parsed.ok) return null;
  return parsed.subpaths.map((subpath) => {
    let start: SketchPoint = subpath.start;
    const pieces = subpath.segments.map((segment): PieceGeometry => {
      const from = start;
      start = segment.end;
      if (segment.kind !== "arc") return { ...segment, start: from };
      const { center } = segment;
      const startAngle = Math.atan2(from.y - center.y, from.x - center.x);
      const endAngle = Math.atan2(segment.end.y - center.y, segment.end.x - center.x);
      const sign = segment.sweepDirection === "positive" ? 1 : -1;
      const span = (((sign * (endAngle - startAngle)) % fullTurn) + fullTurn) % fullTurn;
      return {
        center,
        kind: "arc",
        radius: distance(from, center),
        startAngle,
        sweep: sign * (span || fullTurn),
      };
    });
    if (subpath.closed && distance(start, subpath.start) > 0)
      pieces.push({ end: subpath.start, kind: "line", start });
    return { closed: subpath.closed, pieces };
  });
}

export function piecesBounds(pieces: readonly PieceGeometry[]): Bounds | null {
  return pieces.reduce<Bounds | null>(
    (bounds, piece) =>
      mergeBounds(
        bounds,
        computeEntityBounds(
          piece.kind === "arc"
            ? {
                ...piece,
                endAngle: piece.startAngle + piece.sweep,
                sweepDirection: piece.sweep > 0 ? "positive" : "negative",
              }
            : piece,
        ),
      ),
    null,
  );
}

/** The box around a drawn path, bulging arcs and curves included. */
export function pathBounds(d: string): Bounds | null {
  return piecesBounds((pathLoops(d) ?? []).flatMap((loop) => loop.pieces));
}

/** Where a point lies in a filled path, by the same rule a browser fills it with. */
export function pointInLoops(
  loops: readonly (readonly PieceGeometry[])[],
  rule: "evenodd" | "nonzero",
  point: SketchPoint,
): "boundary" | "inside" | "outside" {
  const pieces = loops.flat();
  if (pieces.some((piece) => pointOnPiece(piece, point))) return "boundary";
  return fills(pieces, rule, point) ? "inside" : "outside";
}

/** The filling rule alone, for many quick questions about points off the outline. */
export function fills(
  pieces: readonly PieceGeometry[],
  rule: "evenodd" | "nonzero",
  point: SketchPoint,
): boolean {
  return crossingsFill(signedBoundaryCrossings(pieces, point.y), rule, point.x);
}

export function crossingsFill(
  crossings: readonly { readonly x: number; readonly direction: number }[],
  rule: "evenodd" | "nonzero",
  x: number,
): boolean {
  const passed = crossings.filter((crossing) => crossing.x > x);
  return rule === "nonzero"
    ? passed.reduce((sum, crossing) => sum + crossing.direction, 0) !== 0
    : passed.length % 2 === 1;
}
