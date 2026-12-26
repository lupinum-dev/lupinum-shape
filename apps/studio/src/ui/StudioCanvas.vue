<script setup lang="ts">
import StudioCheck from "./StudioCheck.vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { linearGradientVector } from "@lupinum/shape/export";
import { arcPath, bezierPath, trimmedLine } from "@lupinum/shape/geometry";
import type {
  ConstraintId,
  DimensionId,
  EntityId,
  PointId,
  RegionId,
  ResolvedSketchEntity,
  SketchConstraint,
  SketchPoint,
} from "@lupinum/shape/model";
import { constraintTargets, getConstraint } from "@lupinum/shape/model";
import { gridStep, visibleBounds, worldToScreen, type ScreenPoint } from "../core/camera";
import {
  add,
  clipInfiniteLine,
  entityMidpoint,
  entityNormal,
  formatNumber,
  normalize,
  scale,
  sub,
} from "../core/geometry";
import { layoutDimensionLabels } from "../core/dimensions";
import { constraintGlyph, describeConstraint } from "../core/relations";
import type { Hit, OverlayStyle } from "../core/tools/types";
import { contextOperations, runOperation, shortcutLabel, operationById } from "../state/operations";
import type { Studio } from "../state/studio";
import StudioContextMenu from "./StudioContextMenu.vue";
import StudioStart from "./StudioStart.vue";

const props = defineProps<{ studio: Studio }>();
const studio = props.studio;

const host = ref<HTMLDivElement | null>(null);
const editInput = ref<HTMLInputElement | null>(null);
const hoverConstraint = shallowRef<ConstraintId | null>(null);
const spaceHeld = ref(false);
const panning = shallowRef<{ x: number; y: number } | null>(null);
const hudText = ref<Record<string, string>>({});

const camera = computed(() => studio.camera.value);
const scene = computed(() => studio.drawnScene.value);
const base = computed(() => studio.scene.value);
const overlay = computed(() => studio.overlay.value);
const preview = computed(() => studio.settings.preview);

const worldTransform = computed(() => {
  const c = camera.value;
  const tx = c.width / 2 - c.center.x * c.scale;
  const ty = c.height / 2 - c.center.y * c.scale;
  return `matrix(${c.scale} 0 0 ${c.scale} ${tx} ${ty})`;
});

const toScreen = (point: SketchPoint) => worldToScreen(camera.value, point);

// ------------------------------------------------------------ selection sets

const selectedEntities = computed(() => {
  const ids = new Set<EntityId>();
  for (const ref of studio.selection.value) if (ref.kind === "entity") ids.add(ref.entityId);
  return ids;
});
const selectedPoints = computed(() => {
  const ids = new Set<PointId>();
  for (const ref of studio.selection.value) if (ref.kind === "point") ids.add(ref.pointId);
  return ids;
});
const selectedDimensions = computed(() => {
  const ids = new Set<DimensionId>();
  for (const ref of studio.selection.value) if (ref.kind === "dimension") ids.add(ref.dimensionId);
  return ids;
});
const selectedConstraints = computed(() => {
  const ids = new Set<ConstraintId>();
  for (const ref of studio.selection.value)
    if (ref.kind === "constraint") ids.add(ref.constraintId);
  return ids;
});

const hoverEntity = computed(() =>
  studio.hover.value?.kind === "entity" ? studio.hover.value.entityId : null,
);
const hoverPoint = computed(() =>
  studio.hover.value?.kind === "point" ? studio.hover.value.pointId : null,
);
const hoverDimension = computed(() =>
  studio.hover.value?.kind === "dimension" ? studio.hover.value.dimensionId : null,
);

const partnerEntities = computed(() => {
  const ids = new Set<EntityId>();
  const id = hoverConstraint.value;
  if (!id) return ids;
  const constraint = getConstraint(base.value.doc.sketch, id);
  if (!constraint) return ids;
  for (const target of constraintTargets(constraint)) {
    if (target.kind === "point") {
      for (const incidence of base.value.incidences.get(target.pointId) ?? [])
        ids.add(incidence.entityId);
    } else ids.add(target.entityId);
  }
  return ids;
});

const highlight = computed(
  () => new Set([...(overlay.value.highlight ?? []), ...studio.emphasis.value]),
);
const danger = computed(() => new Set(overlay.value.danger ?? []));

const toolId = computed(() => studio.tool.value.id);
const hoverRegion = computed(() =>
  studio.hover.value?.kind === "region" && toolId.value === "select"
    ? studio.hover.value.regionId
    : null,
);

/** Geometry the person is working on right now: its points and details show. */
const focusEntities = computed(() => {
  const ids = new Set<EntityId>([...selectedEntities.value, ...highlight.value]);
  if (hoverEntity.value) ids.add(hoverEntity.value);
  return ids;
});

/** Entities of the selected or hovered filled shape: their corner radii show. */
const regionEntities = computed(() => {
  const ids = new Set<EntityId>();
  for (const regionId of [studio.selectedRegion.value, hoverRegion.value]) {
    const region = regionId ? scene.value.regions.find((item) => item.id === regionId) : undefined;
    for (const id of region?.entityIds ?? []) ids.add(id);
  }
  return ids;
});
const selectedRegionEntities = computed(() => {
  const region = scene.value.regions.find((item) => item.id === studio.selectedRegion.value);
  return new Set(region?.entityIds ?? []);
});

// ------------------------------------------------------------ grid

const grid = computed(() => {
  const c = camera.value;
  const step = gridStep(c, 14);
  const major = step * 5;
  const bounds = visibleBounds(c);
  let minor = "";
  let majorPath = "";
  const maxLines = 400;
  const startX = Math.floor(bounds.minX / step) * step;
  const startY = Math.floor(bounds.minY / step) * step;
  let count = 0;
  for (let x = startX; x <= bounds.maxX && count < maxLines; x += step, count += 1) {
    const sx = toScreen({ x, y: 0 }).x;
    const isMajor = Math.abs(x / major - Math.round(x / major)) < 1e-6;
    const segment = `M${sx.toFixed(1)} 0V${c.height}`;
    if (isMajor) majorPath += segment;
    else minor += segment;
  }
  count = 0;
  for (let y = startY; y <= bounds.maxY && count < maxLines; y += step, count += 1) {
    const sy = toScreen({ x: 0, y }).y;
    const isMajor = Math.abs(y / major - Math.round(y / major)) < 1e-6;
    const segment = `M0 ${sy.toFixed(1)}H${c.width}`;
    if (isMajor) majorPath += segment;
    else minor += segment;
  }
  const origin = toScreen({ x: 0, y: 0 });
  return { major: majorPath, minor, origin };
});

// ------------------------------------------------------------ entities

function entityPath(entity: ResolvedSketchEntity): string {
  switch (entity.kind) {
    case "line": {
      // A rounded end draws from its tangent point; the corner arc closes the gap.
      const { end, start } = trimmedLine(entity, scene.value.roundings);
      return `M ${start.x} ${start.y} L ${end.x} ${end.y}`;
    }
    case "arc":
      return arcPath(entity);
    case "bezier":
      return bezierPath(entity);
    case "circle":
      return `M ${entity.center.x + entity.radius} ${entity.center.y} A ${entity.radius} ${entity.radius} 0 1 1 ${entity.center.x - entity.radius} ${entity.center.y} A ${entity.radius} ${entity.radius} 0 1 1 ${entity.center.x + entity.radius} ${entity.center.y}`;
    case "ellipse":
      return `M ${entity.center.x + entity.radiusX} ${entity.center.y} A ${entity.radiusX} ${entity.radiusY} 0 1 1 ${entity.center.x - entity.radiusX} ${entity.center.y} A ${entity.radiusX} ${entity.radiusY} 0 1 1 ${entity.center.x + entity.radiusX} ${entity.center.y}`;
  }
}

