import { pictureOf } from "../raster/rasterize";
import { Effect } from "effect";
import {
  buildExportScene,
  solidPaint,
  type ExportPathSceneObject,
  type ExportScene,
  type ExportSceneObject,
} from "@lupinum/shape/export";
import {
  entityCenter,
  getNodePoint,
  mergeBounds,
  paddedBounds,
  type Bounds,
} from "@lupinum/shape/geometry";
import { analyzeSketchConstraints } from "@lupinum/shape/constraints";
import {
  constraintTargets,
  entityExportRole,
  entityPointIds,
  isEntityHidden,
  resolveEntities,
  selectedEntityIds,
  targetEntityIds,
  type ConstraintId,
  type EntityId,
  type RegionId,
  type ResolvedSketchEntity,
  type SelectionRef,
  type ShapeDocument,
  type SketchConstraint,
  type SketchPoint,
} from "@lupinum/shape/model";
import type { AgentChangeSet } from "./changeSet";
import { AgentRenderError } from "../protocol";
import { documentRevision } from "./revision";

export type RenderDocumentOptions = {
  readonly focus?: { readonly x: number; readonly y: number; readonly radius: number };
  readonly preview?: {
    readonly before: ShapeDocument;
    readonly changes: AgentChangeSet;
  };
  readonly selection?: readonly SelectionRef[];
  readonly solverConflictConstraintIds?: readonly ConstraintId[];
  readonly width?: number;
};

type InspectionRegionPath = ExportPathSceneObject & {
  readonly regionId: RegionId;
};

type InspectionScene = {
  readonly document: ShapeDocument;
  readonly entities: readonly ResolvedSketchEntity[];
  readonly entitiesById: ReadonlyMap<string, ResolvedSketchEntity>;
  readonly exportScene: ExportScene;
  readonly regionPaths: readonly InspectionRegionPath[];
  readonly visibleEntityIds: readonly EntityId[];
};

type RenderMetrics = {
  readonly height: number;
  readonly modelUnitsPerPixel: number;
  readonly width: number;
};

type PreviewEvidence = {
  readonly afterEntityIds: readonly EntityId[];
  readonly afterRegionIds: readonly RegionId[];
  readonly beforeEntityIds: readonly EntityId[];
  readonly beforeRegionIds: readonly RegionId[];
};

type EntityLayerStyle = {
  readonly dashPixels?: readonly number[];
  readonly opacity?: number;
  readonly stroke: string;
  readonly strokeWidthPixels: number;
};

type RegionLayerStyle = {
  readonly dashPixels?: readonly number[];
  readonly fill?: string;
  readonly opacity?: number;
  readonly stroke?: string;
  readonly strokeWidthPixels?: number;
  readonly useRegionFill?: boolean;
};

const inspectionPrecision = 6;
const maximumOutputWidth = 2_000;
const maximumOutputHeight = 2_000;
const maximumOutputPixels = 4_000_000;
const maximumPngBytes = 16 * 1_024 * 1_024;
const defaultRequestedWidth = 1_000;
const defaultSceneBounds: Bounds = { minX: 0, minY: 0, maxX: 1, maxY: 1 };

export const renderDocument = Effect.fn("Agent.renderDocument")(function* (
  document: ShapeDocument,
  options: RenderDocumentOptions = {},
) {
  return yield* Effect.try({
    try: () => renderDocumentSync(document, options),
    catch: (cause) =>
      AgentRenderError.make({
        message: renderErrorMessage(cause),
      }),
  });
});

function renderDocumentSync(document: ShapeDocument, options: RenderDocumentOptions) {
  const currentScene = createInspectionScene(document);
  const beforeScene = options.preview ? createInspectionScene(options.preview.before) : undefined;
  const bounds = inspectionBounds(currentScene, beforeScene);
  const metrics = renderMetrics(bounds, options.width ?? defaultRequestedWidth);
  const evidence =
    options.preview && beforeScene
      ? previewEvidence(beforeScene, currentScene, options.preview.changes)
      : undefined;
  const selection = options.selection ?? [];
  const baseSvg = inspectionSvg({
    beforeScene,
    bounds,
    currentScene,
    evidence,
    metrics,
    selection,
    solverConflictConstraintIds: options.solverConflictConstraintIds ?? [],
  });
  const scale = 1 / metrics.modelUnitsPerPixel;
  const focus = options.focus;
  const svg = focus
    ? baseSvg.replace(
        "</svg>",
        `<circle cx="${(focus.x - bounds.minX) * scale}" cy="${(focus.y - bounds.minY) * scale}" r="${focus.radius * scale}" fill="none" stroke="#e5484d" stroke-width="2" /></svg>`,
      )
    : baseSvg;
  const renderer = pictureOf(svg, {
    background: "#ffffff",
    fitTo: { mode: "width", value: metrics.width },
    font: { loadSystemFonts: false },
    shapeRendering: 2,
    textRendering: 2,
  });
  const rendered = renderer.render();
  const png = rendered.asPng();

  if (
    rendered.width > maximumOutputWidth ||
    rendered.height > maximumOutputHeight ||
    rendered.width * rendered.height > maximumOutputPixels
  ) {
    throw new Error(
      `Rendered viewport ${rendered.width}x${rendered.height} exceeds the inspection raster limits`,
    );
  }
  if (png.byteLength > maximumPngBytes) {
    throw new Error(
      `Rendered PNG is ${png.byteLength} bytes, above the ${maximumPngBytes} byte limit`,
    );
  }

  return {
    bounds,
    height: rendered.height,
    mimeType: "image/png",
    pngBase64: png.toString("base64"),
    preview: evidence
      ? {
          changedEntityIds: evidence.afterEntityIds,
          changedRegionIds: evidence.afterRegionIds,
          deletedEntityIds: evidence.beforeEntityIds.filter(
            (id) => !currentScene.entitiesById.has(id),
          ),
          deletedRegionIds: evidence.beforeRegionIds.filter(
            (id) => !currentScene.regionPaths.some((path) => path.regionId === id),
          ),
        }
      : null,
    revision: documentRevision(document),
    selectedEntityIds: [...selectedEntityIds(selection)].sort(),
    svg,
    viewBox: boundsViewBox(bounds),
    visibleEntityIds: currentScene.visibleEntityIds,
    warnings: inspectionWarnings(currentScene, beforeScene),
    width: rendered.width,
  };
}

