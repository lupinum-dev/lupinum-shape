import { computeEntitiesBounds, mergeBounds, paddedBounds, type Bounds } from "../geometry/bounds";
import { pathBounds } from "../geometry/pathLoops";
import { resolvedArcSpan } from "../geometry/arcSweep";
import { strokePath } from "../geometry/strokePath";
import { planCornerRoundings } from "../geometry/cornerRounding";
import { serializeRoundedEdgePath } from "../geometry/contourPaths";
import type { SketchStroke } from "../model/stroke";
import type { StrokeId } from "../model/ids";
import { rebuildRegions } from "../geometry/regions";
import {
  entityAppearance,
  entityExportRole,
  type ResolvedSketchEntity,
  type SketchEntity,
} from "../model/entity";
import type { EntityId, RegionId } from "../model/ids";
import type { SketchPoint } from "../model/point";
import type { SketchRegion } from "../model/region";
import type { SketchState } from "../model/sketch";
import { resolveEntities, resolveEntitySelection } from "../model/resolveEntity";
import {
  defaultExportSettings,
  type ExportArtboard,
  exportPrecisionMax,
  exportPrecisionMin,
} from "../model/shapeDocument";

export type ExportSceneOptions = {
  artboard?: ExportArtboard;
  entityIds?: readonly EntityId[];
  includeConstruction?: boolean;
  includeHidden?: boolean;
  includeSource?: boolean;
  padding?: number;
  precision?: number;
};

export type ExportRoleCounts = {
  construction: number;
  final: number;
  hidden: number;
  source: number;
};

export type ExportSceneSummary = {
  bounds: Bounds;
  entityCount: number;
  pathCount: number;
  roleCounts: ExportRoleCounts;
  svgObjectCount: number;
  viewBox: string;
  warnings: string[];
};

export type ExportPathSceneObject = {
  appearance: {
    readonly fill: SketchRegion["fill"];
    readonly stroke: SketchRegion["fill"];
    readonly cap?: SketchStroke["cap"];
    readonly join?: SketchStroke["join"];
    readonly strokeWidth: number;
  };
  d: string;
  entityIds: readonly EntityId[];
  exportId?: string;
  fillRule?: "evenodd" | "nonzero";
  kind: "path";
  regionId?: RegionId;
  strokeId?: StrokeId;
  /** User-space gradient box includes stroke weight, including on a straight line. */
  paintBounds?: Bounds;
  /** Only rebuilt regions have passed pairwise overlap and zero-area validation. */
  validatedRegion?: boolean;
  circle?: { cx: number; cy: number; r: number };
};

export type ExportSceneObject =
  | {
      entity: ResolvedSketchEntity;
      exportId?: string;
      kind: "entity";
      /** Rounded edge path, including any fillets assigned to this entity. */
      d?: string;
    }
  | ExportPathSceneObject;

export type ExportScene = {
  format(value: number): string;
  objects: ExportSceneObject[];
  summary: ExportSceneSummary;
};

type SkippedExportCounts = Pick<ExportRoleCounts, "construction" | "hidden" | "source">;

const defaultBounds: Bounds = { minX: 0, minY: 0, maxX: 1, maxY: 1 };

