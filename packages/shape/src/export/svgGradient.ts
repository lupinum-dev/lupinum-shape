import type { Bounds } from "../geometry/bounds";
import type { SketchRegion } from "../model/region";
import { attributes, scanMarkupTags, type SvgPathInput } from "./svgElementTree";
import { multiplySvgMatrices, parseSvgTransform, transformSvgPoint } from "./svgPathData";
import { svgSolidColour } from "./svgPaint";
import type { SupportedSvgLoss, SupportedSvgNotice } from "./svgImportTypes";

type Gradient = { values: Record<string, string>; stops: { offset: number; color: string }[] };
export function scanSvgGradients(svg: string, losses: SupportedSvgLoss[]) {
  const gradients = new Map<string, Gradient>();
  let current: Gradient | null = null;
  for (const tag of scanMarkupTags(svg) ?? []) {
    if (/^<\/linearGradient\s*>$/i.test(tag)) {
      current = null;
      continue;
    }
    const match = /^<\s*(linearGradient|stop)\b([^]*?)\/?\s*>$/i.exec(tag);
    if (!match) continue;
    const values = attributes(match[2] ?? "", losses, match[1] ?? "Gradient");
    if (match[1]?.toLowerCase() === "lineargradient") {
      current = { values, stops: [] };
      if (values.id) gradients.set(values.id, current);
      if (/\/\s*>$/.test(tag)) current = null;
    } else if (current) {
      for (const declaration of (values.style ?? "").split(";")) {
        const [key, value] = declaration.split(":");
        if (key?.trim() && value?.trim()) values[key.trim()] = value.trim();
      }
      const opacity = values["stop-opacity"] ?? "1";
      const color = svgSolidColour(values["stop-color"] ?? "black");
      const offset = gradientNumber(values.offset ?? "0");
      if (!color || !Number.isFinite(offset) || gradientNumber(opacity) !== 1) {
        losses.push({
          code: "unsupported-fill",
          detail: "linearGradient stop requires an opaque solid colour and a finite offset",
        });
        continue;
      }
      current.stops.push({
        color,
        offset: Math.max(current.stops.at(-1)?.offset ?? 0, Math.min(1, Math.max(0, offset))),
      });
    }
  }
  return gradients;
}