function createInspectionScene(document: ShapeDocument): InspectionScene {
  const exportScene = buildExportScene(document.sketch, {
    includeConstruction: true,
    includeSource: true,
    padding: 0,
    precision: inspectionPrecision,
  });
  const renderableEntityIds = new Set<string>();
  for (const object of exportScene.objects) {
    if (object.kind === "entity") {
      renderableEntityIds.add(object.entity.id);
      continue;
    }
    for (const id of object.entityIds) renderableEntityIds.add(id);
  }
  const entities = resolveEntities(document.sketch)
    .filter((entity) => !isEntityHidden(entity) && renderableEntityIds.has(entity.id))
    .sort(compareById);
  const regionPaths = exportScene.objects
    .filter(isInspectionRegionPath)
    .sort((first, second) => first.regionId.localeCompare(second.regionId));

  return {
    document,
    entities,
    entitiesById: new Map(entities.map((entity) => [entity.id, entity])),
    exportScene,
    regionPaths,
    visibleEntityIds: entities.map((entity) => entity.id),
  };
}

function isInspectionRegionPath(object: ExportSceneObject): object is InspectionRegionPath {
  return object.kind === "path" && object.regionId !== undefined;
}

function inspectionBounds(current: InspectionScene, before: InspectionScene | undefined): Bounds {
  let bounds: Bounds | null =
    current.exportScene.objects.length > 0 ? current.exportScene.summary.bounds : null;
  if (before && before.exportScene.objects.length > 0) {
    bounds = mergeBounds(bounds, before.exportScene.summary.bounds);
  }
  const geometryBounds = bounds ?? defaultSceneBounds;
  assertFiniteBounds(geometryBounds);
  const width = geometryBounds.maxX - geometryBounds.minX;
  const height = geometryBounds.maxY - geometryBounds.minY;
  const coordinateScale = Math.max(
    Math.abs(geometryBounds.minX),
    Math.abs(geometryBounds.minY),
    Math.abs(geometryBounds.maxX),
    Math.abs(geometryBounds.maxY),
    1,
  );
  const minimumSpan = Math.max(Number.EPSILON * coordinateScale * 128, 1e-9);
  const span = Math.max(width, height, minimumSpan);
  const framed = paddedBounds(geometryBounds, span * 0.08);
  assertFiniteBounds(framed);
  return framed;
}

function renderMetrics(bounds: Bounds, requestedWidth: number): RenderMetrics {
  if (!Number.isFinite(requestedWidth) || requestedWidth <= 0) {
    throw new Error("Inspection width must be a positive finite number");
  }
  const boundedRequest = Math.min(maximumOutputWidth, Math.max(1, Math.trunc(requestedWidth)));
  const modelWidth = bounds.maxX - bounds.minX;
  const modelHeight = bounds.maxY - bounds.minY;
  if (!(modelWidth > 0) || !(modelHeight > 0)) {
    throw new Error("Inspection bounds must have positive width and height");
  }
  const aspect = modelHeight / modelWidth;
  const widthForHeight = maximumOutputHeight / aspect;
  const widthForPixels = Math.sqrt(maximumOutputPixels / aspect);
  const width = Math.max(1, Math.floor(Math.min(boundedRequest, widthForHeight, widthForPixels)));
  const height = Math.max(1, Math.ceil(width * aspect));
  if (
    width > maximumOutputWidth ||
    height > maximumOutputHeight ||
    width * height > maximumOutputPixels
  ) {
    throw new Error(`Unable to fit inspection viewport within raster limits`);
  }
  return {
    height,
    modelUnitsPerPixel: modelWidth / width,
    width,
  };
}

function previewEvidence(
  before: InspectionScene,
  after: InspectionScene,
  changes: AgentChangeSet,
): PreviewEvidence {
  const beforeEntityIds = changedEntityIds(before, changes, "before");
  const afterEntityIds = changedEntityIds(after, changes, "after");
  return {
    afterEntityIds,
    afterRegionIds: changedRegionIds(after, changes, afterEntityIds, "after"),
    beforeEntityIds,
    beforeRegionIds: changedRegionIds(before, changes, beforeEntityIds, "before"),
  };
}

function changedEntityIds(
  scene: InspectionScene,
  changes: AgentChangeSet,
  side: "after" | "before",
): EntityId[] {
  const explicit =
    side === "after"
      ? [...changes.entities.changed, ...changes.entities.created]
      : [...changes.entities.changed, ...changes.entities.deleted];
  const pointIds = new Set(
    side === "after"
      ? [...changes.points.changed, ...changes.points.created]
      : [...changes.points.changed, ...changes.points.deleted],
  );
  const ids = new Set<string>(explicit);
  for (const entity of scene.document.sketch.entities) {
    if (entityPointIds(entity).some((pointId) => pointIds.has(pointId))) {
      ids.add(entity.id);
    }
  }
  return scene.entities
    .filter((entity) => ids.has(entity.id))
    .map((entity) => entity.id)
    .sort();
}

function changedRegionIds(
  scene: InspectionScene,
  changes: AgentChangeSet,
  changedEntities: readonly EntityId[],
  side: "after" | "before",
): RegionId[] {
  const explicit =
    side === "after"
      ? [...changes.regions.changed, ...changes.regions.created]
      : [...changes.regions.changed, ...changes.regions.deleted];
  const ids = new Set<string>(explicit);
  const changedEntityIds = new Set<string>(changedEntities);
  for (const region of scene.regionPaths) {
    if (region.entityIds.some((entityId) => changedEntityIds.has(entityId))) {
      ids.add(region.regionId);
    }
  }
  return scene.regionPaths
    .filter((region) => ids.has(region.regionId))
    .map((region) => region.regionId)
    .sort();
}

