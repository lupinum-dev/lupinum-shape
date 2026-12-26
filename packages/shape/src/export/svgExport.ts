import {
  entityAppearance,
  type EntityAppearance,
  type ResolvedSketchEntity,
} from "../model/entity";
import type { SketchRegion } from "../model/region";
import type { SketchState } from "../model/sketch";
import type { Bounds } from "../geometry/bounds";
import { resolvedArcSpan } from "../geometry/arcSweep";
import {
  buildExportScene,
  type ExportScene,
  type ExportRoleCounts,
  type ExportSceneObject,
  type ExportSceneOptions,
} from "./exportScene";

export type { Bounds } from "../geometry/bounds";

export type SvgExportOptions = ExportSceneOptions & {
  title?: string;
  width?: number;
  height?: number;
  /** Retain labels and verbose path formatting for existing inspection callers. */
  clean?: boolean;
};

export type SvgExportResult = {
  bounds: Bounds;
  entityCount: number;
  pathCount: number;
  roleCounts: ExportRoleCounts;
  svg: string;
  svgObjectCount: number;
  viewBox: string;
  warnings: string[];
};

export type SvgExportSummary = Omit<SvgExportResult, "svg">;

export function exportOutputLabel(summary: { pathCount: number; svgObjectCount: number }) {
  if (summary.svgObjectCount === 0) {
    return "0 final";
  }

  if (summary.pathCount === summary.svgObjectCount) {
    return `${summary.pathCount} ${summary.pathCount === 1 ? "path" : "paths"}`;
  }

  return `${summary.svgObjectCount} ${summary.svgObjectCount === 1 ? "SVG object" : "SVG objects"}`;
}

export function exportSketchSvg(
  state: SketchState,
  options: SvgExportOptions = {},
): SvgExportResult {
  const scene = svgScene(state, options);
  const svg = renderSvg(scene, options.title, options);
  const svgObjectCount = (svg.match(/<(?:path|circle|ellipse|line)\b/g) ?? []).length;
  const pathCount = (svg.match(/<path\b/g) ?? []).length;
  return { ...scene.summary, svgObjectCount, pathCount, svg };
}

function svgScene(state: SketchState, options: SvgExportOptions) {
  if (options.clean === false) return buildExportScene(state, options);
  const scene = buildExportScene(state, { ...options, precision: 6 });
  const { bounds } = scene.summary;
  const side = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY, 1e-12);
  const precision = Math.max(0, Math.min(6, Math.ceil(-Math.log10(side * 1e-5))));
  return buildExportScene(state, { ...options, precision });
}

export function exportSketchPathData(state: SketchState, options: SvgExportOptions = {}) {
  return renderPathData(buildExportScene(state, options));
}

export function renderSvg(scene: ExportScene, titleInput?: string, options: SvgExportOptions = {}) {
  const format = (value: number) => scene.format(value);
  const title = titleInput?.trim();
  const labelAttrs =
    options.clean === false
      ? title
        ? ` role="img" aria-label="${escapeXml(title)}"`
        : ` aria-hidden="true"`
      : title
        ? ` role="img"`
        : "";
  const dimensions = ["width", "height"]
    .flatMap((key) => {
      const value = key === "width" ? options.width : options.height;
      return value === undefined ? [] : [` ${key}="${escapeXml(String(value))}"`];
    })
    .join("");
  const body = [
    title ? `  <title>${escapeXml(title)}</title>` : "",
    ...(options.clean === false
      ? renderSvgObjects(scene.objects, format)
      : renderCleanSvgObjects(scene.objects, format)),
  ].filter(Boolean);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${scene.summary.viewBox}"${dimensions}${labelAttrs}>`,
    ...body,
    "</svg>",
  ].join("\n");
}

function compactPath(d: string, format: (value: number) => string) {
  return d
    .replace(/-?(?:\d*\.)?\d+(?:e[+-]?\d+)?/gi, (number) => format(Number(number)))
    .replace(/([A-Z])\s+/g, "$1")
    .replace(/\s+([A-Z])/g, "$1")
    .trim();
}

