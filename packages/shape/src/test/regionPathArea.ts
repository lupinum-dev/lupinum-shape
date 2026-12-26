import { parseSupportedSvgPath, svgIdentityMatrix } from "../export/svgPathData";

/** Exact area of line, circular-arc and cubic paths used by split region tests. */
export function regionPathArea(d: string): number {
  const parsed = parseSupportedSvgPath(d, svgIdentityMatrix);
  if (!parsed.ok) throw new Error(parsed.loss.detail);
  let area = 0;
  for (const path of parsed.subpaths) {
    let start = path.start;
    for (const segment of path.segments) {
      const end = segment.end;
      if (segment.kind === "line") area += (start.x * end.y - end.x * start.y) / 2;
      else if (segment.kind === "arc") {
        const center = segment.center;
        const radius = Math.hypot(start.x - center.x, start.y - center.y);
        const from = Math.atan2(start.y - center.y, start.x - center.x);
        const to = Math.atan2(end.y - center.y, end.x - center.x);
        let sweep = (to - from + 2 * Math.PI) % (2 * Math.PI);
        if (segment.sweepDirection === "negative") sweep -= 2 * Math.PI;
        area +=
          (radius * radius * sweep + center.x * (end.y - start.y) - center.y * (end.x - start.x)) /
          2;
      } else {
        // Three-point Gaussian quadrature exactly integrates x*y' - y*x'
        // for cubic curves (a polynomial of degree at most five).
        for (const { t, weight } of [
          { t: (1 - Math.sqrt(3 / 5)) / 2, weight: 5 / 18 },
          { t: 0.5, weight: 4 / 9 },
          { t: (1 + Math.sqrt(3 / 5)) / 2, weight: 5 / 18 },
        ]) {
          const u = 1 - t;
          const coordinate = (axis: "x" | "y") =>
            u ** 3 * start[axis] +
            3 * u ** 2 * t * segment.control1[axis] +
            3 * u * t ** 2 * segment.control2[axis] +
            t ** 3 * end[axis];
          const derivative = (axis: "x" | "y") =>
            3 * u ** 2 * (segment.control1[axis] - start[axis]) +
            6 * u * t * (segment.control2[axis] - segment.control1[axis]) +
            3 * t ** 2 * (end[axis] - segment.control2[axis]);
          area +=
            (weight * (coordinate("x") * derivative("y") - coordinate("y") * derivative("x"))) / 2;
        }
      }
      start = end;
    }
    area += (start.x * path.start.y - path.start.x * start.y) / 2;
  }
  return Math.abs(area);
}