function inspectionSvg(input: {
  readonly beforeScene: InspectionScene | undefined;
  readonly bounds: Bounds;
  readonly currentScene: InspectionScene;
  readonly evidence: PreviewEvidence | undefined;
  readonly metrics: RenderMetrics;
  readonly selection: readonly SelectionRef[];
  readonly solverConflictConstraintIds: readonly ConstraintId[];
}) {
  const analysis = renderSolverAnalysis(input.currentScene);
  const effectiveConflictConstraintIds = [
    ...new Set([...analysis.conflictConstraintIds, ...input.solverConflictConstraintIds]),
  ].sort();
  const conflictConstraintIds = new Set<string>(effectiveConflictConstraintIds);
  const conflictEntityIds = entityIdsForConstraints(
    input.currentScene,
    effectiveConflictConstraintIds,
  );
  const selectedEntityIdSet = selectedEntityIds(input.selection);
  const selectedConstraintIds = input.selection.flatMap((item) =>
    item.kind === "constraint" ? [item.constraintId] : [],
  );
  const selectedDimensionIds = input.selection.flatMap((item) =>
    item.kind === "dimension" ? [item.dimensionId] : [],
  );
  const selectedConstraintEntityIds = entityIdsForConstraints(
    input.currentScene,
    selectedConstraintIds,
  );
  const selectedDimensionEntityIds = entityIdsForDimensions(
    input.currentScene,
    selectedDimensionIds,
  );
  const roleOrder: readonly ("construction" | "final" | "source")[] = [
    "source",
    "final",
    "construction",
  ];
  const baseRegionLayers = roleOrder.map((role) =>
    renderRegionLayer(
      `regions-${role}`,
      input.currentScene,
      input.currentScene.regionPaths
        .filter((path) => regionRole(input.currentScene, path) === role)
        .map((path) => path.regionId),
      role === "final"
        ? { useRegionFill: true }
        : role === "source"
          ? { fill: "url(#source-region-pattern)" }
          : { fill: "url(#construction-region-pattern)" },
      input.metrics,
    ),
  );
  const entityLayers = roleOrder.map((role) =>
    renderEntityLayer(
      role,
      input.currentScene,
      input.currentScene.entities
        .filter((entity) => entityExportRole(entity) === role)
        .map((entity) => entity.id),
      role === "final"
        ? { stroke: "#1e293b", strokeWidthPixels: 2 }
        : role === "source"
          ? {
              dashPixels: [2, 4],
              opacity: 0.82,
              stroke: "#7c3aed",
              strokeWidthPixels: 2,
            }
          : {
              dashPixels: [8, 5],
              opacity: 0.9,
              stroke: "#64748b",
              strokeWidthPixels: 2,
            },
      input.metrics,
    ),
  );
  const previewLayers =
    input.evidence && input.beforeScene
      ? [
          renderRegionLayer(
            "preview-before-regions",
            input.beforeScene,
            input.evidence.beforeRegionIds,
            {
              dashPixels: [7, 4],
              fill: "url(#preview-before-region-pattern)",
              opacity: 0.9,
              stroke: "#b91c1c",
              strokeWidthPixels: 2.5,
            },
            input.metrics,
          ),
          renderRegionLayer(
            "preview-after-regions",
            input.currentScene,
            input.evidence.afterRegionIds,
            {
              fill: "url(#preview-after-region-pattern)",
              opacity: 0.9,
              stroke: "#047857",
              strokeWidthPixels: 2.5,
            },
            input.metrics,
          ),
          renderEntityLayer(
            "preview-before",
            input.beforeScene,
            input.evidence.beforeEntityIds,
            {
              dashPixels: [7, 4],
              opacity: 0.92,
              stroke: "#b91c1c",
              strokeWidthPixels: 3,
            },
            input.metrics,
          ),
          renderEntityLayer(
            "preview-after",
            input.currentScene,
            input.evidence.afterEntityIds,
            {
              opacity: 0.95,
              stroke: "#047857",
              strokeWidthPixels: 3,
            },
            input.metrics,
          ),
        ]
      : [];
  const selectionLayers = [
    renderEntityLayer(
      "selection",
      input.currentScene,
      input.currentScene.entities
        .filter((entity) => selectedEntityIdSet.has(entity.id))
        .map((entity) => entity.id),
      {
        opacity: 0.98,
        stroke: "#d97706",
        strokeWidthPixels: 4,
      },
      input.metrics,
    ),
    renderEntityLayer(
      "selection-constraint-entities",
      input.currentScene,
      selectedConstraintEntityIds,
      {
        dashPixels: [5, 3],
        opacity: 0.95,
        stroke: "#d97706",
        strokeWidthPixels: 3,
      },
      input.metrics,
    ),
    renderEntityLayer(
      "selection-dimension-entities",
      input.currentScene,
      selectedDimensionEntityIds,
      {
        dashPixels: [3, 3],
        opacity: 0.95,
        stroke: "#2563eb",
        strokeWidthPixels: 3,
      },
      input.metrics,
    ),
    renderSelectionMarkers(input.currentScene, input.selection, input.bounds, input.metrics),
  ];
  const conflictLayers = [
    renderEntityLayer(
      "solver-conflict-entities",
      input.currentScene,
      conflictEntityIds,
      {
        opacity: 0.98,
        stroke: "#dc2626",
        strokeWidthPixels: 5,
      },
      input.metrics,
      ` data-conflicting="true"`,
    ),
    renderConstraintMarkers({
      bounds: input.bounds,
      color: "#dc2626",
      constraintIds: effectiveConflictConstraintIds,
      dataLayer: "solver-conflict-constraints",
      metrics: input.metrics,
      scene: input.currentScene,
      selected: false,
    }),
  ];
  const modelScale = 1 / input.metrics.modelUnitsPerPixel;
  const modelTransform = [
    `translate(${formatTransformNumber(-input.bounds.minX * modelScale)}`,
    `${formatTransformNumber(-input.bounds.minY * modelScale)})`,
    `scale(${formatTransformNumber(modelScale)})`,
  ].join(" ");

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${input.metrics.width}" height="${input.metrics.height}" viewBox="0 0 ${input.metrics.width} ${input.metrics.height}" role="img" aria-label="${escapeXml(`${input.currentScene.document.title} inspection`)}" data-model-view-box="${boundsViewBox(input.bounds)}" data-solver-status="${effectiveConflictConstraintIds.length > 0 ? "conflicting" : analysis.status}">`,
    `  <title>${escapeXml(`${input.currentScene.document.title} inspection`)}</title>`,
    renderPatternDefinitions(input.metrics),
    `  <g data-layer="model-space" transform="${modelTransform}">`,
    `  <rect data-layer="background" x="${formatNumber(input.bounds.minX)}" y="${formatNumber(input.bounds.minY)}" width="${formatNumber(input.bounds.maxX - input.bounds.minX)}" height="${formatNumber(input.bounds.maxY - input.bounds.minY)}" fill="#ffffff" />`,
    ...baseRegionLayers,
    ...entityLayers,
    ...previewLayers,
    ...conflictLayers,
    ...selectionLayers,
    renderEntityIdLabels(input.currentScene, input.bounds, input.metrics, conflictConstraintIds),
    "  </g>",
    "</svg>",
  ]
    .filter((line) => line.length > 0)
    .join("\n");
}

