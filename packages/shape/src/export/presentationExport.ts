import type { ShapeDocument } from "../model/shapeDocument";
import type { SketchState } from "../model/sketch";
import type { ResolvedLineEntity } from "../model/entity";
import { resolveEntitySelection } from "../model/resolveEntity";
import { computeEntitiesBounds, mergeBounds, paddedBounds, type Bounds } from "../geometry/bounds";
import { buildExportScene, type ExportSceneObject } from "./exportScene";
import { entityToPathData, escapeXml, renderSvgObjects } from "./svgExport";
import { pathBounds as drawnBounds } from "../geometry/pathLoops";
import { rebuildRegions } from "../geometry/regions";
import { renderPresentationAnnotations } from "./presentationDimensions";
import { resolvePresentationStyle } from "./presentationStyle";
import { renderPresentationHandles, renderPresentationOutlines } from "./presentationMarks";

export type PresentationSvgResult = {
  svg: string;
  warnings: string[];
  /** Sheet units per model unit: a model point (x, y) is at (x * scale, y * scale) on the sheet. */
  scale: number;
};

export function exportPresentationSvg(document: ShapeDocument): PresentationSvgResult {
  const style = resolvePresentationStyle(document.presentation);
  const visible: SketchState = {
    ...document.sketch,
    entities: document.sketch.entities.filter((entity) => !entity.hidden),
  };
  const initialScene = buildExportScene(visible, {
    precision: document.exportSettings.precision,
    includeSource: true,
  });
  const open = initialScene.objects.filter(
    (object) =>
      object.kind === "entity" &&
      !object.entity.construction &&
      object.entity.kind !== "circle" &&
      object.entity.kind !== "ellipse",
  );
  const openIds = new Set(
    open.flatMap((object) => (object.kind === "entity" ? [object.entity.id] : [])),
  );
  const contentEntities = resolveEntitySelection(
    visible,
    visible.entities.filter((entity) => entity.construction),
  );
  // Use the rendered paths, including corner rounding, rather than their sharp sketch vertices.
  let regionBounds: Bounds | null = null;
  let centerlineBounds: Bounds | null = null;
  for (const region of rebuildRegions(visible).regions) {
    const pathBounds = drawnBounds(region.d);
    if (pathBounds) regionBounds = mergeBounds(regionBounds, pathBounds);
  }
  // Plain edges belong on the sheet too, measured as drawn (with rounded corners): a mark of
  // open outlines only must not fall back to a 1×1 box and draw a thousand times too large.
  for (const object of initialScene.objects) {
    if (object.kind !== "entity" || object.entity.construction) continue;
    const pathBounds =
      (object.d ? drawnBounds(object.d) : null) ?? computeEntitiesBounds([object.entity]);
    if (pathBounds) regionBounds = mergeBounds(regionBounds, pathBounds);
  }
  // Stroke extents take part in normalization before annotations widen the sheet.
  for (const object of initialScene.objects) {
    if (object.kind !== "path" || !object.strokeId) continue;
    const pathBounds =
      drawnBounds(object.d) ??
      computeEntitiesBounds(
        resolveEntitySelection(
          visible,
          visible.entities.filter((entity) => object.entityIds.includes(entity.id)),
        ),
      );
    if (pathBounds) {
      centerlineBounds = mergeBounds(centerlineBounds, pathBounds);
      regionBounds = mergeBounds(
        regionBounds,
        paddedBounds(pathBounds, object.appearance.strokeWidth / 2),
      );
    }
  }
  const geometryBounds = computeEntitiesBounds(contentEntities);
  const bounds = (geometryBounds ? mergeBounds(regionBounds, geometryBounds) : regionBounds) ?? {
    minX: 0,
    minY: 0,
    maxX: 1,
    maxY: 1,
  };
  const side = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) || 1;
  const scale = 1000 / side;
  const scaled = scaleSketch(visible, scale);
  const scene = buildExportScene(scaled, {
    precision: document.exportSettings.precision,
    includeSource: true,
  });
  const exportIds = new Set(scene.objects.map((object) => object.exportId));
  let clipId = "sheet-clip";
  while (exportIds.has(clipId)) clipId += "-clip";
  const f = (value: number) => scene.format(value);
  const content = {
    minX: bounds.minX * scale,
    minY: bounds.minY * scale,
    maxX: bounds.maxX * scale,
    maxY: bounds.maxY * scale,
  };
  const markBounds = regionBounds
    ? {
        minX: regionBounds.minX * scale,
        minY: regionBounds.minY * scale,
        maxX: regionBounds.maxX * scale,
        maxY: regionBounds.maxY * scale,
      }
    : null;
  const annotations = renderPresentationAnnotations(
    visible,
    scaled,
    content,
    style,
    f,
    scale,
    markBounds,
  );
  let annotatedContent = annotations.bounds ? mergeBounds(content, annotations.bounds) : content;
  const outlines = renderPresentationOutlines(scaled, style, f);
  if (outlines.bounds) annotatedContent = mergeBounds(annotatedContent, outlines.bounds);
  const handles = renderPresentationHandles(scaled, style, f);
  if (handles.bounds) annotatedContent = mergeBounds(annotatedContent, handles.bounds);
  if (style.guides.centerlines && centerlineBounds)
    annotatedContent = mergeBounds(
      annotatedContent,
      paddedBounds(
        {
          minX: centerlineBounds.minX * scale,
          minY: centerlineBounds.minY * scale,
          maxX: centerlineBounds.maxX * scale,
          maxY: centerlineBounds.maxY * scale,
        },
        style.guides.width / 2,
      ),
    );
  const margin = style.sheet.margin;
  const sheet = {
    minX: annotatedContent.minX - margin,
    minY: annotatedContent.minY - margin,
    maxX: annotatedContent.maxX + margin,
    maxY: annotatedContent.maxY + margin + (style.sheet.frame.kind === "title" ? 90 : 0),
  };
  const width = sheet.maxX - sheet.minX || 1;
  const height = sheet.maxY - sheet.minY || 1;
  const rect = `x="${f(sheet.minX)}" y="${f(sheet.minY)}" width="${f(width)}" height="${f(height)}"`;
  const guides = style.guides;
  const dash =
    guides.dash === "solid"
      ? ""
      : ` stroke-dasharray="${guides.dash === "dotted" ? "0" : f(guides.width * 6)} ${f(guides.width * (guides.dash === "dotted" ? 3 : 4))}"`;
  const guidePaths: string[] = [...outlines.paths];
  if (guides.centerlines)
    for (const object of scene.objects)
      if (object.kind === "path" && object.strokeId)
        guidePaths.push(
          `<path class="stroke-centerline" data-stroke-id="${escapeXml(object.strokeId)}" d="${object.d}" />`,
        );
  const extension = guides.overshoot * 1000;
  const guideBounds = {
    minX: Math.max(sheet.minX, content.minX - extension),
    minY: Math.max(sheet.minY, content.minY - extension),
    maxX: Math.min(sheet.maxX, content.maxX + extension),
    maxY: Math.min(sheet.maxY, content.maxY + extension),
  };
  for (const entity of resolveEntitySelection(
    scaled,
    scaled.entities.filter((candidate) => candidate.construction),
  )) {
    if (entity.kind === "line" && entity.infinite) {
      const clipped = clipConstructionLine(entity, guideBounds);
      if (clipped)
        guidePaths.push(
          `<line x1="${f(clipped.start.x)}" y1="${f(clipped.start.y)}" x2="${f(clipped.end.x)}" y2="${f(clipped.end.y)}" />`,
        );
    } else guidePaths.push(`<path d="${entityToPathData(entity, f)}" />`);
    if (guides.centers && (entity.kind === "circle" || entity.kind === "arc")) {
      const { x, y } = entity.center;
      guidePaths.push(
        `<path d="M ${f(x - 6)} ${f(y)} L ${f(x + 6)} ${f(y)} M ${f(x)} ${f(y - 6)} L ${f(x)} ${f(y + 6)}" stroke-dasharray="none" />`,
      );
    }
  }
  guidePaths.push(...handles.paths);
  const markObjects: ExportSceneObject[] = scene.objects.flatMap((object): ExportSceneObject[] => {
    if (object.kind === "entity") return [];
    // Path strokes are marks; preserve their weight and apply the sheet's mark treatment.
    if (object.strokeId)
      return [
        {
          ...object,
          ...(object.paintBounds
            ? {
                paintBounds: paddedBounds(
                  object.paintBounds,
                  ((scale - 1) * object.appearance.strokeWidth) / 2,
                ),
              }
            : {}),
          appearance: {
            ...object.appearance,
            stroke:
              style.mark.mode === "outline"
                ? style.mark.outlineColor
                : (style.mark.color ?? object.appearance.stroke),
            strokeWidth:
              style.mark.mode === "outline"
                ? style.mark.outlineWidth
                : object.appearance.strokeWidth * scale,
          },
        },
      ];
    return [
      {
        ...object,
        appearance: {
          fill:
            style.mark.mode === "outline" ? "none" : (style.mark.color ?? object.appearance.fill),
          stroke: style.mark.mode === "solid" ? "none" : style.mark.outlineColor,
          strokeWidth: style.mark.outlineWidth,
        },
      },
    ];
  });
  const mark = renderSvgObjects(
    markObjects,
    f,
    style.mark.mode === "ghost" ? style.mark.ghostOpacity : undefined,
  );
  const markColor = style.mark.color ?? style.mark.outlineColor;
  for (const object of scene.objects) {
    if (object.kind === "entity" && openIds.has(object.entity.id))
      mark.push(
        `<path d="${object.d ?? entityToPathData(object.entity, f)}" fill="none" stroke="${markColor}" stroke-width="${f(1)}" />`,
      );
  }
  const frame: string[] = [];
  if (style.sheet.frame.kind !== "none")
    frame.push(
      `<rect ${rect} fill="none" stroke="${style.dimensions.color}" stroke-width="${f(1)}" />`,
    );
  if (style.sheet.frame.kind === "title") {
    const bandY = sheet.maxY - 90;
    frame.push(
      `<path d="M ${f(sheet.minX)} ${f(bandY)} H ${f(sheet.maxX)}" fill="none" stroke="${style.dimensions.color}" stroke-width="${f(1)}" />`,
    );
    const text = (value: string, x: number, y: number, anchor: string, size: number) =>
      `<text x="${f(x)}" y="${f(y)}" text-anchor="${anchor}" font-family="sans-serif" font-size="${f(size)}" fill="${style.dimensions.textColor}">${escapeXml(value)}</text>`;
    frame.push(
      text(style.sheet.frame.title || document.title, sheet.minX + 20, bandY + 35, "start", 20),
      text(style.sheet.frame.subtitle, sheet.minX + 20, bandY + 65, "start", 14),
      text(style.sheet.frame.author, sheet.maxX - 20, bandY + 35, "end", 14),
      text(style.sheet.frame.date, sheet.maxX - 20, bandY + 65, "end", 14),
    );
  }
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${[sheet.minX, sheet.minY, width, height].map(f).join(" ")}">`,
    `<title>${escapeXml(document.title)}</title>`,
    `<defs><clipPath id="${clipId}"><rect ${rect} /></clipPath></defs>`,
    `<g class="sheet-background"><rect ${rect} fill="${style.sheet.background}" /></g>`,
    `<g class="sheet-frame">${frame.join("\n")}</g>`,
    // Guides lie over the mark, as on construction drawings, so the build stays visible.
    `<g class="mark">${mark.join("\n")}</g>`,
    `<g class="guides" clip-path="url(#${clipId})" fill="none" stroke="${guides.color}" stroke-width="${f(guides.width)}" stroke-linecap="round"${dash}>${guidePaths.join("\n")}</g>`,
    `<g class="dimensions">${annotations.dimensions.join("\n")}</g>`,
    `<g class="labels">${annotations.labels.join("\n")}</g>`,
    "</svg>",
  ].join("\n");
  const warnings = scene.summary.warnings.filter(
    (warning) =>
      !warning.includes("construction object") &&
      !(guidePaths.length && warning === "No exportable geometry."),
  );
  warnings.push(...annotations.warnings);
  if (open.length) warnings.push(`${open.length} open edges drawn as lines`);
  return { scale, svg, warnings };
}