const drawnEntities = computed(() =>
  scene.value.entities.map((entity) => {
    const state =
      base.value.definition.get(entity.id) ?? scene.value.definition.get(entity.id) ?? "free";
    const classes = [
      "geo",
      entity.construction ? "helper" : state,
      selectedEntities.value.has(entity.id) ? "selected" : "",
      selectedRegionEntities.value.has(entity.id) ? "in-region" : "",
      hoverEntity.value === entity.id || highlight.value.has(entity.id) ? "hover" : "",
      partnerEntities.value.has(entity.id) ? "partner" : "",
      studio.symmetryAxis.value === entity.id ? "axis" : "",
      danger.value.has(entity.id) ? "danger" : "",
    ];
    const halo = selectedEntities.value.has(entity.id)
      ? "selected"
      : hoverEntity.value === entity.id || highlight.value.has(entity.id)
        ? "hover"
        : "";
    return { classes: classes.join(" "), d: entityPath(entity), entity, halo };
  }),
);

/**
 * Rounded corners: the arc between the two tangent points. The corner belongs
 * to its point, so it selects and highlights with it.
 */
const drawnCorners = computed(() =>
  [...scene.value.roundings.values()].map((rounding) => {
    const [[firstLine, from], [, to]] = rounding.tangents;
    const vertex = rounding.vertex;
    const turn = (vertex.x - from.x) * (to.y - vertex.y) - (vertex.y - from.y) * (to.x - vertex.x);
    const r = rounding.radius;
    const selected = selectedPoints.value.has(rounding.pointId);
    const hover =
      hoverPoint.value === rounding.pointId ||
      studio.emphasisPoints.value.includes(rounding.pointId);
    const state = base.value.definition.get(firstLine) ?? "free";
    return {
      classes: ["geo", state, selected ? "selected" : "", hover ? "hover" : ""].join(" "),
      d: `M ${from.x} ${from.y} A ${r} ${r} 0 0 ${turn > 0 ? 1 : 0} ${to.x} ${to.y}`,
      halo: selected ? "selected" : hover ? "hover" : "",
      id: rounding.pointId,
      // The sharp corner the rounding replaces, shown while the corner is in focus.
      sharp:
        selected || hover
          ? `M ${from.x} ${from.y} L ${vertex.x} ${vertex.y} L ${to.x} ${to.y}`
          : null,
    };
  }),
);

/** Bézier handles of curves in focus: lines from each end to its control point. */
const curveHandles = computed(() => {
  if (preview.value) return [];
  return scene.value.entities.flatMap((entity) => {
    if (entity.kind !== "bezier") return [];
    const inFocus =
      focusEntities.value.has(entity.id) ||
      regionEntities.value.has(entity.id) ||
      selectedRegionEntities.value.has(entity.id) ||
      [entity.startPointId, entity.endPointId, entity.control1PointId, entity.control2PointId].some(
        (pointId) => selectedPoints.value.has(pointId) || hoverPoint.value === pointId,
      );
    if (!inFocus) return [];
    return [
      { a: entity.start, b: entity.control1, id: `${entity.id}-1` },
      { a: entity.end, b: entity.control2, id: `${entity.id}-2` },
    ];
  });
});

const helperExtensions = computed(() => {
  const bounds = visibleBounds(camera.value);
  return scene.value.entities.flatMap((entity) => {
    if (entity.kind !== "line" || !entity.construction || !entity.infinite) return [];
    const clipped = clipInfiniteLine(entity.start, entity.end, bounds);
    if (!clipped) return [];
    return [{ a: clipped[0], b: clipped[1], id: entity.id }];
  });
});

const fills = computed(() =>
  scene.value.regions.map((region) => ({
    d: region.d,
    fillRule: region.fillRule,
    id: region.id,
    hover: hoverRegion.value === region.id,
    /** The shape's own colour; `currentColor` follows the page ink instead. */
    paint: typeof region.fill === "string" && region.fill !== "currentColor" ? region.fill : null,
    gradient:
      typeof region.fill === "string"
        ? null
        : {
            ...linearGradientVector(region.fill.angle),
            id: `fill-${region.id}`,
            stops: region.fill.stops,
          },
    selected: studio.selectedRegion.value === region.id,
  })),
);

/** Strokes along paths: faint while building, exact in preview, like fills. */
const strokes = computed(() =>
  scene.value.strokes.map(({ path, stroke }) => ({
    cap: stroke.cap,
    d: path.d,
    id: stroke.id,
    join: stroke.join,
    paint:
      typeof stroke.paint === "string" && stroke.paint !== "currentColor" ? stroke.paint : null,
    selected: path.entityIds.some((id) => selectedEntities.value.has(id)),
    width: stroke.width,
  })),
);

// ------------------------------------------------------------ points

const drawnPoints = computed(() => {
  if (preview.value) return [];
  const result: { id: PointId; at: ScreenPoint; classes: string; locked: boolean }[] = [];
  const freedom = base.value.freedom;
  // Calm by default: points show where they help (focus, selection, snapping while drawing).
  const drawing = toolId.value !== "select" && studio.tool.value.snaps();
  for (const [pointId, list] of scene.value.incidences) {
    const point = scene.value.points.get(pointId);
    if (!point) continue;
    const isCenter = list.every((entry) => entry.node === "center");
    const emphasized =
      selectedPoints.value.has(pointId) ||
      hoverPoint.value === pointId ||
      !!overlay.value.highlightPoints?.includes(pointId);
    const focused = list.some((entry) => focusEntities.value.has(entry.entityId));
    const locked = base.value.lockedPointIds.has(pointId);
    if (!emphasized && !focused && !locked && !(drawing && !isCenter)) continue;
    const onHelper = list.every(
      (entry) => scene.value.entityById.get(entry.entityId)?.construction,
    );
    const free =
      freedom.status === "solved" ? (freedom.points.get(pointId)?.freeAxes ?? 2) > 0 : true;
    const classes = [
      "pt",
      isCenter ? "center" : "",
      onHelper ? "helper" : free ? "free" : "defined",
      selectedPoints.value.has(pointId) ? "selected" : "",
      hoverPoint.value === pointId || overlay.value.highlightPoints?.includes(pointId)
        ? "hover"
        : "",
      !emphasized && !focused && !locked ? "quiet" : "",
    ];
    result.push({
      at: toScreen(point),
      classes: classes.join(" "),
      id: pointId,
      locked,
    });
  }
  return result;
});

