import { computeEntityBounds, mergeBounds, type Bounds } from "../geometry/bounds";
import type { SvgPathSubpath } from "./svgPathData";
import type { SvgPathInput } from "./svgElementTree";
import { transformSvgPoint, svgSimilarityScale } from "./svgPathData";

/** Basic shapes become path data; similarity-transformed circles retain their native entity. */
export function svgBasicGeometry(input: SvgPathInput) {
  const a = input.attributes;
  const n = (key: string, fallback = 0) => (a[key] === undefined ? fallback : Number(a[key]));
  const x = n("x"),
    y = n("y");
  if (input.name === "path") return { d: a.d ?? "" };
  if (input.name === "line") return { d: `M${n("x1")} ${n("y1")}L${n("x2")} ${n("y2")}` };
  if (input.name === "polygon" || input.name === "polyline") {
    const values = (a.points ?? "")
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (values.length < 4 || values.length % 2 || !values.every(Number.isFinite)) return null;
    return {
      d: `M${values.slice(0, 2).join(" ")}L${values.slice(2).join(" ")}${input.name === "polygon" ? "Z" : ""}`,
    };
  }
  if (input.name === "circle" || input.name === "ellipse") {
    const cx = n("cx"),
      cy = n("cy"),
      rx = n(input.name === "circle" ? "r" : "rx"),
      ry = input.name === "circle" ? rx : n("ry");
    if (![cx, cy, rx, ry].every(Number.isFinite) || rx <= 0 || ry <= 0) return null;
    const t = input.transform;
    const center = transformSvgPoint(t, cx, cy);
    const similarity = svgSimilarityScale(t);
    if (input.name === "circle" && similarity)
      return { circle: { center, radius: rx * similarity } };
    const k = 0.5522847498;
    return {
      d: `M${cx + rx} ${cy}C${cx + rx} ${cy + k * ry} ${cx + k * rx} ${cy + ry} ${cx} ${cy + ry}C${cx - k * rx} ${cy + ry} ${cx - rx} ${cy + k * ry} ${cx - rx} ${cy}C${cx - rx} ${cy - k * ry} ${cx - k * rx} ${cy - ry} ${cx} ${cy - ry}C${cx + k * rx} ${cy - ry} ${cx + rx} ${cy - k * ry} ${cx + rx} ${cy}Z`,
    };
  }
  const w = n("width"),
    h = n("height");
  let rx = n("rx", n("ry")),
    ry = n("ry", n("rx"));
  if (![x, y, w, h, rx, ry].every(Number.isFinite) || w <= 0 || h <= 0 || rx < 0 || ry < 0)
    return null;
  rx = Math.min(rx, w / 2);
  ry = Math.min(ry, h / 2);
  if (!rx || !ry) return { d: `M${x} ${y}H${x + w}V${y + h}H${x}Z` };
  // Equal-radius corners stay circular arcs; unequal corners use the path arc conversion.
  return {
    d: `M${x + rx} ${y}H${x + w - rx}A${rx} ${ry} 0 0 1 ${x + w} ${y + ry}V${y + h - ry}A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + h - ry}V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z`,
  };
}

export function svgSubpathBounds(subpaths: readonly SvgPathSubpath[]): Bounds | null {
  let bounds: Bounds | null = null;
  for (const subpath of subpaths) {
    let start = subpath.start;
    for (const segment of subpath.segments) {
      let next: Bounds;
      if (segment.kind === "line")
        next = computeEntityBounds({ kind: "line", start, end: segment.end });
      else if (segment.kind === "bezier") next = computeEntityBounds({ start, ...segment });
      else
        next = computeEntityBounds({
          kind: "arc",
          center: segment.center,
          radius: Math.hypot(start.x - segment.center.x, start.y - segment.center.y),
          startAngle: Math.atan2(start.y - segment.center.y, start.x - segment.center.x),
          endAngle: Math.atan2(segment.end.y - segment.center.y, segment.end.x - segment.center.x),
          sweepDirection: segment.sweepDirection,
        });
      bounds = mergeBounds(bounds, next);
      start = segment.end;
    }
  }
  return bounds;
}