export function buildExportScene(
  state: SketchState,
  options: ExportSceneOptions = {},
): ExportScene {
  const precision = Math.max(
    exportPrecisionMin,
    Math.min(exportPrecisionMax, Math.trunc(options.precision ?? defaultExportSettings.precision)),
  );
  const padding = options.padding ?? 0;
  const format = formatNumberFactory(precision);
  const scopedEntities = state.entities.filter((entity) => shouldExportEntity(entity, options));
  const resolvedEntities = resolveEntitySelection(state, scopedEntities);
  const entities = resolvedEntities.filter(hasRenderableGeometry);
  const invalidCount = resolvedEntities.length - entities.length;
  const regionResult = rebuildRegions(state, format);
  const objects = createExportSceneObjects(state, entities, format, regionResult, options);
  const pathCount = objects.filter(isPathSceneObject).length;
  const roleCounts = countExportRoles(state.entities);
  const skippedCounts = countSkippedExportRoles(state.entities, options);
  let geometryBounds: Bounds | null = null;
  // Source entities can extend far beyond the filled fragment, or paint nothing.
  // Measure the exported path rather than its complete boundary carriers.
  for (const object of objects) {
    const appearance =
      object.kind === "entity" ? entityAppearance(object.entity) : object.appearance;
    const hasStroke = appearance.stroke !== "none" && appearance.strokeWidth > 0;
    if (!hasStroke && (object.kind === "entity" || object.appearance.fill === "none")) continue;
    const drawn =
      (object.d === undefined ? null : pathBounds(object.d)) ??
      (object.kind === "entity" ? computeEntitiesBounds([object.entity]) : null);
    if (!drawn) continue;
    geometryBounds = mergeBounds(
      geometryBounds,
      object.kind === "path" && object.strokeId && hasStroke
        ? paddedBounds(
            drawn,
            (appearance.strokeWidth / 2) * (object.appearance.join === "miter" ? 4 : 1),
          )
        : drawn,
    );
  }
  const contentBounds = paddedBounds(geometryBounds ?? defaultBounds, padding);
  const bounds = options.artboard ? artboardBounds(options.artboard) : contentBounds;
  const viewBox = [
    format(bounds.minX),
    format(bounds.minY),
    format(bounds.maxX - bounds.minX || 1),
    format(bounds.maxY - bounds.minY || 1),
  ].join(" ");

  return {
    format,
    objects,
    summary: {
      bounds,
      entityCount: entities.length,
      pathCount,
      roleCounts,
      svgObjectCount: objects.length,
      viewBox,
      warnings: [
        ...createExportWarnings(objects.length, skippedCounts, invalidCount),
        ...regionResult.diagnostics.map((diagnostic) => diagnostic.message),
        ...(state.strokes ?? []).flatMap((stroke) =>
          strokePath(state, stroke, format).diagnostics.map((diagnostic) => diagnostic.message),
        ),
      ],
    },
  };
}

function artboardBounds(artboard: ExportArtboard): Bounds {
  return {
    maxX: artboard.x + artboard.width,
    maxY: artboard.y + artboard.height,
    minX: artboard.x,
    minY: artboard.y,
  };
}

export function isPathSceneObject(object: ExportSceneObject) {
  return (
    object.kind === "path" ||
    object.d !== undefined ||
    object.entity.kind === "arc" ||
    object.entity.kind === "bezier"
  );
}

function countExportRoles(entities: readonly SketchEntity[]): ExportRoleCounts {
  const counts: ExportRoleCounts = {
    construction: 0,
    final: 0,
    hidden: 0,
    source: 0,
  };

  for (const entity of entities) {
    if (entity.hidden) {
      counts.hidden += 1;
      continue;
    }

    counts[entityExportRole(entity)] += 1;
  }

  return counts;
}

function countSkippedExportRoles(entities: readonly SketchEntity[], options: ExportSceneOptions) {
  const counts: SkippedExportCounts = {
    construction: 0,
    hidden: 0,
    source: 0,
  };

  for (const entity of entities) {
    if (options.entityIds && !options.entityIds.includes(entity.id)) {
      continue;
    }

    if (!options.includeHidden && entity.hidden) {
      counts.hidden += 1;
      continue;
    }

    const role = entityExportRole(entity);
    if (role === "construction" && !options.includeConstruction) {
      counts.construction += 1;
      continue;
    }

    if (role === "source" && !options.includeSource) {
      counts.source += 1;
    }
  }

  return counts;
}

function createExportWarnings(
  exportedCount: number,
  skippedCounts: SkippedExportCounts,
  invalidCount: number,
) {
  const warnings: string[] = [];

  if (exportedCount === 0) {
    warnings.push("No exportable geometry.");
  }

  if (invalidCount > 0) {
    warnings.push(`${formatCount(invalidCount, "invalid object")} excluded.`);
  }

  if (skippedCounts.source > 0) {
    warnings.push(
      `${skippedCounts.source} source ${skippedCounts.source === 1 ? "geometry" : "geometries"} excluded.`,
    );
  }

  if (skippedCounts.construction > 0) {
    warnings.push(`${formatCount(skippedCounts.construction, "construction object")} excluded.`);
  }

  if (skippedCounts.hidden > 0) {
    warnings.push(`${formatCount(skippedCounts.hidden, "hidden object")} excluded.`);
  }

  return warnings;
}