// Freedom arrows teach what is still free on the hovered or selected geometry.
const freedomArrows = computed(() => {
  if (preview.value) return [];
  const freedom = base.value.freedom;
  // Sliding the whole mark is not freedom a designer needs to see.
  if (freedom.status !== "solved" || base.value.positionOnly) return [];
  const focus = new Set<EntityId>(selectedEntities.value);
  if (hoverEntity.value) focus.add(hoverEntity.value);
  const pointIds = new Set<PointId>(selectedPoints.value);
  if (hoverPoint.value) pointIds.add(hoverPoint.value);
  for (const [pointId, list] of base.value.incidences) {
    if (list.some((entry) => focus.has(entry.entityId))) pointIds.add(pointId);
  }
  const arrows: { d: string }[] = [];
  for (const pointId of pointIds) {
    const info = freedom.points.get(pointId);
    const point = base.value.points.get(pointId);
    if (!info || !point || info.freeAxes === 0) continue;
    const at = toScreen(point);
    const directions =
      info.freeAxes === 1 && info.direction
        ? [info.direction]
        : [
            { x: 1, y: 0 },
            { x: 0, y: 1 },
          ];
    for (const direction of directions) {
      for (const sign of [1, -1]) {
        const u = scale(direction, sign);
        const tip = add(at, scale(u, 17));
        const tail = add(at, scale(u, 7));
        const left = add(tip, add(scale(u, -4.5), scale({ x: -u.y, y: u.x }, 3.2)));
        const right = add(tip, add(scale(u, -4.5), scale({ x: u.y, y: -u.x }, 3.2)));
        arrows.push({
          d: `M${tail.x} ${tail.y}L${tip.x} ${tip.y}M${left.x} ${left.y}L${tip.x} ${tip.y}L${right.x} ${right.y}`,
        });
      }
    }
  }
  return arrows;
});

// ------------------------------------------------------------ relation glyphs

type GlyphDrawable = {
  key: string;
  id: ConstraintId;
  at: ScreenPoint;
  text: string;
  title: string;
  classes: string;
};

const glyphs = computed<GlyphDrawable[]>(() => {
  if (preview.value) return [];
  const focus = new Set<EntityId>(selectedEntities.value);
  if (hoverEntity.value) focus.add(hoverEntity.value);
  const showAll = studio.settings.allRelations;
  const stacks = new Map<EntityId, number>();
  const result: GlyphDrawable[] = [];
  const s = scene.value;
  for (const constraint of s.doc.sketch.constraints) {
    if (s.dimensionByConstraint.has(constraint.id)) continue;
    if (constraint.type === "coincident") continue;
    // Fillets create tangency at every rounded corner; it is implied, so it shows on request only.
    const implied = constraint.type === "tangent" || constraint.type === "smooth";
    if (
      implied &&
      !showAll &&
      !selectedConstraints.value.has(constraint.id) &&
      hoverConstraint.value !== constraint.id
    )
      continue;
    const entityTargets = constraintEntities(constraint);
    if (
      !showAll &&
      !entityTargets.some((id) => focus.has(id)) &&
      !selectedConstraints.value.has(constraint.id)
    )
      continue;
    const anchors =
      constraint.type === "tangent" || constraint.type === "smooth"
        ? [nodeAnchor(constraint)]
        : entityTargets;
    for (const anchor of anchors) {
      if (!anchor) continue;
      if (typeof anchor === "string") {
        const entity = s.entityById.get(anchor);
        if (!entity) continue;
        const index = stacks.get(anchor) ?? 0;
        stacks.set(anchor, index + 1);
        const mid = toScreen(entityMidpoint(entity));
        const normalWorld = entityNormal(entity);
        const normal = normalize(normalWorld);
        const along = { x: -normal.y, y: normal.x };
        const at = add(add(mid, scale(normal, 15)), scale(along, index * 21 - 0));
        result.push(glyphFor(constraint, `${constraint.id}:${anchor}`, at, anchor));
      } else {
        result.push(
          glyphFor(constraint, `${constraint.id}:node`, add(toScreen(anchor), { x: 13, y: -13 })),
        );
      }
    }
  }
  return result;
});

function glyphFor(
  constraint: SketchConstraint,
  key: string,
  at: ScreenPoint,
  from?: EntityId,
): GlyphDrawable {
  const classes = [
    "glyph-g",
    hoverConstraint.value === constraint.id ? "hover" : "",
    selectedConstraints.value.has(constraint.id) ? "selected" : "",
    base.value.analysis.conflictConstraintIds.includes(constraint.id) ? "conflict" : "",
  ];
  return {
    at,
    classes: classes.join(" "),
    id: constraint.id,
    key,
    text: constraintGlyph(constraint),
    title: describeConstraint(base.value, constraint, from),
  };
}

function constraintEntities(constraint: SketchConstraint): EntityId[] {
  const ids: EntityId[] = [];
  for (const target of constraintTargets(constraint)) {
    if (target.kind === "point") continue;
    if (!ids.includes(target.entityId)) ids.push(target.entityId);
  }
  return ids;
}

function nodeAnchor(constraint: SketchConstraint): SketchPoint | null {
  const target = constraintTargets(constraint)[0];
  if (!target || target.kind !== "node") return null;
  const entity = scene.value.entityById.get(target.entityId);
  if (!entity) return null;
  if (entity.kind === "line" || entity.kind === "bezier")
    return target.node === "start" ? entity.start : entity.end;
  if (entity.kind === "arc") return target.node === "arcStart" ? entity.start : entity.end;
  return null;
}

// ------------------------------------------------------------ dimensions

const cornerTools = new Set(["dimension", "fillet"]);

const dimensionItems = computed(() => {
  if (preview.value) return [];
  // Dimensions come in dozens: named ones and ones placed this session always show,
  // the rest with the geometry in focus, while dimensioning, or on request (F9).
  const showCorners = studio.settings.allDimensions || cornerTools.has(toolId.value);
  const placed = studio.placements.value;
  const visible = studio.dimensions.value.filter(
    (drawable) =>
      drawable.named ||
      placed.has(drawable.id) ||
      (drawable.pointIds?.some((pointId) =>
        (base.value.incidences.get(pointId) ?? []).some(
          (entry) =>
            focusEntities.value.has(entry.entityId) || regionEntities.value.has(entry.entityId),
        ),
      ) ??
        false) ||
      showCorners ||
      selectedDimensions.value.has(drawable.id) ||
      hoverDimension.value === drawable.id ||
      studio.editing.value?.dimensionId === drawable.id ||
      (drawable.entityId !== undefined &&
        (focusEntities.value.has(drawable.entityId) ||
          regionEntities.value.has(drawable.entityId))),
  );
  return layoutDimensionLabels(visible).map((drawable) => ({
    ...drawable,
    arrowPaths: drawable.arrows.map((arrow) => arrowPath(arrow.at, arrow.toward)),
    classes: [
      "dimension",
      drawable.driving ? "driving" : "reference",
      selectedDimensions.value.has(drawable.id) ? "selected" : "",
      hoverDimension.value === drawable.id ? "hover" : "",
    ].join(" "),
  }));
});

/**
 * Corner radii on the canvas: "R16", or the name the corner follows. They show
 * with the geometry in focus, while rounding, or on request (F9).
 */
const cornerLabels = computed(() => {
  if (preview.value) return [];
  const all = studio.settings.allDimensions || cornerTools.has(toolId.value);
  const shown: { id: PointId; at: ScreenPoint; text: string; classes: string }[] = [];
  for (const rounding of scene.value.roundings.values()) {
    const spec = scene.value.cornerSpecs.get(rounding.pointId);
    if (!spec) continue;
    const pointId = rounding.pointId;
    const selected = selectedPoints.value.has(pointId);
    const hover = hoverPoint.value === pointId || studio.emphasisPoints.value.includes(pointId);
    const lines = rounding.tangents.map(([entityId]) => entityId);
    const inFocus = lines.some(
      (entityId) => focusEntities.value.has(entityId) || regionEntities.value.has(entityId),
    );
    if (!all && !selected && !hover && !inFocus) continue;
    const outward = normalize(sub(rounding.vertex, rounding.center));
    const mid = add(rounding.center, scale(outward, rounding.radius));
    const direction = { x: outward.x, y: outward.y };
    const at = add(toScreen(mid), scale(direction, 16));
    shown.push({
      at,
      classes: ["dimension", "driving", selected ? "selected" : "", hover ? "hover" : ""].join(" "),
      id: pointId,
      text: spec.expression?.trim() ?? `R${formatNumber(spec.radius, 2)}`,
    });
  }
  return shown;
});

