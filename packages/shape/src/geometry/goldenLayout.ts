import type { SketchPoint } from "../model/point";
import { angleBetween } from "./transforms";

const phi = (1 + Math.sqrt(5)) / 2;

export type GoldenLayout = {
  /** The rectangle's sides and the cut that parts each square from the rest. */
  readonly lines: readonly (readonly [SketchPoint, SketchPoint])[];
  /** One quarter arc per square: together the golden spiral. */
  readonly arcs: readonly {
    readonly center: SketchPoint;
    readonly start: SketchPoint;
    readonly end: SketchPoint;
    readonly sweep: "positive" | "negative";
  }[];
};

/**
 * A golden rectangle `width` long and `width / phi` high from `corner`,
 * turned toward `toward`, cut into squares that spiral inward, with a
 * quarter arc in each square.
 */
export function goldenLayout(
  corner: SketchPoint,
  width: number,
  toward: { readonly x: 1 | -1; readonly y: 1 | -1 },
  levels = 8,
): GoldenLayout {
  // Built in a local frame (x right, y down from the corner), then flipped.
  const at = (x: number, y: number): SketchPoint => ({
    x: corner.x + toward.x * x,
    y: corner.y + toward.y * y,
  });
  const height = width / phi;
  const lines: [SketchPoint, SketchPoint][] = [
    [at(0, 0), at(width, 0)],
    [at(width, 0), at(width, height)],
    [at(width, height), at(0, height)],
    [at(0, height), at(0, 0)],
  ];
  const arcs: GoldenLayout["arcs"][number][] = [];
  let rest = { bottom: height, left: 0, right: width, top: 0 };
  // Each square comes off the next side in turn; its arc runs on from the last one.
  const sides = ["left", "top", "right", "bottom"] as const;
  for (let level = 0; level < levels; level += 1) {
    const side = sides[level % 4]!;
    const size = Math.min(rest.right - rest.left, rest.bottom - rest.top);
    const { bottom, left, right, top } = rest;
    let square: { start: SketchPoint; end: SketchPoint; center: SketchPoint };
    if (side === "left") {
      lines.push([at(left + size, top), at(left + size, bottom)]);
      square = {
        center: at(left + size, bottom),
        end: at(left + size, top),
        start: at(left, bottom),
      };
      rest = { ...rest, left: left + size };
    } else if (side === "top") {
      lines.push([at(left, top + size), at(right, top + size)]);
      square = { center: at(left, top + size), end: at(right, top + size), start: at(left, top) };
      rest = { ...rest, top: top + size };
    } else if (side === "right") {
      lines.push([at(right - size, top), at(right - size, bottom)]);
      square = {
        center: at(right - size, top),
        end: at(right - size, bottom),
        start: at(right, top),
      };
      rest = { ...rest, right: right - size };
    } else {
      lines.push([at(left, bottom - size), at(right, bottom - size)]);
      square = {
        center: at(right, bottom - size),
        end: at(left, bottom - size),
        start: at(right, bottom),
      };
      rest = { ...rest, bottom: bottom - size };
    }
    let turn = angleBetween(square.center, square.end) - angleBetween(square.center, square.start);
    turn = Math.atan2(Math.sin(turn), Math.cos(turn));
    arcs.push({ ...square, sweep: turn >= 0 ? "positive" : "negative" });
  }
  return { arcs, lines };
}