function renderSolverAnalysis(scene: InspectionScene) {
  if (scene.document.sketch.constraints.length === 0) {
    return {
      conflictConstraintIds: [],
      status: scene.entities.length === 0 ? "empty" : "under-constrained",
    };
  }
  const analysis = analyzeSketchConstraints(scene.document.sketch);
  return {
    conflictConstraintIds: analysis.conflictConstraintIds,
    status: analysis.status,
  };
}

function renderPatternDefinitions(metrics: RenderMetrics) {
  const unit = metrics.modelUnitsPerPixel;
  const pattern = (
    id: string,
    background: string,
    foreground: string,
    direction: "diagonal" | "dots" | "reverse",
  ) => {
    const size = unit * 8;
    const strokeWidth = unit;
    const content =
      direction === "dots"
        ? `<circle cx="${formatNumber(size / 2)}" cy="${formatNumber(size / 2)}" r="${formatNumber(unit)}" fill="${foreground}" />`
        : direction === "diagonal"
          ? `<path d="M ${formatNumber(-size / 4)} ${formatNumber(size / 4)} L ${formatNumber(size / 4)} ${formatNumber(-size / 4)} M 0 ${formatNumber(size)} L ${formatNumber(size)} 0 M ${formatNumber((size * 3) / 4)} ${formatNumber((size * 5) / 4)} L ${formatNumber((size * 5) / 4)} ${formatNumber((size * 3) / 4)}" fill="none" stroke="${foreground}" stroke-width="${formatNumber(strokeWidth)}" />`
          : `<path d="M ${formatNumber(-size / 4)} ${formatNumber((size * 3) / 4)} L ${formatNumber(size / 4)} ${formatNumber((size * 5) / 4)} M 0 0 L ${formatNumber(size)} ${formatNumber(size)} M ${formatNumber((size * 3) / 4)} ${formatNumber(-size / 4)} L ${formatNumber((size * 5) / 4)} ${formatNumber(size / 4)}" fill="none" stroke="${foreground}" stroke-width="${formatNumber(strokeWidth)}" />`;
    return [
      `    <pattern id="${id}" patternUnits="userSpaceOnUse" width="${formatNumber(size)}" height="${formatNumber(size)}">`,
      `      <rect width="${formatNumber(size)}" height="${formatNumber(size)}" fill="${background}" />`,
      `      ${content}`,
      "    </pattern>",
    ].join("\n");
  };
  return [
    "  <defs>",
    pattern("source-region-pattern", "#faf5ff", "#a78bfa", "diagonal"),
    pattern("construction-region-pattern", "#f8fafc", "#94a3b8", "dots"),
    pattern("preview-before-region-pattern", "#fef2f2", "#ef4444", "reverse"),
    pattern("preview-after-region-pattern", "#ecfdf5", "#10b981", "diagonal"),
    "  </defs>",
  ].join("\n");
}

function renderRegionLayer(
  name: string,
  scene: InspectionScene,
  ids: readonly RegionId[],
  style: RegionLayerStyle,
  metrics: RenderMetrics,
) {
  if (ids.length === 0) return "";
  const requested = new Set<string>(ids);
  const paths = scene.regionPaths.filter((path) => requested.has(path.regionId));
  if (paths.length === 0) return "";
  const attrs = [
    `data-layer="${name}"`,
    style.fill ? `fill="${style.fill}"` : "",
    style.stroke ? `stroke="${style.stroke}"` : `stroke="none"`,
    style.strokeWidthPixels === undefined
      ? ""
      : `stroke-width="${formatNumber(style.strokeWidthPixels * metrics.modelUnitsPerPixel)}"`,
    style.dashPixels ? `stroke-dasharray="${dashArray(style.dashPixels, metrics)}"` : "",
    style.opacity === undefined ? "" : `opacity="${formatNumber(style.opacity)}"`,
    `stroke-linecap="round"`,
    `stroke-linejoin="round"`,
  ].filter(Boolean);
  return [
    `  <g ${attrs.join(" ")}>`,
    ...paths.map(
      (path) =>
        `    <path data-region-id="${escapeXml(path.regionId)}" data-role="${regionRole(scene, path)}" d="${path.d}"${path.fillRule ? ` fill-rule="${path.fillRule}"` : ""}${style.useRegionFill ? ` fill="${solidPaint(path.appearance.fill)}"` : ""} />`,
    ),
    "  </g>",
  ].join("\n");
}