function arrowPath(at: ScreenPoint, toward: ScreenPoint) {
  const u = normalize(sub(toward, at));
  const n = { x: -u.y, y: u.x };
  const a = add(add(at, scale(u, 7)), scale(n, 2.6));
  const b = add(add(at, scale(u, 7)), scale(n, -2.6));
  return `M${a.x} ${a.y}L${at.x} ${at.y}L${b.x} ${b.y}`;
}

// ------------------------------------------------------------ overlay

function screenLine(a: SketchPoint, b: SketchPoint, infinite?: boolean) {
  if (infinite) {
    const clipped = clipInfiniteLine(a, b, visibleBounds(camera.value));
    if (clipped) return { a: toScreen(clipped[0]), b: toScreen(clipped[1]) };
  }
  return { a: toScreen(a), b: toScreen(b) };
}

const overlayLines = computed(() =>
  (overlay.value.lines ?? []).map((line) => ({
    ...screenLine(line.a, line.b, false),
    ext: line.infinite ? screenLine(line.a, line.b, true) : null,
    style: line.style,
  })),
);
const overlayCircles = computed(() =>
  (overlay.value.circles ?? []).map((circle) => ({
    at: toScreen(circle.center),
    r: circle.radius * camera.value.scale,
    style: circle.style,
  })),
);
const overlayMarkers = computed(() =>
  (overlay.value.markers ?? []).map((marker) => ({ at: toScreen(marker.at), style: marker.style })),
);
const overlayLabels = computed(() =>
  (overlay.value.labels ?? []).map((label) => ({ at: toScreen(label.at), text: label.text })),
);

const snapView = computed(() => {
  const snap = studio.snap.value;
  if (!snap || preview.value) return null;
  const at = toScreen(snap.point);
  const bounds = { maxX: camera.value.width, maxY: camera.value.height, minX: 0, minY: 0 };
  const guides = snap.guides.flatMap((guide) => {
    const from = toScreen(guide.from);
    const to = toScreen(guide.to);
    const clipped = clipInfiniteLine(from, to, bounds);
    return clipped ? [{ a: clipped[0], b: clipped[1], from }] : [];
  });
  return { at, guides, kind: snap.kind, label: snap.label };
});

const trackedMarkers = computed(() =>
  studio.settings.tracking && studio.tool.value.snaps() ? studio.tracked.value.map(toScreen) : [],
);

function styleClass(style: OverlayStyle) {
  return `ov-${style}`;
}

// ------------------------------------------------------------ HUD

const pointerScreen = computed(() => studio.pointer.value?.screen ?? null);
const fields = computed(() => studio.fields.value);

watch(
  () => studio.tool.value,
  () => {
    hudText.value = {};
  },
);

const hudStyle = computed(() => {
  // Keyboard-first: without a pointer the fields still show, centered, so typing works.
  const at = pointerScreen.value ?? { x: camera.value.width / 2 - 100, y: camera.value.height / 2 };
  const x = Math.min(at.x + 18, camera.value.width - 220);
  const y = Math.min(at.y + 20, camera.value.height - 40);
  return { left: `${x}px`, top: `${y}px` };
});

function hudInput(key: string, event: Event) {
  const text = (event.target as HTMLInputElement).value;
  hudText.value = { ...hudText.value, [key]: text };
  const value = text.trim() === "" ? null : Number(text);
  studio.tool.value.setField(key, value !== null && Number.isFinite(value) ? value : null);
  studio.bumpTool();
}

function hudInput_(key: string) {
  return host.value?.querySelector<HTMLInputElement>(`.hud input[data-key="${key}"]`) ?? null;
}

function hudKey(index: number, event: KeyboardEvent) {
  if (event.key === "Tab") {
    event.preventDefault();
    const list = fields.value;
    const nextField = list[(index + (event.shiftKey ? -1 : 1) + list.length) % list.length];
    const next = nextField ? hudInput_(nextField.key) : null;
    next?.focus({ preventScroll: true });
    next?.select();
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    const handled = studio.tool.value.commit();
    hudText.value = {};
    (event.target as HTMLInputElement).blur();
    if (!handled) studio.say("Type a value first, or click to place", "info");
    studio.bumpTool();
    return;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    hudText.value = {};
    for (const field of fields.value) studio.tool.value.setField(field.key, null);
    (event.target as HTMLInputElement).blur();
    studio.bumpTool();
  }
  event.stopPropagation();
}

/** Typing a number on the canvas starts the first heads-up field with that character. */
function focusHud(initial: string) {
  const firstField = fields.value[0];
  if (!firstField) return false;
  hudText.value = { ...hudText.value, [firstField.key]: initial };
  const value = Number(initial);
  studio.tool.value.setField(
    firstField.key,
    Number.isFinite(value) && initial.trim() !== "" && initial !== "-" && initial !== "."
      ? value
      : null,
  );
  studio.bumpTool();
  void nextTick(() => {
    const input = hudInput_(firstField.key);
    if (!input) return;
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  });
  return true;
}

// ------------------------------------------------------------ dimension editor

const editor = computed(() => {
  const current = studio.editing.value;
  if (!current) return null;
  const drawable = studio.dimensions.value.find(
    (candidate) => candidate.id === current.dimensionId,
  );
  if (!drawable) return null;
  return { at: drawable.textAt, id: current.dimensionId };
});

watch(
  () => studio.editing.value?.dimensionId,
  async (id) => {
    if (!id) return;
    await nextTick();
    // Focus after the placing click's own default focus handling.
    setTimeout(() => {
      editInput.value?.focus({ preventScroll: true });
      editInput.value?.select();
    }, 0);
  },
);

function editKey(event: KeyboardEvent) {
  event.stopPropagation();
  if (event.key === "Enter") {
    event.preventDefault();
    studio.commitDimensionEdit();
  } else if (event.key === "Escape") {
    event.preventDefault();
    studio.editing.value = null;
  }
}

function editInputChange(event: Event) {
  const current = studio.editing.value;
  if (current)
    studio.editing.value = { ...current, text: (event.target as HTMLInputElement).value };
}

// ------------------------------------------------------------ events

