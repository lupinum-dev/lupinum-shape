import { modelPointsCoincide } from "../geometry/numericPolicy";
import type { SupportedSvgNotice } from "./svgImportTypes";
import type { SvgPathPoint, SvgPathSegment, SvgPathSubpath } from "./svgPathData";
import { distance } from "../geometry/vector";

/** Import-only tolerance in world coordinates; engine topology tolerances stay unchanged. */
export function repairSvgPath(
  subpaths: readonly SvgPathSubpath[],
  tolerance: number,
  pathName: string,
  notices: SupportedSvgNotice[],
): readonly SvgPathSubpath[] {
  if (!(tolerance > 0)) return subpaths;
  const repairs: string[] = [];
  const location = (p: SvgPathPoint) =>
    `(${Number(p.x.toPrecision(9))}, ${Number(p.y.toPrecision(9))})`;
  // Complete-link clusters prevent a chain of nearby vertices joining points farther than r.
  const clusters: SvgPathPoint[][] = [];
  for (const subpath of subpaths) {
    for (const vertex of [subpath.start, ...subpath.segments.map((s) => s.end)]) {
      const cluster = clusters.find((group) => group.every((p) => distance(p, vertex) < tolerance));
      if (cluster) cluster.push(vertex);
      else clusters.push([vertex]);
    }
  }
  const replacements = new Map<SvgPathPoint, SvgPathPoint>();
  for (const cluster of clusters) {
    if (cluster.every((p) => modelPointsCoincide(p, cluster[0]!))) continue;
    const mean = {
      x: cluster.reduce((sum, p) => sum + p.x, 0) / cluster.length,
      y: cluster.reduce((sum, p) => sum + p.y, 0) / cluster.length,
    };
    const diameter = cluster.reduce(
      (max, a) => cluster.reduce((max, b) => Math.max(max, distance(a, b)), max),
      0,
    );
    for (const p of cluster) replacements.set(p, mean);
    repairs.push(
      `Joined ${cluster.length} points ${Number(diameter.toPrecision(6))} apart at ${location(mean)}`,
    );
  }
  const result = subpaths.map((subpath, subpathIndex) => {
    const start = replacements.get(subpath.start) ?? subpath.start;
    const segments: SvgPathSegment[] = [];
    let current = start;
    for (const [index, original] of subpath.segments.entries()) {
      let segment: SvgPathSegment = {
        ...original,
        end: replacements.get(original.end) ?? original.end,
      };
      // An arc whose end moved keeps its ends one radius from its centre: the centre moves onto
      // the line of points equally far from both ends, as little as it can.
      if (segment.kind === "arc")
        segment = { ...segment, center: recentre(segment.center, current, segment.end) };
      const where = `subpath ${subpathIndex + 1}, segment ${index + 1} at ${location(current)}`;
      if (segment.kind === "bezier" && smallCubicRetrace(current, segment, tolerance)) {
        segment = { kind: "line", end: segment.end };
        repairs.push(`Removed collinear cubic retrace in ${where}`);
      }
      const zero =
        distance(current, segment.end) === 0 &&
        (segment.kind === "line" ||
          (segment.kind === "bezier" &&
            distance(current, segment.control1) === 0 &&
            distance(current, segment.control2) === 0));
      if (zero) {
        repairs.push(`Removed zero-length segment in ${where}`);
        continue;
      }
      const previous = segments.at(-1);
      const before = segments.length > 1 ? segments[segments.length - 2]!.end : start;
      if (
        previous?.kind === "line" &&
        segment.kind === "line" &&
        smallLineRetrace(before, current, segment.end, tolerance)
      ) {
        segments.pop();
        if (distance(before, segment.end) !== 0) segments.push({ kind: "line", end: segment.end });
        repairs.push(`Removed line spike in ${where}`);
      } else segments.push(segment);
      current = segment.end;
    }
    return { ...subpath, start, segments };
  });
  if (repairs.length)
    notices.push({
      code: "geometry-repaired",
      count: repairs.length,
      detail: `${pathName}: ${repairs.length} repairs. ${repairs.join("; ")}`,
    });
  return repairs.length ? result : subpaths;
}

function recentre(center: SvgPathPoint, a: SvgPathPoint, b: SvgPathPoint): SvgPathPoint {
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return center;
  const ux = -dy / length;
  const uy = dx / length;
  const along = (center.x - mid.x) * ux + (center.y - mid.y) * uy;
  return { x: mid.x + along * ux, y: mid.y + along * uy };
}

function smallLineRetrace(a: SvgPathPoint, b: SvgPathPoint, c: SvgPathPoint, r: number) {
  const length = distance(a, b);
  if (!length) return false;
  const x = (b.x - a.x) / length,
    y = (b.y - a.y) / length;
  const back = (b.x - c.x) * x + (b.y - c.y) * y;
  return back > 0 && Math.min(length, back) < r && Math.abs((c.x - a.x) * y - (c.y - a.y) * x) < r;
}

/** Check actual cubic extrema, not control-hull length: a long control can make a tiny spike. */
function smallCubicRetrace(
  start: SvgPathPoint,
  curve: Extract<SvgPathSegment, { kind: "bezier" }>,
  r: number,
) {
  const length = distance(start, curve.end);
  const direction = length
    ? curve.end
    : distance(start, curve.control1) > distance(start, curve.control2)
      ? curve.control1
      : curve.control2;
  const axisLength = distance(start, direction);
  if (!axisLength) return false;
  const x = (direction.x - start.x) / axisLength,
    y = (direction.y - start.y) / axisLength;
  const project = (p: SvgPathPoint) => (p.x - start.x) * x + (p.y - start.y) * y;
  if (
    [curve.control1, curve.control2].some(
      (p) =>
        !modelPointsCoincide(p, {
          x: start.x + project(p) * x,
          y: start.y + project(p) * y,
        }),
    )
  )
    return false;
  // A slightly curved main outline is not a collinear spike. Retain its curve.
  const p = project(curve.control1),
    q = project(curve.control2);
  const a = 3 * p - 3 * q + length,
    b = 2 * (q - 2 * p),
    c = p;
  const discriminant = b * b - 4 * a * c;
  const roots =
    a === 0
      ? b === 0
        ? []
        : [-c / b]
      : discriminant < 0
        ? []
        : [(-b - Math.sqrt(discriminant)) / (2 * a), (-b + Math.sqrt(discriminant)) / (2 * a)];
  const parameters = [0, ...roots.filter((t) => t > 0 && t < 1).sort((a, b) => a - b), 1];
  const values = parameters.map(
    (t) => 3 * (1 - t) ** 2 * t * p + 3 * (1 - t) * t * t * q + t ** 3 * length,
  );
  const retrace = values
    .slice(1)
    .reduce((sum, value, i) => sum + Math.max(0, values[i]! - value), 0);
  return retrace > 0 && retrace < r;
}