function regionRole(
  scene: InspectionScene,
  path: InspectionRegionPath,
): "construction" | "final" | "source" {
  const roles = path.entityIds.flatMap((entityId) => {
    const entity = scene.entitiesById.get(entityId);
    return entity ? [entityExportRole(entity)] : [];
  });
  if (roles.includes("construction")) return "construction";
  if (roles.includes("source")) return "source";
  return "final";
}

function renderEntityLayer(
  name: string,
  scene: InspectionScene,
  ids: readonly EntityId[],
  style: EntityLayerStyle,
  metrics: RenderMetrics,
  extraAttributes = "",
) {
  if (ids.length === 0) return "";
  const requested = new Set<string>(ids);
  const entities = scene.entities.filter((entity) => requested.has(entity.id));
  if (entities.length === 0) return "";
  const attrs = [
    `data-layer="${name}"`,
    `color="${style.stroke}"`,
    `fill="none"`,
    `stroke="${style.stroke}"`,
    `stroke-width="${formatNumber(style.strokeWidthPixels * metrics.modelUnitsPerPixel)}"`,
    style.dashPixels ? `stroke-dasharray="${dashArray(style.dashPixels, metrics)}"` : "",
    style.opacity === undefined ? "" : `opacity="${formatNumber(style.opacity)}"`,
    `stroke-linecap="round"`,
    `stroke-linejoin="round"`,
  ].filter(Boolean);
  return [
    `  <g ${attrs.join(" ")}${extraAttributes}>`,
    ...entities.map((entity) => `    ${renderEntityElement(entity)}`),
    "  </g>",
  ].join("\n");
}

function renderEntityElement(entity: ResolvedSketchEntity) {
  const data = `data-entity-id="${escapeXml(entity.id)}" data-role="${entityExportRole(entity)}"`;
  if (entity.kind === "line") {
    return `<line ${data} x1="${formatNumber(entity.start.x)}" y1="${formatNumber(entity.start.y)}" x2="${formatNumber(entity.end.x)}" y2="${formatNumber(entity.end.y)}" />`;
  }
  if (entity.kind === "circle") {
    return `<circle ${data} cx="${formatNumber(entity.center.x)}" cy="${formatNumber(entity.center.y)}" r="${formatNumber(entity.radius)}" />`;
  }
  if (entity.kind === "ellipse") {
    return `<ellipse ${data} cx="${formatNumber(entity.center.x)}" cy="${formatNumber(entity.center.y)}" rx="${formatNumber(entity.radiusX)}" ry="${formatNumber(entity.radiusY)}" />`;
  }
  if (entity.kind === "arc") {
    return `<path ${data} d="${arcPathData(entity)}" />`;
  }
  return `<path ${data} d="M ${formatNumber(entity.start.x)} ${formatNumber(entity.start.y)} C ${formatNumber(entity.control1.x)} ${formatNumber(entity.control1.y)} ${formatNumber(entity.control2.x)} ${formatNumber(entity.control2.y)} ${formatNumber(entity.end.x)} ${formatNumber(entity.end.y)}" />`;
}

function arcPathData(entity: Extract<ResolvedSketchEntity, { kind: "arc" }>) {
  const rawSpan =
    entity.sweepDirection === "positive"
      ? entity.endAngle - entity.startAngle
      : entity.startAngle - entity.endAngle;
  const fullTurn = Math.PI * 2;
  const normalizedSpan = ((rawSpan % fullTurn) + fullTurn) % fullTurn;
  const span = Math.abs(rawSpan) >= fullTurn - 1e-12 ? fullTurn : normalizedSpan;
  const largeArc = span > Math.PI ? 1 : 0;
  const sweep = entity.sweepDirection === "positive" ? 1 : 0;
  return `M ${formatNumber(entity.start.x)} ${formatNumber(entity.start.y)} A ${formatNumber(entity.radius)} ${formatNumber(entity.radius)} 0 ${largeArc} ${sweep} ${formatNumber(entity.end.x)} ${formatNumber(entity.end.y)}`;
}

function renderSelectionMarkers(
  scene: InspectionScene,
  selection: readonly SelectionRef[],
  bounds: Bounds,
  metrics: RenderMetrics,
) {
  const pointSelections = selection.flatMap((item) => (item.kind === "point" ? [item] : []));
  const handleSelections = selection.flatMap((item) => (item.kind === "handle" ? [item] : []));
  const constraintIds = selection.flatMap((item) =>
    item.kind === "constraint" ? [item.constraintId] : [],
  );
  const dimensionIds = selection.flatMap((item) =>
    item.kind === "dimension" ? [item.dimensionId] : [],
  );
  const pointMarkers = pointSelections.flatMap((item) => {
    const point = scene.document.sketch.points.find((candidate) => candidate.id === item.pointId);
    return point
      ? [
          renderMarker({
            color: "#d97706",
            id: item.pointId,
            kind: "point",
            metrics,
            point,
          }),
        ]
      : [];
  });
  const handleMarkers = handleSelections.flatMap((item) => {
    const entity = scene.entitiesById.get(item.entityId);
    const point = entity ? getNodePoint(entity, item.handle) : null;
    return point
      ? [
          renderMarker({
            color: "#d97706",
            id: `${item.entityId}:${item.handle}`,
            kind: "handle",
            metrics,
            point,
          }),
        ]
      : [];
  });
  return [
    pointMarkers.length > 0
      ? [
          `  <g data-layer="selection-points">`,
          ...pointMarkers.map((marker) => `    ${marker}`),
          "  </g>",
        ].join("\n")
      : "",
    handleMarkers.length > 0
      ? [
          `  <g data-layer="selection-handles">`,
          ...handleMarkers.map((marker) => `    ${marker}`),
          "  </g>",
        ].join("\n")
      : "",
    renderConstraintMarkers({
      bounds,
      color: "#d97706",
      constraintIds,
      dataLayer: "selection-constraints",
      metrics,
      scene,
      selected: true,
    }),
    renderDimensionMarkers({
      bounds,
      dimensionIds,
      metrics,
      scene,
    }),
  ]
    .filter(Boolean)
    .join("\n");
}

