import { modelPointsCoincide } from "../geometry/numericPolicy";
import type { SvgPathSubpath } from "./svgPathData";

/** Cut a repeated SVG vertex into independent loops without welding their engine point IDs. */
export function splitSvgPinches(subpath: SvgPathSubpath): SvgPathSubpath[] {
  const vertices = [subpath.start, ...subpath.segments.map((segment) => segment.end)];
  for (let end = 1; end < vertices.length; end++) {
    for (let start = 0; start < end; start++) {
      if (start === 0 && end === vertices.length - 1) continue;
      if (!modelPointsCoincide(vertices[start]!, vertices[end]!)) continue;
      const loop: SvgPathSubpath = {
        start: vertices[start]!,
        segments: subpath.segments.slice(start, end),
        closed: true,
      };
      const rest: SvgPathSubpath = {
        ...subpath,
        segments: [...subpath.segments.slice(0, start), ...subpath.segments.slice(end)],
      };
      return [...splitSvgPinches(loop), ...(rest.segments.length ? splitSvgPinches(rest) : [])];
    }
  }
  return [subpath];
}