function localPoint(event: MouseEvent): ScreenPoint {
  const rect = host.value!.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function domHit(event: Event): Hit | null {
  const target = event.target as Element | null;
  const dimension = target?.closest?.("[data-dimension-id]");
  if (dimension)
    return {
      dimensionId: dimension.getAttribute("data-dimension-id") as DimensionId,
      kind: "dimension",
    };
  const region = target?.closest?.("[data-region-id]");
  if (region)
    return { kind: "region", regionId: region.getAttribute("data-region-id") as RegionId };
  return null;
}

// ------------------------------------------------------------ right-click menu

const contextMenu = shallowRef<{
  x: number;
  y: number;
  items: { id: string; label: string; key?: string; hint: string }[];
} | null>(null);

/** Right-click: what is under the pointer becomes the selection, then its actions show. */
function onContextMenu(event: MouseEvent) {
  if (studio.tool.value.id !== "select") studio.setTool("select");
  const hit = studio.hover.value;
  if (hit?.kind === "entity") {
    const selected = studio.selection.value.some(
      (ref) => ref.kind === "entity" && ref.entityId === hit.entityId,
    );
    if (!selected) studio.host.select([{ entityId: hit.entityId, kind: "entity" }]);
  } else if (hit?.kind === "point") {
    const selected = studio.selection.value.some(
      (ref) => ref.kind === "point" && ref.pointId === hit.pointId,
    );
    if (!selected) studio.host.select([{ kind: "point", pointId: hit.pointId }]);
  } else if (hit?.kind === "region") studio.host.selectRegion(hit.regionId);
  const items = contextOperations(studio).map((operation) => ({
    hint: operation.help,
    id: operation.id,
    label: operation.contextLabel?.(studio) ?? operation.label,
    ...(operation.key ? { key: shortcutLabel(operation.key) } : {}),
  }));
  contextMenu.value = { items, x: event.clientX, y: event.clientY };
}

function pickContext(id: string) {
  contextMenu.value = null;
  const operation = operationById(id);
  if (operation) runOperation(studio, operation);
  host.value?.focus({ preventScroll: true });
}

function onPointerDown(event: PointerEvent) {
  host.value?.focus({ preventScroll: true });
  if (event.button === 1 || (event.button === 0 && spaceHeld.value)) {
    panning.value = { x: event.clientX, y: event.clientY };
    host.value?.setPointerCapture(event.pointerId);
    event.preventDefault();
    return;
  }
  if (event.button !== 0) return;
  const target = event.target as Element | null;
  const glyph = target?.closest?.("[data-constraint-id]");
  if (glyph) {
    const constraintId = glyph.getAttribute("data-constraint-id") as ConstraintId;
    studio.host.select([{ constraintId, kind: "constraint" }]);
    return;
  }
  const cornerLabel = target?.closest?.("[data-corner-id]");
  const cornerId = cornerLabel?.getAttribute("data-corner-id");
  const corner = cornerId
    ? [...scene.value.roundings.values()].find((rounding) => rounding.pointId === cornerId)
    : undefined;
  if (corner) {
    studio.host.select([{ kind: "point", pointId: corner.pointId }]);
    return;
  }
  host.value?.setPointerCapture(event.pointerId);
  studio.pointerDown(localPoint(event), event, domHit(event));
}

function onPointerMove(event: PointerEvent) {
  if (panning.value) {
    studio.pan(event.clientX - panning.value.x, event.clientY - panning.value.y);
    panning.value = { x: event.clientX, y: event.clientY };
    return;
  }
  const target = event.target as Element | null;
  const glyph = target?.closest?.("[data-constraint-id]");
  hoverConstraint.value = glyph ? (glyph.getAttribute("data-constraint-id") as ConstraintId) : null;
  studio.pointerMove(localPoint(event), event, domHit(event));
}

function onPointerUp(event: PointerEvent) {
  if (panning.value) {
    panning.value = null;
    return;
  }
  if (event.button !== 0) return;
  studio.pointerUp(localPoint(event), event, domHit(event));
}

function onDoubleClick(event: MouseEvent) {
  const hit = domHit(event);
  if (hit?.kind === "dimension") studio.host.editDimension(hit.dimensionId);
}

function onWheel(event: WheelEvent) {
  event.preventDefault();
  const at = localPoint(event);
  const mouseWheel =
    event.deltaMode === 1 ||
    (event.deltaX === 0 && Math.abs(event.deltaY) >= 40 && Number.isInteger(event.deltaY));
  if (event.ctrlKey || event.metaKey || mouseWheel) {
    const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0022));
    studio.zoom(at, factor);
  } else {
    studio.pan(-event.deltaX, -event.deltaY);
  }
}

function onKeyDown(event: KeyboardEvent) {
  if (event.code === "Space" && !event.repeat) spaceHeld.value = true;
}
function onKeyUp(event: KeyboardEvent) {
  if (event.code === "Space") spaceHeld.value = false;
}

/**
 * An SVG dropped or pasted on the canvas (a file or SVG code from Figma or Illustrator) becomes
 * shapes you can edit; a raster image becomes the reference to trace, as in Figma.
 */
function takeFiles(files: FileList | undefined) {
  const file = [...(files ?? [])].find((candidate) => candidate.type.startsWith("image/"));
  if (!file) return false;
  if (file.type === "image/svg+xml")
    void file.text().then((text) => studio.importSvg(text, file.name));
  else void studio.loadReferenceFile(file);
  return true;
}

function onDrop(event: DragEvent) {
  if (takeFiles(event.dataTransfer?.files)) event.preventDefault();
}

function onPaste(event: ClipboardEvent) {
  const target = event.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
  if (takeFiles(event.clipboardData?.files)) event.preventDefault();
  else {
    const text = event.clipboardData?.getData("text/plain").trim() ?? "";
    // The agent copies its pairing details to the clipboard; pasting them pairs it.
    if (/^\{[\s\S]*"credential"[\s\S]*\}$/.test(text)) {
      event.preventDefault();
      void studio.agentBridge.connect(text);
      return;
    }
    if (!/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text)) return;
    event.preventDefault();
    studio.importSvg(text, "pasted.svg");
  }
}

let observer: ResizeObserver | null = null;
onMounted(() => {
  let fitted = false;
  observer = new ResizeObserver(([entry]) => {
    if (!entry) return;
    studio.resize(entry.contentRect.width, entry.contentRect.height);
    // The saved mark opens in view, whatever the camera was before the reload.
    if (!fitted && entry.contentRect.width > 0) {
      fitted = true;
      studio.fit();
    }
  });
  if (host.value) observer.observe(host.value);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("paste", onPaste);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  window.removeEventListener("keydown", onKeyDown);
  window.removeEventListener("keyup", onKeyUp);
  window.removeEventListener("paste", onPaste);
});

const cursor = computed(() =>
  panning.value || spaceHeld.value ? "grab" : studio.tool.value.cursor(),
);
const isEmpty = computed(
  () => base.value.entities.length === 0 && studio.tool.value.id === "select",
);

defineExpose({ focusHud });
</script>