export function importSvgGradient(
  id: string,
  gradients: ReadonlyMap<string, Gradient>,
  input: SvgPathInput,
  localBounds: Bounds,
  worldBounds: Bounds,
  notices: SupportedSvgNotice[],
  losses: SupportedSvgLoss[],
): SketchRegion["fill"] | null {
  const resolved = resolveGradient(id, gradients, new Set());
  const fail = (detail: string) => {
    losses.push({ code: "unsupported-fill", detail: `linearGradient ${id} ${detail}` });
    return null;
  };
  if (!resolved || resolved.stops.length === 0) return fail("is missing, cyclic, or has no stops");
  const v = resolved.values;
  if (v.spreadMethod && v.spreadMethod !== "pad")
    return fail("spreadMethod must be pad; convert to outlines or a flat colour first");
  if (v.gradientUnits && !["objectBoundingBox", "userSpaceOnUse"].includes(v.gradientUnits))
    return fail("has unsupported gradientUnits");
  if (/skew|matrix/i.test(v.gradientTransform ?? ""))
    return fail("gradientTransform supports rotation, scale and translate only");
  const parsed = parseSvgTransform(v.gradientTransform);
  if (!parsed.ok) return fail("has a malformed gradientTransform");
  const width = localBounds.maxX - localBounds.minX,
    height = localBounds.maxY - localBounds.minY;
  const units = v.gradientUnits === "userSpaceOnUse";
  const coordinate = (value: string, axis: "x" | "y") => {
    if (!units || !value.endsWith("%")) return gradientNumber(value);
    return input.viewport
      ? gradientNumber(value) * (axis === "x" ? input.viewport.width : input.viewport.height)
      : NaN;
  };
  const x1 = coordinate(v.x1 ?? "0%", "x"),
    y1 = coordinate(v.y1 ?? "0%", "y");
  const x2 = coordinate(v.x2 ?? "100%", "x"),
    y2 = coordinate(v.y2 ?? "0%", "y");
  const box = units
    ? { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }
    : { a: width, b: 0, c: 0, d: height, e: localBounds.minX, f: localBounds.minY };
  const matrix = multiplySvgMatrices(input.transform, multiplySvgMatrices(box, parsed.matrix));
  const start = transformSvgPoint(matrix, x1, y1);
  const end = transformSvgPoint(matrix, x2, y2);
  // Transform the gradient's covector (inverse transpose), preserving colour bands under non-uniform scales.
  const determinant = matrix.a * matrix.d - matrix.b * matrix.c;
  const gx = x2 - x1;
  const gy = y2 - y1;
  const norm = gx * gx + gy * gy;
  if (
    ![start.x, start.y, end.x, end.y, determinant, norm].every(Number.isFinite) ||
    determinant === 0 ||
    norm === 0
  )
    return fail("requires a finite nonzero vector and invertible transform");
  const nx = (matrix.d * gx - matrix.b * gy) / determinant / norm;
  const ny = (-matrix.c * gx + matrix.a * gy) / determinant / norm;
  const w = worldBounds.maxX - worldBounds.minX,
    h = worldBounds.maxY - worldBounds.minY;
  // Export uses a unit direction in box coordinates, then expands it into world coordinates.
  const angle = ((Math.atan2(nx / w, -ny / h) * 180) / Math.PI + 360) % 360;
  const radians = (angle * Math.PI) / 180;
  const dx = Math.sin(radians) * w,
    dy = -Math.cos(radians) * h;
  // On non-square boxes, the model vector's normal must match the SVG colour-band normal.
  if (Math.abs(nx * dy - ny * dx) > 1e-8 * Math.max(1, Math.hypot(nx, ny) * Math.hypot(dx, dy)))
    return fail(
      "direction cannot be represented exactly across this shape's box; convert to outlines or a flat colour first",
    );
  const modelStart = {
    x: (worldBounds.minX + worldBounds.maxX - dx) / 2,
    y: (worldBounds.minY + worldBounds.maxY - dy) / 2,
  };
  const t0 = nx * (modelStart.x - start.x) + ny * (modelStart.y - start.y);
  const span = nx * dx + ny * dy;
  if (span <= 0) return fail("requires a nonzero model gradient span");
  const stops = resolved.stops.map((stop) => ({
    color: stop.color,
    offset: (stop.offset - t0) / span,
  }));
  if (stops.some((stop) => stop.offset < 0 || stop.offset > 1))
    notices.push({
      code: "paint-normalized",
      detail: `linearGradient ${id} stop offsets outside the model's 0..1 span were clamped`,
    });
  const clamped = stops.map((stop) => ({ ...stop, offset: Math.max(0, Math.min(1, stop.offset)) }));
  if (clamped.length === 1 && clamped[0]) clamped.push({ ...clamped[0], offset: 1 });
  return { type: "linear", angle, stops: clamped };
}

function gradientNumber(value: string) {
  return Number(value.endsWith("%") ? value.slice(0, -1) : value) / (value.endsWith("%") ? 100 : 1);
}
function resolveGradient(
  id: string,
  gradients: ReadonlyMap<string, Gradient>,
  visited: Set<string>,
): Gradient | null {
  if (visited.has(id)) return null;
  visited.add(id);
  const gradient = gradients.get(id);
  if (!gradient) return null;
  const href = gradient.values.href ?? gradient.values["xlink:href"];
  if (!href) return gradient;
  if (!href.startsWith("#")) return null;
  const parent = resolveGradient(href.slice(1), gradients, visited);
  return parent
    ? {
        values: { ...parent.values, ...gradient.values },
        stops: gradient.stops.length ? gradient.stops : parent.stops,
      }
    : null;
}