function formatCount(count: number, label: string) {
  return `${count} ${label}${count === 1 ? "" : "s"}`;
}

function shouldExportEntity(entity: SketchEntity, options: ExportSceneOptions) {
  if (options.entityIds && !options.entityIds.includes(entity.id)) {
    return false;
  }

  if (!options.includeHidden && entity.hidden) {
    return false;
  }

  const role = entityExportRole(entity);
  if (role === "construction") {
    return options.includeConstruction === true;
  }

  if (role === "source") {
    return options.includeSource === true;
  }

  return true;
}

function hasRenderableGeometry(entity: ResolvedSketchEntity) {
  const appearance = entity.appearance;
  if (
    appearance?.stroke !== undefined &&
    appearance.stroke !== "currentColor" &&
    appearance.stroke !== "none"
  ) {
    return false;
  }

  if (appearance?.strokeWidth !== undefined && !isNonNegativeFinite(appearance.strokeWidth)) {
    return false;
  }

  if (entity.kind === "line") {
    return isFinitePoint(entity.start) && isFinitePoint(entity.end);
  }

  if (entity.kind === "circle") {
    return isFinitePoint(entity.center) && isPositiveFinite(entity.radius);
  }

  if (entity.kind === "ellipse") {
    return (
      isFinitePoint(entity.center) &&
      isPositiveFinite(entity.radiusX) &&
      isPositiveFinite(entity.radiusY)
    );
  }

  if (entity.kind === "arc") {
    return (
      isFinitePoint(entity.center) &&
      isPositiveFinite(entity.radius) &&
      Number.isFinite(entity.startAngle) &&
      Number.isFinite(entity.endAngle)
    );
  }

  return (
    isFinitePoint(entity.start) &&
    isFinitePoint(entity.control1) &&
    isFinitePoint(entity.control2) &&
    isFinitePoint(entity.end)
  );
}

function isFinitePoint(point: SketchPoint) {
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}

function isPositiveFinite(value: number) {
  return Number.isFinite(value) && value > 0;
}

function isNonNegativeFinite(value: number) {
  return Number.isFinite(value) && value >= 0;
}

function createExportSceneObjects(
  state: SketchState,
  entities: readonly ResolvedSketchEntity[],
  format: (value: number) => string,
  regionResult = rebuildRegions(state, format),
  options: ExportSceneOptions = {},
): ExportSceneObject[] {
  const selectedIds = options.entityIds ? new Set(options.entityIds) : null;
  const boundaryEntities = resolveEntities(state);
  const regionPaths = regionResult.regions
    .filter((region) => !selectedIds || region.entityIds.every((id) => selectedIds.has(id)))
    .map((region): ExportPathSceneObject => ({
      appearance: { fill: region.fill, stroke: "none", strokeWidth: 1 },
      d: region.d,
      entityIds: region.entityIds,
      fillRule: region.fillRule,
      kind: "path",
      regionId: region.id,
      validatedRegion: true,
      ...regionCircle(region.d, region.entityIds, boundaryEntities),
    }));
  const exportableIds = new Set(entities.map((entity) => entity.id));
  const strokePaths: ExportPathSceneObject[] = (state.strokes ?? []).flatMap((stroke) => {
    const path = strokePath(state, stroke, format).path;
    if (!path || !path.entityIds.every((id) => exportableIds.has(id))) return [];
    const centerline = computeEntitiesBounds(
      entities.filter((entity) => path.entityIds.includes(entity.id)),
    );
    return [
      {
        kind: "path",
        d: path.d,
        entityIds: path.entityIds,
        strokeId: stroke.id,
        ...(centerline ? { paintBounds: paddedBounds(centerline, stroke.width / 2) } : {}),
        appearance: {
          fill: "none",
          stroke: stroke.paint,
          strokeWidth: stroke.width,
          cap: stroke.cap,
          join: stroke.join,
        },
      },
    ];
  });
  const ownedBoundaryIds = new Set(
    [...regionPaths, ...strokePaths].flatMap((path) => path.entityIds),
  );
  const plainEntities = entities.filter((entity) => !ownedBoundaryIds.has(entity.id));
  const plainIds = new Set(
    plainEntities
      .filter((entity) => !entity.construction && entityExportRole(entity) !== "construction")
      .map((entity) => entity.id),
  );
  // Use the same model-wide plan as regions/strokes, but never trim into an
  // excluded edge or draw a fillet already owned by a region or stroke.
  const roundings = new Map(
    [...planCornerRoundings(state.points, resolveEntities(state)).roundings].filter(
      ([, rounding]) => rounding.tangents.every(([id]) => plainIds.has(id)),
    ),
  );
  return withExportIds(
    [
      ...regionPaths,
      ...strokePaths,
      ...plainEntities.map((entity): ExportSceneObject => {
        const d = serializeRoundedEdgePath(entity, roundings, format);
        return { entity, kind: "entity", ...(d === null ? {} : { d }) };
      }),
    ],
    entities,
  );
}