<template>
  <div
    ref="host"
    class="stage"
    :class="{ preview, 'preview-dark': preview && studio.settings.previewBackground === 'dark' }"
    tabindex="0"
    aria-label="Drawing canvas"
    :style="{ cursor }"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointerleave="studio.pointerLeave()"
    @dblclick="onDoubleClick"
    @wheel="onWheel"
    @dragover.prevent
    @drop="onDrop"
    @contextmenu.prevent="onContextMenu"
  >
    <svg class="surface" :width="camera.width" :height="camera.height">
      <defs>
        <!--
          Recolors the reference in one hue, so it never reads as part of the mark.
          Darker paint tints more strongly, so white detail inside a shape (a cut-out,
          a highlight) stays visible as a lighter area: strength = 1.25 − luminance.
        -->
        <filter id="reference-tint" class="reference-tint" color-interpolation-filters="sRGB">
          <feColorMatrix
            type="matrix"
            values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -0.2126 -0.7152 -0.0722 1.25 0"
            result="ink"
          />
          <feFlood flood-color="currentColor" />
          <feComposite in2="ink" operator="in" />
        </filter>
        <linearGradient
          v-for="fill in fills.filter((candidate) => candidate.gradient)"
          :id="fill.gradient!.id"
          :key="fill.gradient!.id"
          :x1="fill.gradient!.x1"
          :y1="fill.gradient!.y1"
          :x2="fill.gradient!.x2"
          :y2="fill.gradient!.y2"
        >
          <stop
            v-for="(stop, index) in fill.gradient!.stops"
            :key="index"
            :offset="stop.offset"
            :stop-color="stop.color"
          />
        </linearGradient>
      </defs>
      <g v-if="!preview" class="grid">
        <path :d="grid.minor" class="grid-minor" />
        <path :d="grid.major" class="grid-major" />
        <line :x1="grid.origin.x" y1="0" :x2="grid.origin.x" :y2="camera.height" class="axis" />
        <line x1="0" :y1="grid.origin.y" :x2="camera.width" :y2="grid.origin.y" class="axis" />
        <circle :cx="grid.origin.x" :cy="grid.origin.y" r="3.5" class="origin" />
      </g>

      <g :transform="worldTransform">
        <image
          v-if="studio.reference.value && (!preview || studio.reference.value.compare)"
          :href="studio.reference.value.src"
          :x="studio.reference.value.x"
          :y="studio.reference.value.y"
          :width="studio.reference.value.width"
          :height="studio.reference.value.height"
          :opacity="preview ? 0.45 : studio.reference.value.opacity"
          preserveAspectRatio="none"
          :filter="studio.reference.value.originalColors ? undefined : 'url(#reference-tint)'"
          class="reference"
          :class="{ compare: preview }"
        />
        <path
          v-for="fill in fills"
          :key="fill.id"
          :d="fill.d"
          :fill-rule="fill.fillRule"
          class="fill"
          :class="{
            selected: fill.selected,
            hover: fill.hover,
            painted: fill.paint,
            gradient: fill.gradient,
          }"
          :style="
            fill.paint
              ? { '--paint': fill.paint }
              : fill.gradient
                ? { fill: `url(#${fill.gradient.id})` }
                : undefined
          "
          :data-region-id="fill.id"
        />
        <path
          v-for="stroke in strokes"
          :key="stroke.id"
          :d="stroke.d"
          class="stroke-paint"
          :class="{ selected: stroke.selected, painted: stroke.paint }"
          :stroke-width="stroke.width"
          :stroke-linecap="stroke.cap"
          :stroke-linejoin="stroke.join"
          :style="stroke.paint ? { '--paint': stroke.paint } : undefined"
        />
        <template v-if="!preview">
          <line
            v-for="ext in helperExtensions"
            :key="`ext-${ext.id}`"
            :x1="ext.a.x"
            :y1="ext.a.y"
            :x2="ext.b.x"
            :y2="ext.b.y"
            class="helper-ext"
            vector-effect="non-scaling-stroke"
          />
          <path
            v-for="item in drawnEntities.filter((candidate) => candidate.halo)"
            :key="`halo-${item.entity.id}`"
            :d="item.d"
            class="halo"
            :class="item.halo"
            vector-effect="non-scaling-stroke"
          />
          <line
            v-for="handle in curveHandles"
            :key="`handle-${handle.id}`"
            :x1="handle.a.x"
            :y1="handle.a.y"
            :x2="handle.b.x"
            :y2="handle.b.y"
            class="curve-handle"
            vector-effect="non-scaling-stroke"
          />
          <path
            v-for="item in drawnCorners.filter((candidate) => candidate.halo)"
            :key="`corner-halo-${item.id}`"
            :d="item.d"
            class="halo"
            :class="item.halo"
            vector-effect="non-scaling-stroke"
          />
          <path
            v-for="item in drawnCorners.filter((candidate) => candidate.sharp)"
            :key="`sharp-${item.id}`"
            :d="item.sharp!"
            class="virtual-sharp"
            vector-effect="non-scaling-stroke"
          />
          <path
            v-for="item in drawnEntities"
            :key="item.entity.id"
            :d="item.d"
            :class="item.classes"
            vector-effect="non-scaling-stroke"
          />
          <path
            v-for="item in drawnCorners"
            :key="`corner-${item.id}`"
            :d="item.d"
            :class="item.classes"
            vector-effect="non-scaling-stroke"
          />
        </template>
        <path
          v-for="(path, index) in overlay.paths ?? []"
          :key="`op-${index}`"
          :d="path.d"
          :class="[styleClass(path.style), path.fill ? 'ov-fill' : '']"
          fill-rule="evenodd"
          vector-effect="non-scaling-stroke"
        />
      </g>

      <template v-if="!preview">
        <line
          v-for="(line, index) in overlayLines"
          :key="`ol-${index}`"
          :x1="line.a.x"
          :y1="line.a.y"
          :x2="line.b.x"
          :y2="line.b.y"
          :class="styleClass(line.style)"
        />
        <line
          v-for="(line, index) in overlayLines.filter((candidate) => candidate.ext)"
          :key="`ole-${index}`"
          :x1="line.ext!.a.x"
          :y1="line.ext!.a.y"
          :x2="line.ext!.b.x"
          :y2="line.ext!.b.y"
          class="helper-ext"
        />
        <circle
          v-for="(circle, index) in overlayCircles"
          :key="`oc-${index}`"
          :cx="circle.at.x"
          :cy="circle.at.y"
          :r="circle.r"
          :class="styleClass(circle.style)"
        />

        <g class="dimensions">
          <g v-for="item in dimensionItems" :key="item.id" :class="item.classes">
            <line
              v-for="(ext, index) in item.extensions"
              :key="`e${index}`"
              :x1="ext[0].x"
              :y1="ext[0].y"
              :x2="ext[1].x"
              :y2="ext[1].y"
              class="dim-ext"
            />
            <line
              v-for="(seg, index) in item.segments"
              :key="`s${index}`"
              :x1="seg[0].x"
              :y1="seg[0].y"
              :x2="seg[1].x"
              :y2="seg[1].y"
              class="dim-line"
            />
            <path v-if="item.arcPath" :d="item.arcPath" class="dim-line" fill="none" />
            <path
              v-for="(arrow, index) in item.arrowPaths"
              :key="`a${index}`"
              :d="arrow"
              class="dim-arrow"
            />
            <g
              v-if="editor?.id !== item.id"
              :transform="`translate(${item.textAt.x} ${item.textAt.y})`"
              class="dim-label"
              :data-dimension-id="item.id"
            >
              <rect
                :x="-(item.text.length * 3.6 + 6)"
                y="-9"
                :width="item.text.length * 7.2 + 12"
                height="18"
                rx="5"
              />
              <text text-anchor="middle" dominant-baseline="central">{{ item.text }}</text>
              <title>{{ item.name }} — double-click to edit</title>
            </g>
          </g>
        </g>

        <g v-for="label in cornerLabels" :key="`corner-label-${label.id}`" :class="label.classes">
          <g
            :transform="`translate(${label.at.x} ${label.at.y})`"
            class="dim-label"
            :data-corner-id="label.id"
          >
            <rect
              :x="-(label.text.length * 3.6 + 6)"
              y="-9"
              :width="label.text.length * 7.2 + 12"
              height="18"
              rx="5"
            />
            <text text-anchor="middle" dominant-baseline="central">{{ label.text }}</text>
            <title>Corner radius — click to select the corner</title>
          </g>
        </g>

        <g class="points">
          <template v-for="point in drawnPoints" :key="point.id">
            <circle
              :cx="point.at.x"
              :cy="point.at.y"
              :r="
                point.classes.includes('hover') || point.classes.includes('selected')
                  ? 4.6
                  : point.classes.includes('quiet')
                    ? 2.2
                    : 3
              "
              :class="point.classes"
            />
            <text v-if="point.locked" :x="point.at.x + 6" :y="point.at.y + 12" class="lock">
              ⚓
            </text>
          </template>
        </g>

        <g class="freedom">
          <path v-for="(arrow, index) in freedomArrows" :key="index" :d="arrow.d" />
        </g>

        <g class="glyphs">
          <g
            v-for="glyph in glyphs"
            :key="glyph.key"
            :class="glyph.classes"
            :transform="`translate(${glyph.at.x} ${glyph.at.y})`"
            :data-constraint-id="glyph.id"
          >
            <rect x="-9" y="-9" width="18" height="18" rx="5" />
            <text text-anchor="middle" dominant-baseline="central">{{ glyph.text }}</text>
            <title>{{ glyph.title }}</title>
          </g>
        </g>

        <g class="overlay-top">
          <circle
            v-for="(marker, index) in overlayMarkers"
            :key="`m-${index}`"
            :cx="marker.at.x"
            :cy="marker.at.y"
            r="3.5"
            :class="['marker', styleClass(marker.style)]"
          />
          <path
            v-for="(point, index) in trackedMarkers"
            :key="`t-${index}`"
            :d="`M${point.x - 4} ${point.y}h8M${point.x} ${point.y - 4}v8`"
            class="tracked"
          />
          <template v-if="snapView">
            <line
              v-for="(guide, index) in snapView.guides"
              :key="`g-${index}`"
              :x1="guide.a.x"
              :y1="guide.a.y"
              :x2="guide.b.x"
              :y2="guide.b.y"
              class="tracking"
            />
            <g
              :transform="`translate(${snapView.at.x} ${snapView.at.y})`"
              class="snap"
              :class="`snap-${snapView.kind}`"
            >
              <rect v-if="snapView.kind === 'endpoint'" x="-5" y="-5" width="10" height="10" />
              <circle v-else-if="snapView.kind === 'center'" r="5.5" />
              <path
                v-else-if="snapView.kind === 'origin'"
                d="M-7 0H7M0 -7V7M5 0A5 5 0 1 1 -5 0A5 5 0 1 1 5 0"
              />
              <path v-else-if="snapView.kind === 'midpoint'" d="M0 -6L6 4.5H-6Z" />
              <path v-else-if="snapView.kind === 'intersection'" d="M-5 -5L5 5M5 -5L-5 5" />
              <path v-else-if="snapView.kind === 'quadrant'" d="M0 -6L6 0L0 6L-6 0Z" />
              <path
                v-else-if="snapView.kind !== 'free' && snapView.kind !== 'grid'"
                d="M-4 0H4M0 -4V4"
              />
            </g>
          </template>
        </g>
      </template>
    </svg>

    <div
      v-if="snapView?.label"
      class="snap-label"
      :style="{ left: `${snapView.at.x + 12}px`, top: `${snapView.at.y - 26}px` }"
    >
      {{ snapView.label }}
    </div>

    <div
      v-for="(label, index) in overlayLabels"
      :key="`lbl-${index}`"
      class="tool-label"
      :style="{ left: `${label.at.x + 14}px`, top: `${label.at.y + 14}px` }"
    >
      {{ label.text }}
    </div>

    <div v-if="fields.length > 0 && !preview" class="hud" :style="hudStyle">
      <label
        v-for="(field, index) in fields"
        :key="field.key"
        class="hud-field"
        :class="{ locked: field.locked }"
      >
        <span>{{ field.label }}</span>
        <input
          :data-key="field.key"
          class="mono"
          inputmode="decimal"
          :value="hudText[field.key] ?? ''"
          :placeholder="field.value === null ? '' : `${field.value}${field.unit}`"
          @input="hudInput(field.key, $event)"
          @keydown="hudKey(index, $event)"
          @pointerdown.stop
        />
      </label>
    </div>

    <div
      v-if="editor"
      class="dim-editor"
      :style="{ left: `${editor.at.x}px`, top: `${editor.at.y}px` }"
      @pointerdown.stop
    >
      <span class="dim-name mono">{{ editor.id }} =</span>
      <input
        ref="editInput"
        class="mono"
        :value="studio.editing.value?.text"
        aria-label="Dimension value or formula"
        @input="editInputChange"
        @keydown="editKey"
        @blur="studio.commitDimensionEdit()"
      />
    </div>

    <StudioCheck v-if="preview && !studio.settings.present" :studio="studio" />

    <div v-if="preview && studio.reference.value?.compare" class="legend">
      <span><i class="swatch reference-only" />Only in the reference</span>
      <span><i class="swatch mark-only" />Only in your mark</span>
    </div>

    <!-- Out of the way once a reference is there to trace. -->
    <StudioStart v-if="isEmpty && !preview && !studio.reference.value" :studio="studio" />
    <StudioContextMenu
      v-if="contextMenu"
      :x="contextMenu.x"
      :y="contextMenu.y"
      :items="contextMenu.items"
      @pick="pickContext"
      @close="contextMenu = null"
    />
  </div>