function renderCleanSvgObjects(
  objects: readonly ExportSceneObject[],
  format: (value: number) => string,
) {
  const cleaned: ExportSceneObject[] = [];
  for (const object of objects) {
    if (object.kind === "entity") {
      const appearance = entityAppearance(object.entity);
      if (appearance.stroke === "none" || appearance.strokeWidth <= 0) continue;
      cleaned.push({
        ...object,
        exportId: undefined,
        d: object.d === undefined ? undefined : compactPath(object.d, format),
      });
      continue;
    }
    const hasStroke = object.appearance.stroke !== "none" && object.appearance.strokeWidth > 0;
    if (object.appearance.fill === "none" && !hasStroke) continue;
    const next: Extract<ExportSceneObject, { kind: "path" }> = {
      ...object,
      exportId: undefined,
      d: compactPath(object.d, format),
      fillRule:
        object.fillRule === "evenodd" && (object.d.match(/M/g) ?? []).length > 1
          ? "evenodd"
          : undefined,
    };
    const previous = cleaned.at(-1);
    // Rebuilt region data guarantees disjoint interiors; arbitrary paths and
    // gradients (whose coordinate boxes differ) cannot use this shortcut.
    if (
      previous?.kind === "path" &&
      previous.validatedRegion &&
      next.validatedRegion &&
      !previous.circle &&
      !next.circle &&
      typeof next.appearance.fill === "string" &&
      previous.appearance.fill === next.appearance.fill &&
      previous.fillRule === next.fillRule &&
      previous.appearance.stroke === "none" &&
      next.appearance.stroke === "none"
    ) {
      previous.d += next.d;
    } else cleaned.push(next);
  }
  const gradients: string[] = [];
  const body = cleaned.map((object) => {
    if (object.kind === "entity") {
      const appearance = entityAppearance(object.entity);
      const svg = entityToSvg(
        object.entity,
        format,
        undefined,
        object.d ??
          (object.entity.kind === "arc" || object.entity.kind === "bezier"
            ? compactPath(entityToPathData(object.entity, format), format)
            : undefined),
      );
      return svg.replace(
        entityAppearanceAttrs(appearance, format),
        cleanPaintAttrs({ ...appearance, fill: "none", cap: "round", join: "round" }, format),
      );
    }
    const paint = object.strokeId ? object.appearance.stroke : object.appearance.fill;
    let gradientId: string | undefined;
    if (typeof paint !== "string") {
      gradientId = `fill-${gradients.length + 1}`;
      // Gradient offsets are dimensionless, independent of the viewBox precision.
      gradients.push(
        linearGradientSvg(
          gradientId,
          paint,
          (value) => String(Number(value.toFixed(6))),
          object.paintBounds,
        ),
      );
    }
    const attrs = cleanPaintAttrs(
      object.appearance,
      format,
      gradientId,
      object.strokeId !== undefined,
    );
    if (object.circle) {
      const { cx, cy, r } = object.circle;
      return `<circle cx="${format(cx)}" cy="${format(cy)}" r="${format(r)}" ${attrs} />`;
    }
    return `<path d="${object.d}"${object.fillRule ? ' fill-rule="evenodd"' : ""} ${attrs} />`;
  });
  return [
    gradients.length ? `  <defs>\n${gradients.map((g) => `    ${g}`).join("\n")}\n  </defs>` : "",
    ...body.map((svg) => `  ${svg}`),
  ].filter(Boolean);
}