function renderConstraintMarkers(input: {
  readonly bounds: Bounds;
  readonly color: string;
  readonly constraintIds: readonly string[];
  readonly dataLayer: string;
  readonly metrics: RenderMetrics;
  readonly scene: InspectionScene;
  readonly selected: boolean;
}) {
  const requested = new Set(input.constraintIds);
  const markers = input.scene.document.sketch.constraints
    .filter((constraint) => requested.has(constraint.id))
    .sort(compareById)
    .flatMap((constraint) => {
      const anchor = constraintAnchor(input.scene, constraint);
      if (!anchor) return [];
      return [
        [
          renderMarker({
            color: input.color,
            id: constraint.id,
            kind: "constraint",
            metrics: input.metrics,
            point: anchor,
          }),
          renderVectorLabel({
            anchor,
            bounds: input.bounds,
            color: input.color,
            dataKind: input.selected ? "selected-constraint" : "conflict-constraint",
            label: constraint.id,
            metrics: input.metrics,
          }),
        ].join("\n    "),
      ];
    });
  if (markers.length === 0) return "";
  return [
    `  <g data-layer="${input.dataLayer}" data-conflicting="${input.selected ? "false" : "true"}">`,
    ...markers.map((marker) => `    ${marker}`),
    "  </g>",
  ].join("\n");
}

function renderDimensionMarkers(input: {
  readonly bounds: Bounds;
  readonly dimensionIds: readonly string[];
  readonly metrics: RenderMetrics;
  readonly scene: InspectionScene;
}) {
  const requested = new Set(input.dimensionIds);
  const markers = input.scene.document.sketch.dimensions
    .filter((dimension) => requested.has(dimension.id))
    .sort(compareById)
    .flatMap((dimension) => {
      const constraint = input.scene.document.sketch.constraints.find(
        (candidate) => candidate.id === dimension.constraintId,
      );
      const anchor = constraint ? constraintAnchor(input.scene, constraint) : null;
      if (!anchor) return [];
      return [
        [
          renderMarker({
            color: "#2563eb",
            id: dimension.id,
            kind: "dimension",
            metrics: input.metrics,
            point: anchor,
          }),
          renderVectorLabel({
            anchor,
            bounds: input.bounds,
            color: "#2563eb",
            dataKind: "selected-dimension",
            label: dimension.id,
            metrics: input.metrics,
          }),
        ].join("\n    "),
      ];
    });
  if (markers.length === 0) return "";
  return [
    `  <g data-layer="selection-dimensions">`,
    ...markers.map((marker) => `    ${marker}`),
    "  </g>",
  ].join("\n");
}

function renderMarker(input: {
  readonly color: string;
  readonly id: string;
  readonly kind: "constraint" | "dimension" | "handle" | "point";
  readonly metrics: RenderMetrics;
  readonly point: SketchPoint;
}) {
  const unit = input.metrics.modelUnitsPerPixel;
  const radius = unit * 4;
  const strokeWidth = unit * 2;
  const data = `data-selection-kind="${input.kind}" data-selection-id="${escapeXml(input.id)}"`;
  if (input.kind === "point") {
    return `<circle ${data} cx="${formatNumber(input.point.x)}" cy="${formatNumber(input.point.y)}" r="${formatNumber(radius)}" fill="#ffffff" stroke="${input.color}" stroke-width="${formatNumber(strokeWidth)}" />`;
  }
  if (input.kind === "handle") {
    return `<path ${data} d="M ${formatNumber(input.point.x)} ${formatNumber(input.point.y - radius)} L ${formatNumber(input.point.x + radius)} ${formatNumber(input.point.y)} L ${formatNumber(input.point.x)} ${formatNumber(input.point.y + radius)} L ${formatNumber(input.point.x - radius)} ${formatNumber(input.point.y)} Z" fill="#ffffff" stroke="${input.color}" stroke-width="${formatNumber(strokeWidth)}" />`;
  }
  if (input.kind === "dimension") {
    return `<circle ${data} cx="${formatNumber(input.point.x)}" cy="${formatNumber(input.point.y)}" r="${formatNumber(radius * 1.15)}" fill="#dbeafe" stroke="${input.color}" stroke-width="${formatNumber(strokeWidth)}" />`;
  }
  return `<path ${data} d="M ${formatNumber(input.point.x)} ${formatNumber(input.point.y - radius)} L ${formatNumber(input.point.x + radius)} ${formatNumber(input.point.y)} L ${formatNumber(input.point.x)} ${formatNumber(input.point.y + radius)} L ${formatNumber(input.point.x - radius)} ${formatNumber(input.point.y)} Z M ${formatNumber(input.point.x - radius * 0.6)} ${formatNumber(input.point.y - radius * 0.6)} L ${formatNumber(input.point.x + radius * 0.6)} ${formatNumber(input.point.y + radius * 0.6)} M ${formatNumber(input.point.x + radius * 0.6)} ${formatNumber(input.point.y - radius * 0.6)} L ${formatNumber(input.point.x - radius * 0.6)} ${formatNumber(input.point.y + radius * 0.6)}" fill="#ffffff" stroke="${input.color}" stroke-width="${formatNumber(strokeWidth)}" stroke-linecap="round" stroke-linejoin="round" />`;
}