</template>

<style scoped>
.stage {
  position: relative;
  /* clip, not hidden: focusing an input near the edge must never scroll the canvas. */
  overflow: clip;
  background: var(--canvas);
  outline: none;
  touch-action: none;
  user-select: none;
}

.stage.preview {
  background: oklch(0.995 0 0);
}
.stage.preview-dark {
  background: oklch(0.12 0 0);
}

.surface {
  position: absolute;
  inset: 0;
  display: block;
}

.grid-minor {
  stroke: var(--grid-minor);
  stroke-width: 1;
}
.grid-major {
  stroke: var(--grid-major);
  stroke-width: 1;
}
.axis {
  stroke: var(--axis);
  stroke-width: 1;
}
.origin {
  fill: var(--canvas);
  stroke: var(--text-3);
  stroke-width: 1.2;
}

.fill {
  fill: var(--fill-tint);
  stroke: none;
}
.reference {
  pointer-events: none;
}
.reference-tint {
  color: var(--reference);
}
/* Comparing: the reference shows through the mark, so any mismatch reads at once. */
.stage.preview .reference ~ .fill {
  opacity: 0.72;
}

.fill.hover {
  fill: var(--fill-hover);
}
.fill.selected {
  fill: var(--select-soft);
}
.stage.preview .fill {
  fill: oklch(0.12 0 0);
}
.stage.preview-dark .fill {
  fill: oklch(0.98 0 0);
}
/* A coloured shape shows its colour: faint while building, exact in preview. */
.fill.painted {
  fill: color-mix(in oklch, var(--paint) 28%, transparent);
}
.fill.painted.hover {
  fill: color-mix(in oklch, var(--paint) 40%, transparent);
}
.fill.painted.selected {
  fill: color-mix(in oklch, var(--paint) 36%, transparent);
}
.stage.preview .fill.painted {
  fill: var(--paint);
}
.fill.gradient {
  opacity: 0.32;
}
.stroke-paint {
  fill: none;
  stroke: var(--fill-tint);
  pointer-events: none;
}
.stroke-paint.painted {
  stroke: color-mix(in oklch, var(--paint) 28%, transparent);
}
.stroke-paint.selected {
  stroke: var(--select-soft);
}
.stage.preview .stroke-paint {
  stroke: oklch(0.12 0 0);
}
.stage.preview-dark .stroke-paint {
  stroke: oklch(0.98 0 0);
}
.stage.preview .stroke-paint.painted {
  stroke: var(--paint);
}
.fill.gradient.hover,
.fill.gradient.selected {
  opacity: 0.45;
}
.stage.preview .fill.gradient {
  opacity: 1;
}

.curve-handle {
  stroke: var(--select);
  stroke-width: 1;
  opacity: 0.55;
}

.virtual-sharp {
  fill: none;
  stroke: var(--text-3);
  stroke-width: 1;
  stroke-dasharray: 2 3;
}