function cleanPaintAttrs(
  appearance: Extract<ExportSceneObject, { kind: "path" }>["appearance"],
  format: (value: number) => string,
  gradientId?: string,
  stroked = false,
) {
  const fill = gradientId && !stroked ? `url(#${gradientId})` : solidPaint(appearance.fill);
  const attrs = [`fill="${fill}"`];
  if (appearance.stroke !== "none" && appearance.strokeWidth > 0) {
    attrs.push(
      `stroke="${gradientId && stroked ? `url(#${gradientId})` : solidPaint(appearance.stroke)}"`,
    );
    if (appearance.strokeWidth !== 1)
      attrs.push(`stroke-width="${format(appearance.strokeWidth)}"`);
    if ((appearance.cap ?? "round") !== "butt")
      attrs.push(`stroke-linecap="${appearance.cap ?? "round"}"`);
    if ((appearance.join ?? "round") !== "miter")
      attrs.push(`stroke-linejoin="${appearance.join ?? "round"}"`);
  }
  return attrs.join(" ");
}

/** Shared region fill/gradient renderer for plain exports and presentation sheets. */
export function renderSvgObjects(
  objects: readonly ExportSceneObject[],
  format: (value: number) => string,
  fillOpacity?: number,
) {
  // Gradient fills live in <defs>, one per shape, numbered in drawing order.
  const gradients: string[] = [];
  const gradientIds = new Map<ExportSceneObject, string>();
  for (const object of objects) {
    if (object.kind !== "path") continue;
    const paint = object.strokeId ? object.appearance.stroke : object.appearance.fill;
    if (typeof paint === "string") continue;
    const id = `fill-${gradients.length + 1}`;
    gradientIds.set(object, id);
    gradients.push(linearGradientSvg(id, paint, format, object.paintBounds));
  }
  return [
    gradients.length
      ? `  <defs>\n${gradients.map((gradient) => `    ${gradient}`).join("\n")}\n  </defs>`
      : "",
    ...objects.map(
      (object) => `  ${objectToSvg(object, format, gradientIds.get(object), fillOpacity)}`,
    ),
  ].filter(Boolean);
}

export function renderPathData(scene: ExportScene) {
  const format = (value: number) => scene.format(value);
  return scene.objects.map((object) => objectToPathData(object, format)).join("\n");
}

export function summarizeSketchExport(
  state: SketchState,
  options: SvgExportOptions = {},
): SvgExportSummary {
  const { svg: _svg, ...summary } = exportSketchSvg(state, options);
  return summary;
}

function objectToSvg(
  object: ExportSceneObject,
  format: (value: number) => string,
  gradientId?: string,
  fillOpacity?: number,
) {
  if (object.kind === "path") {
    const fillRule = object.fillRule ? ` fill-rule="${object.fillRule}"` : "";
    const opacityAttribute = object.strokeId ? "stroke-opacity" : "fill-opacity";
    return `<path${idAttr(object.exportId)} d="${object.d}"${fillRule}${fillOpacity === undefined ? "" : ` ${opacityAttribute}="${format(fillOpacity)}"`} ${pathAppearanceAttrs(object.appearance, format, gradientId, object.strokeId !== undefined)} />`;
  }

  return entityToSvg(object.entity, format, object.exportId, object.d);
}

function objectToPathData(object: ExportSceneObject, format: (value: number) => string) {
  return object.kind === "path" ? object.d : (object.d ?? entityToPathData(object.entity, format));
}

function entityToSvg(
  entity: ResolvedSketchEntity,
  format: (value: number) => string,
  exportId?: string,
  d?: string,
) {
  const appearance = entityAppearance(entity);
  const strokeAttrs = entityAppearanceAttrs(appearance, format);
  const id = idAttr(exportId);

  if (d !== undefined) return `<path${id} d="${d}" ${strokeAttrs} />`;

  if (entity.kind === "line") {
    return `<line${id} x1="${format(entity.start.x)}" y1="${format(entity.start.y)}" x2="${format(entity.end.x)}" y2="${format(entity.end.y)}" ${strokeAttrs} />`;
  }

  if (entity.kind === "circle") {
    return `<circle${id} cx="${format(entity.center.x)}" cy="${format(entity.center.y)}" r="${format(entity.radius)}" ${strokeAttrs} />`;
  }

  if (entity.kind === "ellipse") {
    return `<ellipse${id} cx="${format(entity.center.x)}" cy="${format(entity.center.y)}" rx="${format(entity.radiusX)}" ry="${format(entity.radiusY)}" ${strokeAttrs} />`;
  }

  if (entity.kind === "arc") {
    return `<path${id} d="${entityToPathData(entity, format)}" ${strokeAttrs} />`;
  }

  return `<path${id} d="${entityToPathData(entity, format)}" ${strokeAttrs} />`;
}

function idAttr(id: string | undefined) {
  return id ? ` id="${escapeXml(id)}"` : "";
}

function entityAppearanceAttrs(
  appearance: Required<EntityAppearance>,
  format: (value: number) => string,
) {
  return `fill="none" stroke="${appearance.stroke}" stroke-width="${format(appearance.strokeWidth)}" stroke-linecap="round" stroke-linejoin="round"`;
}

function pathAppearanceAttrs(
  appearance: Extract<ExportSceneObject, { kind: "path" }>["appearance"],
  format: (value: number) => string,
  gradientId?: string,
  stroked = false,
) {
  const fill = gradientId && !stroked ? `url(#${gradientId})` : solidPaint(appearance.fill);
  const stroke = gradientId && stroked ? `url(#${gradientId})` : solidPaint(appearance.stroke);
  return `fill="${fill}" stroke="${stroke}" stroke-width="${format(appearance.strokeWidth)}" stroke-linecap="${appearance.cap ?? "round"}" stroke-linejoin="${appearance.join ?? "round"}"`;
}

/**
 * The start and end of a linear gradient in the shape's box (0 to 1), from a
 * CSS-style angle: 180° runs top to bottom, 90° left to right.
 */
export function linearGradientVector(angle: number) {
  const radians = (angle * Math.PI) / 180;
  const dx = Math.sin(radians) / 2;
  const dy = -Math.cos(radians) / 2;
  return { x1: 0.5 - dx, x2: 0.5 + dx, y1: 0.5 - dy, y2: 0.5 + dy };
}

/** One colour for a fill: the colour itself, or a gradient's middle stop where only one fits. */
export function solidPaint(fill: SketchRegion["fill"]): string {
  if (typeof fill === "string") return fill;
  return fill.stops[Math.floor((fill.stops.length - 1) / 2)]!.color;
}

export function linearGradientSvg(
  id: string,
  fill: Exclude<SketchRegion["fill"], string>,
  format: (value: number) => string,
  bounds?: Bounds,
) {
  const unitVector = linearGradientVector(fill.angle);
  const vector = bounds
    ? {
        x1: bounds.minX + unitVector.x1 * (bounds.maxX - bounds.minX),
        x2: bounds.minX + unitVector.x2 * (bounds.maxX - bounds.minX),
        y1: bounds.minY + unitVector.y1 * (bounds.maxY - bounds.minY),
        y2: bounds.minY + unitVector.y2 * (bounds.maxY - bounds.minY),
      }
    : unitVector;
  const stops = fill.stops
    .map((stop) => `<stop offset="${format(stop.offset)}" stop-color="${stop.color}" />`)
    .join("");
  return `<linearGradient id="${id}"${bounds ? ' gradientUnits="userSpaceOnUse"' : ""} x1="${format(vector.x1)}" y1="${format(vector.y1)}" x2="${format(vector.x2)}" y2="${format(vector.y2)}">${stops}</linearGradient>`;
}

export function entityToPathData(entity: ResolvedSketchEntity, format: (value: number) => string) {
  if (entity.kind === "line") {
    return [
      "M",
      format(entity.start.x),
      format(entity.start.y),
      "L",
      format(entity.end.x),
      format(entity.end.y),
    ].join(" ");
  }

  if (entity.kind === "circle") {
    return [
      "M",
      format(entity.center.x + entity.radius),
      format(entity.center.y),
      "A",
      format(entity.radius),
      format(entity.radius),
      "0",
      "1",
      "0",
      format(entity.center.x - entity.radius),
      format(entity.center.y),
      "A",
      format(entity.radius),
      format(entity.radius),
      "0",
      "1",
      "0",
      format(entity.center.x + entity.radius),
      format(entity.center.y),
      "Z",
    ].join(" ");
  }

  if (entity.kind === "ellipse") {
    return [
      "M",
      format(entity.center.x + entity.radiusX),
      format(entity.center.y),
      "A",
      format(entity.radiusX),
      format(entity.radiusY),
      "0",
      "1",
      "0",
      format(entity.center.x - entity.radiusX),
      format(entity.center.y),
      "A",
      format(entity.radiusX),
      format(entity.radiusY),
      "0",
      "1",
      "0",
      format(entity.center.x + entity.radiusX),
      format(entity.center.y),
      "Z",
    ].join(" ");
  }

  if (entity.kind === "arc") {
    const largeArc = resolvedArcSpan(entity) > Math.PI ? 1 : 0;
    const sweep = entity.sweepDirection === "positive" ? 1 : 0;
    // One SVG arc from a point back to itself draws nothing: a full turn goes in two halves.
    // An arc that ends where it starts is a full turn, though its span reads 0.
    const span = resolvedArcSpan(entity);
    const closes =
      Math.hypot(entity.end.x - entity.start.x, entity.end.y - entity.start.y) <=
      1e-9 * Math.max(1, entity.radius);
    if (span >= Math.PI * 2 - 1e-9 || (span === 0 && closes)) {
      const opposite = {
        x: 2 * entity.center.x - entity.start.x,
        y: 2 * entity.center.y - entity.start.y,
      };
      const half = (to: { x: number; y: number }) =>
        `A ${format(entity.radius)} ${format(entity.radius)} 0 0 ${sweep} ${format(to.x)} ${format(to.y)}`;
      return `M ${format(entity.start.x)} ${format(entity.start.y)} ${half(opposite)} ${half(entity.end)}`;
    }

    return [
      "M",
      format(entity.start.x),
      format(entity.start.y),
      "A",
      format(entity.radius),
      format(entity.radius),
      "0",
      String(largeArc),
      String(sweep),
      format(entity.end.x),
      format(entity.end.y),
    ].join(" ");
  }

  const d = [
    "M",
    format(entity.start.x),
    format(entity.start.y),
    "C",
    format(entity.control1.x),
    format(entity.control1.y),
    format(entity.control2.x),
    format(entity.control2.y),
    format(entity.end.x),
    format(entity.end.y),
  ].join(" ");

  return d;
}

export function escapeXml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