function constraintAnchor(
  scene: InspectionScene,
  constraint: SketchConstraint,
): SketchPoint | null {
  const anchors = constraintTargets(constraint).flatMap((target) => {
    if (target.kind === "point") {
      const point = scene.document.sketch.points.find(
        (candidate) => candidate.id === target.pointId,
      );
      return point ? [{ x: point.x, y: point.y }] : [];
    }
    const entity = scene.entitiesById.get(target.entityId);
    if (!entity) return [];
    if (target.kind === "node") {
      const point = getNodePoint(entity, target.node);
      return point ? [point] : [];
    }
    return [entityCenter(entity)];
  });
  return averagePoint(anchors);
}

function averagePoint(points: readonly SketchPoint[]): SketchPoint | null {
  if (points.length === 0) return null;
  const total = points.reduce((sum, point) => ({ x: sum.x + point.x, y: sum.y + point.y }), {
    x: 0,
    y: 0,
  });
  return { x: total.x / points.length, y: total.y / points.length };
}

function entityIdsForConstraints(
  scene: InspectionScene,
  constraintIds: readonly string[],
): EntityId[] {
  const requested = new Set(constraintIds);
  const ids = new Set<string>();
  for (const constraint of scene.document.sketch.constraints) {
    if (!requested.has(constraint.id)) continue;
    for (const target of constraintTargets(constraint)) {
      for (const id of targetEntityIds(scene.document.sketch, target)) ids.add(id);
    }
  }
  return scene.entities
    .filter((entity) => ids.has(entity.id))
    .map((entity) => entity.id)
    .sort();
}

function entityIdsForDimensions(
  scene: InspectionScene,
  dimensionIds: readonly string[],
): EntityId[] {
  const requested = new Set(dimensionIds);
  const constraintIds = scene.document.sketch.dimensions
    .filter((dimension) => requested.has(dimension.id))
    .map((dimension) => dimension.constraintId);
  return entityIdsForConstraints(scene, constraintIds);
}

function renderEntityIdLabels(
  scene: InspectionScene,
  bounds: Bounds,
  metrics: RenderMetrics,
  conflictConstraintIds: ReadonlySet<string>,
) {
  if (scene.entities.length === 0) return "";
  const conflictEntityIds = new Set(entityIdsForConstraints(scene, [...conflictConstraintIds]));
  return [
    `  <g data-layer="entity-id-labels">`,
    ...scene.entities.map((entity, index) => {
      const anchor = offsetLabelAnchor(entityCenter(entity), entity.id, index, metrics);
      return `    ${renderVectorLabel({
        anchor,
        bounds,
        color: conflictEntityIds.has(entity.id) ? "#b91c1c" : "#334155",
        dataKind: "entity-id",
        label: entity.id,
        metrics,
      })}`;
    }),
    "  </g>",
  ].join("\n");
}

function offsetLabelAnchor(
  point: SketchPoint,
  id: string,
  index: number,
  metrics: RenderMetrics,
): SketchPoint {
  const degrees = (stableHash(id) % 360) + index * 137.508;
  const radians = (degrees * Math.PI) / 180;
  const distancePixels = 9 + (index % 5) * 7;
  return {
    x: point.x + Math.cos(radians) * distancePixels * metrics.modelUnitsPerPixel,
    y: point.y + Math.sin(radians) * distancePixels * metrics.modelUnitsPerPixel,
  };
}

function stableHash(value: string) {
  let hash = 2_166_136_261;
  for (const character of value) {
    hash ^= character.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16_777_619);
  }
  return hash >>> 0;
}

function renderVectorLabel(input: {
  readonly anchor: SketchPoint;
  readonly bounds: Bounds;
  readonly color: string;
  readonly dataKind: string;
  readonly label: string;
  readonly metrics: RenderMetrics;
}) {
  const maximumCharacters = Math.max(1, Math.min(24, Math.floor(input.metrics.width / 14)));
  const sourceCharacters = Array.from(input.label.toUpperCase());
  const visibleCharacters =
    sourceCharacters.length > maximumCharacters
      ? [...sourceCharacters.slice(0, Math.max(1, maximumCharacters - 1)), "+"]
      : sourceCharacters;
  const characters = visibleCharacters.length > 0 ? visibleCharacters : ["?"];
  const cell = input.metrics.modelUnitsPerPixel * 1.35;
  const characterPitch = cell * 6;
  const glyphWidth = characters.length * characterPitch - cell;
  const glyphHeight = cell * 7;
  const inset = input.metrics.modelUnitsPerPixel * 2.5;
  const boxWidth = glyphWidth + inset * 2;
  const boxHeight = glyphHeight + inset * 2;
  const minimumX = input.bounds.minX + input.metrics.modelUnitsPerPixel * 2;
  const minimumY = input.bounds.minY + input.metrics.modelUnitsPerPixel * 2;
  const maximumX = input.bounds.maxX - boxWidth - input.metrics.modelUnitsPerPixel * 2;
  const maximumY = input.bounds.maxY - boxHeight - input.metrics.modelUnitsPerPixel * 2;
  const x = clamp(input.anchor.x, minimumX, Math.max(minimumX, maximumX));
  const y = clamp(input.anchor.y, minimumY, Math.max(minimumY, maximumY));
  const path = bitmapLabelPath(characters, x + inset, y + inset, cell);
  return [
    `<g data-vector-label="${escapeXml(input.dataKind)}" data-label-value="${escapeXml(input.label)}" aria-label="${escapeXml(input.label)}">`,
    `      <rect x="${formatNumber(x)}" y="${formatNumber(y)}" width="${formatNumber(boxWidth)}" height="${formatNumber(boxHeight)}" rx="${formatNumber(input.metrics.modelUnitsPerPixel * 2)}" fill="#ffffff" fill-opacity="0.9" stroke="${input.color}" stroke-width="${formatNumber(input.metrics.modelUnitsPerPixel * 0.8)}" />`,
    `      <path d="${path}" fill="${input.color}" />`,
    "    </g>",
  ].join("\n");
}