.geo {
  fill: none;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.geo.defined {
  stroke: var(--ink);
}
.geo.free {
  stroke: var(--free);
}
.geo.conflict {
  stroke: var(--conflict);
  stroke-dasharray: 6 3;
}
.geo.helper {
  stroke: var(--helper);
  stroke-width: 1.1;
  stroke-dasharray: 5 4;
}
.halo {
  fill: none;
  stroke-linecap: round;
  stroke-linejoin: round;
  pointer-events: none;
}
.halo.hover {
  stroke: var(--halo-hover);
  stroke-width: 7;
}
.halo.selected {
  stroke: var(--select-soft-strong);
  stroke-width: 8;
}
.geo.in-region {
  stroke: var(--select);
  stroke-width: 1.8;
}
.geo.partner {
  stroke: var(--select);
  stroke-width: 2.4;
}
/* The mirror axis while drawing symmetric: long dashes in the focus colour. */
.geo.axis {
  stroke: var(--focus);
  stroke-width: 1.6;
  stroke-dasharray: 10 5;
}
.geo.hover {
  stroke-width: 2;
}
.geo.selected {
  stroke: var(--select);
  stroke-width: 2;
}
.geo.danger {
  stroke: var(--conflict);
  stroke-dasharray: 4 4;
  opacity: 0.6;
}

.helper-ext {
  stroke: var(--helper);
  stroke-width: 0.8;
  stroke-dasharray: 2 5;
  opacity: 0.55;
}

.pt {
  fill: var(--canvas);
  stroke-width: 1.4;
}
.pt.defined {
  stroke: var(--ink);
}
.pt.free {
  stroke: var(--free);
}
.pt.helper {
  stroke: var(--helper);
}
.pt.center {
  fill: var(--canvas);
}
.pt.quiet {
  opacity: 0.55;
}
.pt.hover {
  fill: var(--select);
  stroke: var(--select);
}
.pt.selected {
  fill: var(--select);
  stroke: var(--canvas);
  stroke-width: 1.6;
}
.lock {
  font-size: var(--text-micro);
  fill: var(--text-2);
}

.freedom path {
  fill: none;
  stroke: var(--free);
  stroke-width: 1.4;
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* Only the value label is a target; lines on top of edges must not steal picks. */
.dim-ext,
.dim-line,
.dim-arrow {
  pointer-events: none;
}
.dim-ext {
  stroke: var(--dim);
  stroke-width: 0.8;
  opacity: 0.55;
}
.dim-line {
  stroke: var(--dim);
  stroke-width: 1;
  opacity: 0.8;
}
.dim-arrow {
  fill: none;
  stroke: var(--dim);
  stroke-width: 1.1;
  stroke-linejoin: round;
}
.dim-label {
  cursor: pointer;
}
.dim-label rect {
  fill: var(--canvas);
  stroke: var(--line-strong);
  stroke-width: 1;
}
.dim-label text {
  font-family: var(--font-mono);
  font-size: var(--text-body);
  font-weight: 560;
  fill: var(--ink);
}
.dimension.reference .dim-label text {
  fill: var(--text-2);
  font-style: italic;
}
.dimension.hover .dim-label rect,
.dimension.selected .dim-label rect {
  stroke: var(--select);
  stroke-width: 1.4;
}
.dimension.selected .dim-line,
.dimension.selected .dim-arrow,
.dimension.selected .dim-ext {
  stroke: var(--select);
  opacity: 1;
}

.glyph-g {
  cursor: pointer;
}
.glyph-g rect {
  fill: var(--panel);
  stroke: var(--line-strong);
  stroke-width: 1;
}
.glyph-g text {
  font-size: var(--text-label);
  font-weight: 700;
  fill: var(--text);
}
.glyph-g.hover rect,
.glyph-g.selected rect {
  fill: var(--select);
  stroke: var(--select);
}
.glyph-g.hover text,
.glyph-g.selected text {
  fill: var(--canvas);
}
.glyph-g.conflict rect {
  stroke: var(--conflict);
}

.ov-preview {
  stroke: var(--free);
  stroke-width: 1.6;
  fill: none;
}
.ov-helper {
  stroke: var(--helper);
  stroke-width: 1.2;
  stroke-dasharray: 5 4;
  fill: none;
}
.ov-ghost {
  stroke: var(--text-3);
  stroke-width: 1;
  stroke-dasharray: 3 3;
  fill: none;
}
.ov-accent {
  stroke: var(--select);
  stroke-width: 1.2;
  fill: none;
}
.ov-danger {
  stroke: var(--conflict);
  fill: none;
}
.ov-fill.ov-accent {
  fill: var(--select-soft);
  stroke: var(--select);
  stroke-dasharray: 4 3;
}
.ov-fill.ov-ghost {
  fill: var(--preview-fill);
}
.marker {
  fill: var(--canvas);
  stroke-width: 1.6;
}
.marker.ov-accent {
  stroke: var(--select);
}
.marker.ov-danger {
  stroke: var(--conflict);
  fill: var(--conflict);
}

.tracking {
  stroke: var(--select);
  stroke-width: 1;
  stroke-dasharray: 1.5 4;
  opacity: 0.9;
}
.tracked {
  stroke: var(--select);
  stroke-width: 1.2;
}

.snap rect,
.snap circle,
.snap path {
  fill: none;
  stroke: var(--select);
  stroke-width: 1.8;
}

.snap-label,
.tool-label {
  position: absolute;
  padding: 2px 7px;
  border-radius: var(--radius-md);
  background: var(--active-bg);
  color: var(--active-fg);
  font-size: var(--text-label);
  white-space: nowrap;
  pointer-events: none;
  box-shadow: var(--shadow);
}

.tool-label {
  background: var(--panel);
  color: var(--text);
  border: 1px solid var(--line);
}

.hud {
  position: absolute;
  display: flex;
  gap: 4px;
  padding: 4px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--panel);
  box-shadow: var(--shadow);
}

.hud-field {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 4px 0 7px;
  border-radius: var(--radius-md);
  font-size: var(--text-label);
  color: var(--text-2);
}

.hud-field input {
  width: 72px;
  height: 24px;
  padding: 0 6px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--canvas);
  font-size: var(--text-body);
}

.hud-field input::placeholder {
  color: var(--text-3);
}

.hud-field input:focus {
  outline: none;
  border-color: var(--focus);
}

.hud-field.locked {
  background: var(--select-soft);
  color: var(--text);
}
.hud-field.locked input {
  border-color: var(--select);
}

.dim-editor {
  position: absolute;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 4px 3px 8px;
  transform: translate(-50%, -50%);
  border: 1px solid var(--focus);
  border-radius: var(--radius-lg);
  background: var(--panel);
  box-shadow: var(--shadow);
}

.dim-name {
  font-size: var(--text-label);
  color: var(--text-2);
}

.dim-editor input {
  width: 96px;
  height: 24px;
  padding: 0 6px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--canvas);
  font-size: var(--text-lead);
}

.dim-editor input:focus {
  outline: none;
  border-color: var(--focus);
}

.legend {
  position: absolute;
  left: 16px;
  bottom: 16px;
  display: flex;
  gap: 14px;
  padding: 6px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--panel);
  font-size: var(--text-body);
  color: var(--text-2);
}
.legend span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.legend .swatch {
  width: 10px;
  height: 10px;
  border-radius: var(--radius-xs);
}
.legend .reference-only {
  background: var(--reference);
}
.legend .mark-only {
  background: oklch(0.12 0 0 / 0.72);
}
.stage.preview-dark .legend .mark-only {
  background: oklch(0.98 0 0 / 0.72);
}
</style>