function regionCircle(
  d: string,
  ids: readonly EntityId[],
  entities: readonly ResolvedSketchEntity[],
): Pick<ExportPathSceneObject, "circle"> {
  if ((d.match(/M/g) ?? []).length !== 1 || /[LCQHVS]/.test(d)) return {};
  const boundary = entities.filter((entity) => ids.includes(entity.id));
  const first = boundary[0];
  if (!first || (first.kind !== "circle" && first.kind !== "arc")) return {};
  let span = 0;
  for (const entity of boundary) {
    if (entity.kind !== "circle" && entity.kind !== "arc") return {};
    if (
      entity.center.x !== first.center.x ||
      entity.center.y !== first.center.y ||
      entity.radius !== first.radius
    )
      return {};
    span += entity.kind === "circle" ? Math.PI * 2 : resolvedArcSpan(entity);
  }
  if (Math.abs(span - Math.PI * 2) > 1e-9) return {};
  return { circle: { cx: first.center.x, cy: first.center.y, r: first.radius } };
}

function withExportIds(objects: ExportSceneObject[], entities: readonly ResolvedSketchEntity[]) {
  const entityById = new Map(entities.map((entity) => [entity.id, entity]));
  const used = new Set<string>();

  return objects.map((object) => {
    const label = objectLabel(object, entityById);
    const exportId = label ? uniqueSvgId(label, used) : undefined;
    return exportId ? { ...object, exportId } : object;
  });
}

function objectLabel(object: ExportSceneObject, entityById: Map<string, ResolvedSketchEntity>) {
  if (object.kind === "entity") {
    return object.entity.label?.trim() || null;
  }

  if (object.regionId) return object.regionId;
  if (object.strokeId) return object.strokeId;

  for (const entityId of object.entityIds) {
    const label = entityById.get(entityId)?.label?.trim();
    if (label) return label;
  }

  return null;
}

function uniqueSvgId(label: string, used: Set<string>) {
  const base = svgIdFromLabel(label);
  let candidate = base;
  let index = 2;

  while (used.has(candidate)) {
    candidate = `${base}-${index}`;
    index += 1;
  }

  used.add(candidate);
  return candidate;
}

function svgIdFromLabel(label: string) {
  const normalized = label
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  const id = normalized.length > 0 ? normalized : "shape";
  return /^[A-Za-z_]/.test(id) ? id : `shape-${id}`;
}

function formatNumberFactory(precision: number) {
  return (value: number) => formatNumber(value, precision);
}

function formatNumber(value: number, precision: number) {
  const normalized = Math.abs(value) < 1 / 10 ** (precision + 1) ? 0 : value;
  const trimmed = normalized
    .toFixed(precision)
    .replace(/(\.\d*?)0+$/, "$1")
    .replace(/\.$/, "");

  return trimmed === "" || trimmed === "-0" ? "0" : trimmed;
}