function bitmapLabelPath(characters: readonly string[], x: number, y: number, cell: number) {
  const commands: string[] = [];
  characters.forEach((character, characterIndex) => {
    const bitmap = bitmapGlyphs[character] ?? bitmapGlyphs["?"] ?? "";
    bitmap.split("/").forEach((row, rowIndex) => {
      Array.from(row).forEach((pixel, columnIndex) => {
        if (pixel !== "1") return;
        const pixelX = x + characterIndex * cell * 6 + columnIndex * cell;
        const pixelY = y + rowIndex * cell;
        commands.push(
          `M ${formatNumber(pixelX)} ${formatNumber(pixelY)} h ${formatNumber(cell)} v ${formatNumber(cell)} h ${formatNumber(-cell)} Z`,
        );
      });
    });
  });
  return commands.join(" ");
}

const bitmapGlyphs: Readonly<Record<string, string>> = {
  "0": "01110/10001/10011/10101/11001/10001/01110",
  "1": "00100/01100/00100/00100/00100/00100/01110",
  "2": "01110/10001/00001/00010/00100/01000/11111",
  "3": "11110/00001/00001/01110/00001/00001/11110",
  "4": "00010/00110/01010/10010/11111/00010/00010",
  "5": "11111/10000/10000/11110/00001/00001/11110",
  "6": "01110/10000/10000/11110/10001/10001/01110",
  "7": "11111/00001/00010/00100/01000/01000/01000",
  "8": "01110/10001/10001/01110/10001/10001/01110",
  "9": "01110/10001/10001/01111/00001/00001/01110",
  A: "01110/10001/10001/11111/10001/10001/10001",
  B: "11110/10001/10001/11110/10001/10001/11110",
  C: "01111/10000/10000/10000/10000/10000/01111",
  D: "11110/10001/10001/10001/10001/10001/11110",
  E: "11111/10000/10000/11110/10000/10000/11111",
  F: "11111/10000/10000/11110/10000/10000/10000",
  G: "01111/10000/10000/10111/10001/10001/01111",
  H: "10001/10001/10001/11111/10001/10001/10001",
  I: "01110/00100/00100/00100/00100/00100/01110",
  J: "00111/00010/00010/00010/00010/10010/01100",
  K: "10001/10010/10100/11000/10100/10010/10001",
  L: "10000/10000/10000/10000/10000/10000/11111",
  M: "10001/11011/10101/10101/10001/10001/10001",
  N: "10001/11001/10101/10011/10001/10001/10001",
  O: "01110/10001/10001/10001/10001/10001/01110",
  P: "11110/10001/10001/11110/10000/10000/10000",
  Q: "01110/10001/10001/10001/10101/10010/01101",
  R: "11110/10001/10001/11110/10100/10010/10001",
  S: "01111/10000/10000/01110/00001/00001/11110",
  T: "11111/00100/00100/00100/00100/00100/00100",
  U: "10001/10001/10001/10001/10001/10001/01110",
  V: "10001/10001/10001/10001/10001/01010/00100",
  W: "10001/10001/10001/10101/10101/10101/01010",
  X: "10001/10001/01010/00100/01010/10001/10001",
  Y: "10001/10001/01010/00100/00100/00100/00100",
  Z: "11111/00001/00010/00100/01000/10000/11111",
  "-": "00000/00000/00000/11111/00000/00000/00000",
  _: "00000/00000/00000/00000/00000/00000/11111",
  ".": "00000/00000/00000/00000/00000/00110/00110",
  ":": "00000/00110/00110/00000/00110/00110/00000",
  "/": "00001/00010/00010/00100/01000/01000/10000",
  "+": "00000/00100/00100/11111/00100/00100/00000",
  "?": "01110/10001/00001/00010/00100/00000/00100",
};

function dashArray(pixels: readonly number[], metrics: RenderMetrics) {
  return pixels.map((value) => formatNumber(value * metrics.modelUnitsPerPixel)).join(" ");
}

function boundsViewBox(bounds: Bounds) {
  return [
    formatNumber(bounds.minX),
    formatNumber(bounds.minY),
    formatNumber(bounds.maxX - bounds.minX),
    formatNumber(bounds.maxY - bounds.minY),
  ].join(" ");
}

function inspectionWarnings(current: InspectionScene, before: InspectionScene | undefined) {
  const warnings = [...current.exportScene.summary.warnings];
  if (before && before.exportScene.objects.length > 0) {
    for (const warning of before.exportScene.summary.warnings) {
      const contextual = `Preview base: ${warning}`;
      if (!warnings.includes(contextual)) warnings.push(contextual);
    }
  }
  return warnings;
}

function assertFiniteBounds(bounds: Bounds) {
  if (
    !Number.isFinite(bounds.minX) ||
    !Number.isFinite(bounds.minY) ||
    !Number.isFinite(bounds.maxX) ||
    !Number.isFinite(bounds.maxY) ||
    bounds.maxX < bounds.minX ||
    bounds.maxY < bounds.minY
  ) {
    throw new Error("Inspection geometry produced invalid bounds");
  }
}

function compareById(first: { readonly id: string }, second: { readonly id: string }) {
  return first.id.localeCompare(second.id);
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

function escapeXml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function formatNumber(value: number) {
  if (!Number.isFinite(value)) {
    throw new Error("Inspection scene contains a non-finite number");
  }
  if (Object.is(value, -0)) return "0";
  return Number(value.toFixed(inspectionPrecision)).toString();
}

function formatTransformNumber(value: number) {
  if (!Number.isFinite(value)) {
    throw new Error("Inspection scene contains a non-finite transform");
  }
  if (Object.is(value, -0)) return "0";
  return Number(value.toPrecision(12)).toString();
}

function renderErrorMessage(cause: unknown) {
  const message = cause instanceof Error ? cause.message : "Viewport render failed";
  return message.slice(0, 4_096);
}