function scaleSketch(sketch: SketchState, scale: number): SketchState {
  return {
    ...sketch,
    points: sketch.points.map((point) => ({
      ...point,
      x: point.x * scale,
      y: point.y * scale,
      ...(point.corner ? { corner: { ...point.corner, radius: point.corner.radius * scale } } : {}),
    })),
    entities: sketch.entities.map((entity) =>
      entity.kind === "circle"
        ? { ...entity, radius: entity.radius * scale }
        : entity.kind === "ellipse"
          ? { ...entity, radiusX: entity.radiusX * scale, radiusY: entity.radiusY * scale }
          : entity,
    ),
  };
}

/** Intersect the supporting line with the overshot content rectangle, bounded by the sheet. */
function clipConstructionLine(entity: ResolvedLineEntity, bounds: Bounds) {
  const dx = entity.end.x - entity.start.x;
  const dy = entity.end.y - entity.start.y;
  if (dx === 0 && dy === 0) return null;
  let low = -Infinity;
  let high = Infinity;
  for (const [origin, direction, min, max] of [
    [entity.start.x, dx, bounds.minX, bounds.maxX],
    [entity.start.y, dy, bounds.minY, bounds.maxY],
  ]) {
    if (direction === 0) {
      if (origin < min || origin > max) return null;
      continue;
    }
    const a = (min - origin) / direction;
    const b = (max - origin) / direction;
    low = Math.max(low, Math.min(a, b));
    high = Math.min(high, Math.max(a, b));
  }
  if (low > high) return null;
  return {
    start: { x: entity.start.x + low * dx, y: entity.start.y + low * dy },
    end: { x: entity.start.x + high * dx, y: entity.start.y + high * dy },
  };
}
