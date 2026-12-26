<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { CoreCommand } from "@lupinum/shape";
import {
  getConstraint,
  type ConstraintId,
  type DimensionId,
  type EntityId,
  type PointId,
  type ResolvedSketchEntity,
  type SketchConstraint,
  type SketchRegion,
} from "@lupinum/shape/model";
import {
  cornerPoints,
  followedParameter,
  lengthDimensionOf,
  radiusDimensionOf,
} from "../core/corners";
import { planDimension, dimensionText } from "../core/dimensions";
import {
  sizeWord,
  missingParallels,
  missingRadii,
  planLayoutLock,
  suggestRules,
  type RuleSuggestion,
} from "../core/layout";
import type { SceneDimension } from "../core/scene";
import { computeEntitiesBounds } from "@lupinum/shape/geometry";
import { degrees, dist, formatNumber, screenAngleOf } from "../core/geometry";
import { handleOf, handlePoint } from "../core/handles";
import {
  constraintGlyph,
  describeConstraint,
  entityName,
  relationCommand,
  relationInfo,
  relationKinds,
  type Pick,
} from "../core/relations";
import type { Studio } from "../state/studio";
import StudioRules from "./StudioRules.vue";
import StudioIcon from "./StudioIcon.vue";
import StudioCorners from "./StudioCorners.vue";
import StudioValueField from "./StudioValueField.vue";

const props = defineProps<{ studio: Studio }>();
const studio = props.studio;

const scene = computed(() => studio.scene.value);
const selection = computed(() => studio.selection.value);

const picks = computed<Pick[]>(() =>
  selection.value.flatMap((ref): Pick[] =>
    ref.kind === "entity"
      ? [{ entityId: ref.entityId, kind: "entity" }]
      : ref.kind === "point"
        ? [{ kind: "point", pointId: ref.pointId }]
        : [],
  ),
);

const entities = computed(() =>
  picks.value.flatMap((pick) =>
    pick.kind === "entity"
      ? [scene.value.entityById.get(pick.entityId)].filter(
          (entity): entity is ResolvedSketchEntity => !!entity,
        )
      : [],
  ),
);
const singleEntity = computed(() => (selection.value.length === 1 ? entities.value[0] : undefined));
const singlePoint = computed(() => {
  const ref = selection.value.length === 1 ? selection.value[0] : undefined;
  return ref?.kind === "point" ? ref.pointId : undefined;
});
const selectedDimension = computed(() => {
  const ref = selection.value.length === 1 ? selection.value[0] : undefined;
  if (ref?.kind !== "dimension") return undefined;
  return scene.value.dimensionById.get(ref.dimensionId);
});
const selectedConstraint = computed(() => {
  const ref = selection.value.length === 1 ? selection.value[0] : undefined;
  if (ref?.kind !== "constraint") return undefined;
  return scene.value.doc.sketch.constraints.find(
    (constraint) => constraint.id === ref.constraintId,
  );
});
const region = computed(() =>
  scene.value.regions.find((candidate) => candidate.id === studio.selectedRegion.value),
);

// ------------------------------------------------------------ status

const status = computed(() => {
  const analysis = scene.value.analysis;
  if (analysis.status === "empty") return { text: "Nothing drawn yet", tone: "muted" };
  if (analysis.status === "fully-constrained") return { text: "Fully defined", tone: "success" };
  if (onlyPositionFree.value)
    return { text: "Fully defined · only its position is free", tone: "success" };
  if (analysis.status === "under-constrained")
    return {
      text: `${analysis.degreesOfFreedom} degree${analysis.degreesOfFreedom === 1 ? "" : "s"} of freedom left`,
      tone: "free",
    };
  if (analysis.status === "conflicting") return { text: "Rules conflict", tone: "conflict" };
  return { text: "Cannot solve this state", tone: "conflict" };
});

const freeItems = computed(() => {
  const freedom = scene.value.freedom;
  if (freedom.status !== "solved") return [];
  return scene.value.entities
    .filter((entity) => !entity.construction && !freedom.definedEntityIds.has(entity.id))
    .slice(0, 8);
});

/** Repeating plain sizes the person can link to one name. */
const rules = computed(() => suggestRules(scene.value));
const ruleNames = ref<Record<string, string>>({});
const ruleLabel = { corner: "corners", gap: "gaps", span: "sizes", width: "widths" } as const;

function ruleGeometry(dimensionIds: readonly DimensionId[]): EntityId[] {
  const ids = new Set<EntityId>();
  for (const id of dimensionIds) {
    const constraint = scene.value.dimensionById.get(id)?.constraint;
    if (!constraint || constraint.type === "angle") continue;
    for (const target of constraint.targets) {
      if (target.kind === "entity") ids.add(target.entityId);
      else
        for (const incidence of scene.value.incidences.get(target.pointId) ?? [])
          if (scene.value.entityById.get(incidence.entityId)?.kind === "line")
            ids.add(incidence.entityId);
    }
  }
  return [...ids];
}

function emphasizeRule(rule: RuleSuggestion | null) {
  studio.emphasis.value = rule ? ruleGeometry(rule.dimensionIds) : [];
  studio.emphasisPoints.value = rule ? rule.pointIds : [];
}

const ruleCount = (rule: RuleSuggestion) => rule.dimensionIds.length + rule.pointIds.length;

function updateReference(patch: Partial<NonNullable<typeof studio.reference.value>>) {
  const current = studio.reference.value;
  if (!current) return;
  const next = { ...current, ...patch };
  if (![next.x, next.y, next.opacity].every(Number.isFinite)) return;
  studio.setReference(next);
}

/** Width changes keep the image's proportions. */
function scaleReference(width: number) {
  const current = studio.reference.value;
  if (!current || !(width > 0)) return;
  updateReference({ height: (current.height * width) / current.width, width });
}

/** "Gap", "Width", "Radius": what an unnamed dimension in a list measures. */
function ruleWord(entry: SceneDimension) {
  return sizeWord(scene.value, entry);
}

const canLock = computed(
  () =>
    scene.value.analysis.status === "under-constrained" &&
    (missingParallels(scene.value).length > 0 ||
      missingRadii(scene.value).length > 0 ||
      planLayoutLock(scene.value).length > 0),
);

const onlyPositionFree = computed(() => scene.value.positionOnly);

const conflictItems = computed(() =>
  scene.value.analysis.conflictConstraintIds
    .map((id) => getConstraint(scene.value.doc.sketch, id))
    .filter((constraint): constraint is SketchConstraint => !!constraint),
);

// ------------------------------------------------------------ measurements

type Measure = {
  label: string;
  value: string;
  /** The main size of the selection: editable, locks it with a dimension. */
  edit?: { entityId: EntityId; field: string; caption: string; readonly: boolean };
};

function measureEdit(entity: ResolvedSketchEntity, live: number) {
  const entry =
    lengthDimensionOf(scene.value, entity.id) ?? radiusDimensionOf(scene.value, entity.id);
  if (!entry)
    return {
      caption:
        scene.value.definition.get(entity.id) === "defined"
          ? "Set by the other rules"
          : "Free · type a value to lock it",
      entityId: entity.id,
      field: formatNumber(live),
      readonly: false,
    };
  const followed = followedParameter(entry);
  const caption = !entry.driving
    ? "Measured · other rules define it"
    : entry.dimension.name
      ? `Parameter ${entry.dimension.name}`
      : followed
        ? `Follows ${followed}`
        : entry.dimension.expression
          ? `Formula = ${formatNumber(entry.value)}`
          : "Driving";
  return {
    caption,
    entityId: entity.id,
    field: entry.driving
      ? (entry.dimension.expression ?? formatNumber(entry.value, 4))
      : `(${formatNumber(entry.value, 4)})`,
    readonly: !entry.driving,
  };
}

const measures = computed<Measure[]>(() => {
  const entity = singleEntity.value;
  if (entity) {
    if (entity.kind === "line") {
      const length = dist(entity.start, entity.end);
      return [
        { edit: measureEdit(entity, length), label: "Length", value: formatNumber(length) },
        {
          label: "Angle",
          value: `${formatNumber(degrees(screenAngleOf(entity.start, entity.end)), 1)}°`,
        },
        {
          label: "From",
          value: `${formatNumber(entity.start.x)}, ${formatNumber(entity.start.y)}`,
        },
        { label: "To", value: `${formatNumber(entity.end.x)}, ${formatNumber(entity.end.y)}` },
      ];
    }
    if (entity.kind === "circle")
      return [
        {
          edit: measureEdit(entity, entity.radius * 2),
          label: "Diameter",
          value: formatNumber(entity.radius * 2),
        },
        {
          label: "Center",
          value: `${formatNumber(entity.center.x)}, ${formatNumber(entity.center.y)}`,
        },
      ];
    if (entity.kind === "arc")
      return [
        {
          edit: measureEdit(entity, entity.radius),
          label: "Radius",
          value: formatNumber(entity.radius),
        },
        {
          label: "Center",
          value: `${formatNumber(entity.center.x)}, ${formatNumber(entity.center.y)}`,
        },
      ];
  }
  return [];
});

/** The selected point's position, typed to move it exactly (the solver keeps its rules). */
const pointPosition = computed(() => {
  const pointId = singlePoint.value;
  const point = pointId ? scene.value.points.get(pointId) : undefined;
  return pointId && point ? { pointId, x: point.x, y: point.y } : null;
});

function movePointTo(axis: "x" | "y", text: string) {
  const current = pointPosition.value;
  const value = Number(text);
  if (!current || !Number.isFinite(value)) return;
  studio.movePoint(current.pointId, { ...current, [axis]: value });
}

/** The stroke along the selected edge's path, if it has one. */
const stroke = computed(() => {
  // One edge, or all selected edges, on the same stroked path.
  const ids = selection.value.flatMap((ref) => (ref.kind === "entity" ? [ref.entityId] : []));
  if (ids.length === 0 || ids.length !== selection.value.length) return null;
  return (
    scene.value.strokes.find(({ path }) => ids.every((id) => path.entityIds.includes(id)))
      ?.stroke ?? null
  );
});
/** Selected drawn edges whose path has no stroke yet. */
const strokable = computed(() =>
  selection.value.flatMap((ref) => {
    if (ref.kind !== "entity") return [];
    const entity = scene.value.entityById.get(ref.entityId);
    const drawable =
      !!entity &&
      !entity.construction &&
      (entity.kind === "line" ||
        entity.kind === "arc" ||
        entity.kind === "bezier" ||
        entity.kind === "circle");
    const stroked = scene.value.strokes.some(({ path }) => path.entityIds.includes(ref.entityId));
    return drawable && !stroked ? [ref.entityId] : [];
  }),
);
const caps = [
  { id: "butt", label: "Flat" },
  { id: "round", label: "Round" },
  { id: "square", label: "Square" },
] as const;
const joins = [
  { id: "miter", label: "Sharp" },
  { id: "round", label: "Round" },
  { id: "bevel", label: "Bevel" },
] as const;

function setStroke(patch: {
  cap?: "butt" | "round" | "square";
  join?: "miter" | "round" | "bevel";
  paint?: string;
}) {
  if (!stroke.value) return;
  studio.run({ payload: { strokeId: stroke.value.id, ...patch }, type: "setStroke" }, "Stroke");
}

function setStrokeColor(text: string) {
  const hex = parseHex(text);
  if (hex) setStroke({ paint: hex });
  else studio.say("Type a colour like #14866d", "warn");
}

/** A selected curve handle: its length and angle from the point it shapes. */
const handle = computed(() =>
  singlePoint.value ? handleOf(scene.value, singlePoint.value) : null,
);

function setHandle(part: "length" | "angle", text: string) {
  const current = handle.value;
  const value = Number(text);
  if (!current || !Number.isFinite(value) || (part === "length" && value <= 0)) return;
  const length = part === "length" ? value : current.length;
  const angle = part === "angle" ? value : current.angle;
  studio.movePoint(current.pointId, handlePoint(current, length, angle));
}

function nudgeMeasure(entityId: EntityId, step: number) {
  const entry =
    lengthDimensionOf(scene.value, entityId) ?? radiusDimensionOf(scene.value, entityId);
  if (entry) {
    studio.nudgeDimension(entry.dimension.id, step);
    return;
  }
  const entity = scene.value.entityById.get(entityId);
  const live =
    entity?.kind === "line"
      ? dist(entity.start, entity.end)
      : entity?.kind === "circle"
        ? entity.radius * 2
        : entity?.kind === "arc"
          ? entity.radius
          : null;
  if (live !== null) studio.setMeasure(entityId, String(Number((live + step).toFixed(6))));
}

/** Corners of the filled shape: every point where two of its straight edges meet. */
const regionCorners = computed(() =>
  region.value ? cornerPoints(scene.value, region.value.entityIds) : [],
);
/** Selected corner points, plus the corners between two or more selected edges. */
const selectedCorners = computed(() => {
  const corners = new Set(cornerPoints(scene.value));
  const ids = new Set<PointId>();
  for (const pick of picks.value)
    if (pick.kind === "point" && corners.has(pick.pointId)) ids.add(pick.pointId);
  if (entities.value.length > 1)
    for (const pointId of cornerPoints(
      scene.value,
      entities.value.map((entity) => entity.id),
    ))
      ids.add(pointId);
  return [...ids];
});

const regionSize = computed(() => {
  const current = region.value;
  if (!current) return null;
  const bounds = computeEntitiesBounds(
    current.entityIds.flatMap((id) => scene.value.entityById.get(id) ?? []),
  );
  if (!bounds) return null;
  return `${formatNumber(bounds.maxX - bounds.minX)} × ${formatNumber(bounds.maxY - bounds.minY)}`;
});

// ------------------------------------------------------------ relations

const relationsOfSelection = computed(() => {
  const found = new Map<ConstraintId, { constraint: SketchConstraint; text: string }>();
  const from = singleEntity.value?.id;
  for (const entity of entities.value) {
    for (const constraint of scene.value.constraintsByEntity.get(entity.id) ?? []) {
      if (scene.value.dimensionByConstraint.has(constraint.id)) continue;
      found.set(constraint.id, {
        constraint,
        text: describeConstraint(scene.value, constraint, from),
      });
    }
  }
  for (const pick of picks.value) {
    if (pick.kind !== "point") continue;
    for (const constraint of scene.value.constraintsByPoint.get(pick.pointId) ?? [])
      found.set(constraint.id, { constraint, text: describeConstraint(scene.value, constraint) });
  }
  return [...found.values()];
});

/** Tangency that rounding created: it explains itself, so it collapses to one line. */
const impliedRelations = computed(() =>
  relationsOfSelection.value.filter(
    (item) => item.constraint.type === "tangent" || item.constraint.type === "smooth",
  ),
);
const plainRelations = computed(() =>
  relationsOfSelection.value.filter(
    (item) => item.constraint.type !== "tangent" && item.constraint.type !== "smooth",
  ),
);

const dimensionsOfSelection = computed(() => {
  const ids = new Set(entities.value.map((entity) => entity.id));
  const points = new Set<PointId>();
  for (const [pointId, list] of scene.value.incidences)
    if (list.some((entry) => ids.has(entry.entityId))) points.add(pointId);
  for (const pick of picks.value) if (pick.kind === "point") points.add(pick.pointId);
  return scene.value.dimensions.filter((entry) => {
    const constraint = entry.constraint;
    if (
      constraint.type === "radius" ||
      constraint.type === "diameter" ||
      constraint.type === "angle"
    )
      return constraint.targets.some((target) => ids.has(target.entityId));
    return constraint.targets.some(
      (target) => target.kind === "point" && points.has(target.pointId),
    );
  });
});

/** Relations the engine accepts for exactly this selection, checked by a dry run. */
const suggestions = computed(() => {
  if (picks.value.length === 0) return [];
  const result: { kind: (typeof relationKinds)[number]; command: CoreCommand }[] = [];
  for (const kind of relationKinds) {
    const command = relationCommand(kind, scene.value, picks.value);
    if (!command) continue;
    const preview = studio.host.preview(command);
    if (preview.status === "committed") result.push({ command, kind });
  }
  return result;
});

function applySuggestion(item: { kind: (typeof relationKinds)[number]; command: CoreCommand }) {
  const result = studio.run(item.command, relationInfo[item.kind].label);
  if (result.status === "committed")
    studio.say(`${relationInfo[item.kind].label} applied`, "success");
}

const canDimensionPair = computed(() => picks.value.length === 2);

function dimensionPair() {
  const at = { x: 0, y: 0 };
  const targets = picks.value;
  const plan = planDimension(scene.value, targets, at);
  if (!plan.ok) {
    studio.say(plan.reason, "warn");
    return;
  }
  const before = new Set(scene.value.doc.sketch.dimensions.map((dimension) => dimension.id));
  const result = studio.run(plan.command, plan.kind);
  if (result.status !== "committed") return;
  const created = result.after.sketch.dimensions.find((dimension) => !before.has(dimension.id));
  if (created) studio.host.editDimension(created.id);
}

// ------------------------------------------------------------ naming

const nameDraft = ref("");
watch(
  singleEntity,
  (entity) => {
    nameDraft.value = entity?.label ?? "";
  },
  { immediate: true },
);

function commitName() {
  const entity = singleEntity.value;
  if (!entity || nameDraft.value === (entity.label ?? "")) return;
  studio.renameEntity(entity.id, nameDraft.value.trim());
}

function toggleDriving() {
  const entry = selectedDimension.value;
  if (!entry) return;
  studio.say(
    "To make a reference value driving, remove a rule that already defines it, then add the dimension again.",
    "info",
  );
}

function selectEntity(id: EntityId) {
  studio.host.select([{ entityId: id, kind: "entity" }]);
}

function selectDimension(id: string) {
  studio.host.select([{ dimensionId: id as never, kind: "dimension" }]);
}

const isHelper = computed(
  () => entities.value.length > 0 && entities.value.every((entity) => entity.construction),
);

/** A typed hex colour (`#0b84fe`, `0b84fe`, `#08f`) as `#rrggbb`, or null. */
function parseHex(text: string): string | null {
  const hex = text.trim().replace(/^#/, "");
  const full = /^[0-9a-f]{3}$/i.test(hex) ? [...hex].map((digit) => digit + digit).join("") : hex;
  return /^[0-9a-f]{6}$/i.test(full) ? `#${full.toLowerCase()}` : null;
}

function setHexFill(text: string) {
  const hex = parseHex(text);
  if (!hex) studio.say("Type a hex color like #0b84fe", "warn");
  else setFill(hex);
}

type Fill = SketchRegion["fill"];
const gradient = computed(() =>
  region.value && typeof region.value.fill !== "string" ? region.value.fill : null,
);
const solidFill = computed(() =>
  region.value && typeof region.value.fill === "string" && region.value.fill !== "currentColor"
    ? region.value.fill
    : "",
);

/** Solid to gradient keeps the colour at the top and darkens it toward the bottom. */
function useGradient() {
  const from = solidFill.value || "#3b6fe0";
  setFill({
    angle: 180,
    stops: [
      { color: from, offset: 0 },
      { color: shade(from, 0.72), offset: 1 },
    ],
    type: "linear",
  });
}

function shade(hex: string, factor: number) {
  const channel = (start: number) =>
    Math.round(Number.parseInt(hex.slice(start, start + 2), 16) * factor)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(1)}${channel(3)}${channel(5)}`;
}

function setStop(index: number, text: string) {
  const current = gradient.value;
  const hex = parseHex(text);
  if (!current || !hex) {
    studio.say("Type a hex color like #00b2ff", "warn");
    return;
  }
  setFill({
    ...current,
    stops: current.stops.map((stop, at) => (at === index ? { ...stop, color: hex } : stop)),
  });
}

function setAngle(text: string) {
  const current = gradient.value;
  const angle = Number(text.replace("°", ""));
  if (!current || !Number.isFinite(angle)) return;
  setFill({ ...current, angle: ((angle % 360) + 360) % 360 });
}

function setFill(value: Fill) {
  if (region.value) studio.setRegionFill(region.value.id, value);
}

const swatches = ["currentColor", "#16181d", "#ffffff", "#89e5d2", "#fdc039", "#ff6565", "#3b6fe0"];

const kindLabel = computed(() => {
  const entity = singleEntity.value;
  if (!entity) return "";
  const state = scene.value.definition.get(entity.id);
  const stateLabel =
    state === "defined"
      ? "Fully defined"
      : state === "conflict"
        ? "In conflict"
        : state === "helper"
          ? "Construction, not exported"
          : "Still free";
  return stateLabel;
});
</script>

<template>
  <aside class="side right" aria-label="Inspector">
    <!-- Filled shape -->
    <template v-if="region">
      <section class="section">
        <h2 class="section-title">
          Filled shape <span v-if="regionSize" class="count mono">{{ regionSize }}</span>
        </h2>
        <p class="empty-note">
          Exports as one path{{
            region.holeContourIds.length
              ? ` with ${region.holeContourIds.length} hole${region.holeContourIds.length === 1 ? "" : "s"}`
              : ""
          }}.
        </p>
      </section>
      <StudioCorners :studio="studio" :point-ids="regionCorners" />
      <section class="section">
        <h2 class="section-title">Color</h2>
        <div class="swatches">
          <button
            v-for="swatch in swatches"
            :key="swatch"
            class="swatch"
            :class="{ on: region.fill === swatch }"
            :style="{ background: swatch === 'currentColor' ? 'var(--ink)' : swatch }"
            :title="swatch === 'currentColor' ? 'Current color (follows the page)' : swatch"
            @click="setFill(swatch)"
          />
        </div>
        <div v-if="gradient" class="gradient-fields">
          <label>
            <span>Top</span>
            <StudioValueField
              :value="gradient.stops[0]!.color"
              label="Gradient start color"
              @commit="setStop(0, $event)"
            />
          </label>
          <label>
            <span>Bottom</span>
            <StudioValueField
              :value="gradient.stops.at(-1)!.color"
              label="Gradient end color"
              @commit="setStop(gradient.stops.length - 1, $event)"
            />
          </label>
          <label>
            <span>Angle</span>
            <StudioValueField
              :value="String(gradient.angle)"
              unit="°"
              label="Gradient angle"
              @commit="setAngle"
              @nudge="setAngle(String(gradient.angle + $event * 15))"
            />
          </label>
        </div>
        <StudioValueField
          v-else
          class="hex-field"
          :value="solidFill"
          placeholder="Hex · e.g. #0b84fe"
          label="Fill color as hex"
          @commit="setHexFill"
        />
        <button
          v-if="gradient"
          class="btn ghost paint-mode"
          @click="setFill(gradient.stops[0]!.color)"
        >
          Solid color
        </button>
        <button v-else class="btn ghost paint-mode" @click="useGradient">Gradient</button>
      </section>
      <section class="section">
        <button class="btn" @click="studio.deleteSelection()">
          <StudioIcon name="trash" :size="15" /> Clear fill
        </button>
      </section>
    </template>

    <!-- Dimension -->
    <template v-else-if="selectedDimension">
      <section class="section">
        <h2 class="section-title">
          Dimension <span class="count mono">{{ selectedDimension.dimension.id }}</span>
        </h2>
        <label class="row-field">
          <span>Value</span>
          <StudioValueField
            :value="
              selectedDimension.driving
                ? (selectedDimension.dimension.expression ??
                  formatNumber(selectedDimension.value, 4))
                : `(${formatNumber(selectedDimension.value, 4)})`
            "
            :readonly="!selectedDimension.driving"
            label="Dimension value or formula"
            @commit="studio.setDimension(selectedDimension.dimension.id, $event)"
            @nudge="studio.nudgeDimension(selectedDimension.dimension.id, $event)"
          />
        </label>
        <p class="empty-note">
          {{
            selectedDimension.driving
              ? "Driving: changing it changes the shape. Type gap = 10 to name it, or a formula like gap * 2."
              : "Reference: it only measures, because other rules already define this size."
          }}
        </p>
      </section>
      <section class="section actions">
        <button v-if="!selectedDimension.driving" class="btn" @click="toggleDriving">
          Why is it a reference?
        </button>
        <button class="btn" @click="studio.deleteSelection()">
          <StudioIcon name="trash" :size="15" /> Remove
        </button>
      </section>
    </template>

    <!-- Relation -->
    <template v-else-if="selectedConstraint">
      <section class="section">
        <h2 class="section-title">Relation</h2>
        <p class="relation-line">
          <span class="glyph">{{ constraintGlyph(selectedConstraint) }}</span>
          {{ describeConstraint(scene, selectedConstraint) }}
        </p>
      </section>
      <section class="section">
        <button class="btn" @click="studio.deleteSelection()">
          <StudioIcon name="trash" :size="15" /> Remove relation
        </button>
      </section>
    </template>

    <!-- Geometry selection -->
    <template v-else-if="selection.length > 0">
      <section class="section">
        <h2 class="section-title">
          <span v-if="singleEntity">{{ entityName(singleEntity, scene) }}</span>
          <span v-else-if="handle">Curve handle</span>
          <span v-else-if="singlePoint">Point</span>
          <span v-else>{{ selection.length }} selected</span>
          <span v-if="singleEntity" class="state" :class="scene.definition.get(singleEntity.id)">{{
            kindLabel
          }}</span>
        </h2>
        <input
          v-if="singleEntity"
          v-model="nameDraft"
          class="field"
          placeholder="Name it (e.g. Stem)"
          aria-label="Name"
          @keydown.enter="($event.target as HTMLInputElement).blur()"
          @blur="commitName"
        />
        <div v-if="pointPosition" class="point-position">
          <label>
            <span>X</span>
            <StudioValueField
              :value="formatNumber(pointPosition.x, 3)"
              label="Point X"
              @commit="movePointTo('x', $event)"
              @nudge="movePointTo('x', String(pointPosition.x + $event))"
            />
          </label>
          <label>
            <span>Y</span>
            <StudioValueField
              :value="formatNumber(pointPosition.y, 3)"
              label="Point Y"
              @commit="movePointTo('y', $event)"
              @nudge="movePointTo('y', String(pointPosition.y + $event))"
            />
          </label>
        </div>
        <div v-if="handle" class="handle-fields">
          <label>
            <span>Length</span>
            <StudioValueField
              :value="formatNumber(handle.length, 3)"
              label="Handle length"
              @commit="setHandle('length', $event)"
              @nudge="setHandle('length', String(handle.length + $event))"
            />
          </label>
          <label>
            <span>Angle °</span>
            <StudioValueField
              :value="formatNumber(handle.angle, 2)"
              label="Handle angle"
              @commit="setHandle('angle', $event)"
              @nudge="setHandle('angle', String(handle.angle + $event))"
            />
          </label>
        </div>
        <dl v-if="measures.length" class="measures">
          <template v-for="measure in measures" :key="measure.label">
            <dt>{{ measure.label }}</dt>
            <dd v-if="measure.edit" class="edit">
              <StudioValueField
                :value="measure.edit.field"
                :readonly="measure.edit.readonly"
                :label="measure.label"
                @commit="studio.setMeasure(measure.edit.entityId, $event)"
                @nudge="nudgeMeasure(measure.edit.entityId, $event)"
              />
              <span class="caption">{{ measure.edit.caption }}</span>
            </dd>
            <dd v-else class="mono">{{ measure.value }}</dd>
          </template>
        </dl>
      </section>

      <StudioCorners :studio="studio" :point-ids="selectedCorners" />

      <section v-if="stroke" class="section">
        <h2 class="section-title">Stroke</h2>
        <div class="stroke-fields">
          <label>
            <span>Width</span>
            <StudioValueField
              :value="stroke.expression ?? formatNumber(stroke.width, 3)"
              label="Stroke width"
              @commit="studio.setStrokeWidth(stroke.id, $event)"
              @nudge="studio.setStrokeWidth(stroke.id, String(stroke.width + $event))"
            />
          </label>
          <label>
            <span>Colour</span>
            <StudioValueField
              :value="
                typeof stroke.paint === 'string' && stroke.paint !== 'currentColor'
                  ? stroke.paint
                  : ''
              "
              placeholder="#000000"
              label="Stroke color as hex"
              @commit="setStrokeColor"
            />
          </label>
        </div>
        <span class="mini-label">Ends</span>
        <div class="segmented wide" role="radiogroup" aria-label="Stroke ends">
          <button
            v-for="cap in caps"
            :key="cap.id"
            role="radio"
            :class="{ on: stroke.cap === cap.id }"
            :aria-checked="stroke.cap === cap.id"
            @click="setStroke({ cap: cap.id })"
          >
            {{ cap.label }}
          </button>
        </div>
        <span class="mini-label">Corners</span>
        <div class="segmented wide" role="radiogroup" aria-label="Stroke corners">
          <button
            v-for="join in joins"
            :key="join.id"
            role="radio"
            :class="{ on: stroke.join === join.id }"
            :aria-checked="stroke.join === join.id"
            @click="setStroke({ join: join.id })"
          >
            {{ join.label }}
          </button>
        </div>
        <button
          class="btn remove-stroke"
          @click="
            studio.run({ payload: { strokeId: stroke.id }, type: 'deleteStroke' }, 'Remove stroke')
          "
        >
          Remove stroke
        </button>
      </section>
      <section class="section">
        <h2 class="section-title">
          Relations
          <span class="count">{{
            relationsOfSelection.length + dimensionsOfSelection.length
          }}</span>
        </h2>
        <p
          v-if="relationsOfSelection.length + dimensionsOfSelection.length === 0"
          class="empty-note"
        >
          No rules yet. It moves freely.
        </p>
        <ul class="list">
          <li v-for="item in plainRelations" :key="item.constraint.id" class="list-row">
            <span class="glyph">{{ constraintGlyph(item.constraint) }}</span>
            <span class="grow">{{ item.text }}</span>
            <button
              class="btn ghost icon"
              title="Remove relation"
              @click="studio.deleteConstraint(item.constraint.id)"
            >
              <StudioIcon name="close" :size="14" />
            </button>
          </li>
          <li
            v-for="entry in dimensionsOfSelection"
            :key="entry.dimension.id"
            class="list-row clickable"
            @click="selectDimension(entry.dimension.id)"
          >
            <span class="glyph mono">#</span>
            <span class="grow">
              <span v-if="!entry.dimension.name" class="muted rule-word">{{
                ruleWord(entry)
              }}</span>
              <span class="mono">{{ dimensionText(entry) }}</span>
            </span>
          </li>
          <li v-if="impliedRelations.length" class="list-row muted-row">
            <span class="glyph">T</span>
            <span class="grow"
              >Tangent at {{ impliedRelations.length }} rounded corner{{
                impliedRelations.length === 1 ? "" : "s"
              }}</span
            >
          </li>
        </ul>
      </section>

      <section v-if="suggestions.length > 0 || canDimensionPair" class="section">
        <h2 class="section-title">Add a rule</h2>
        <div class="suggestions">
          <button
            v-for="item in suggestions"
            :key="item.kind"
            class="chip"
            :title="relationInfo[item.kind].hint"
            @click="applySuggestion(item)"
          >
            <span class="glyph">{{ relationInfo[item.kind].glyph }}</span
            >{{ relationInfo[item.kind].label }}
          </button>
          <button
            v-if="canDimensionPair"
            class="chip"
            title="Dimension between the two"
            @click="dimensionPair"
          >
            <span class="glyph">#</span>Distance
          </button>
        </div>
      </section>

      <section class="section actions">
        <button
          v-if="strokable.length > 0"
          class="btn"
          title="Stroke the path through the selected edges; the lines stay the centerline you edit"
          @click="studio.addStroke(strokable)"
        >
          Add stroke
        </button>
        <button
          class="btn"
          :title="isHelper ? 'Make real edges (X)' : 'Make construction (X), never exported'"
          @click="studio.toggleHelper()"
        >
          <StudioIcon name="helperMode" :size="15" />
          {{ isHelper ? "Make edges" : "Make construction" }}
        </button>
        <button
          v-if="singleEntity?.kind === 'line'"
          class="btn"
          :class="{ on: studio.symmetryAxis.value === singleEntity.id }"
          :aria-pressed="studio.symmetryAxis.value === singleEntity.id"
          title="Draw half the mark: every new edge gets its mirror image across this line"
          @click="
            studio.setSymmetryAxis(
              studio.symmetryAxis.value === singleEntity.id ? null : singleEntity.id,
            )
          "
        >
          <StudioIcon name="mirror" :size="15" /> Draw symmetric
        </button>
        <button class="btn" @click="studio.deleteSelection()">
          <StudioIcon name="trash" :size="15" /> Delete
        </button>
      </section>
    </template>

    <!-- Nothing selected -->
    <template v-else>
      <section class="section">
        <h2 class="section-title">Mark</h2>
        <input
          class="field"
          :value="scene.doc.title"
          aria-label="Title"
          @change="studio.setTitle(($event.target as HTMLInputElement).value)"
          @keydown.enter="($event.target as HTMLInputElement).blur()"
        />
      </section>
      <section class="section">
        <h2 class="section-title">Status</h2>
        <p class="status" :class="status.tone">
          <StudioIcon v-if="status.tone === 'success'" name="check" :size="16" />
          <span class="dot" v-else />
          {{ status.text }}
        </p>
        <p v-if="status.tone !== 'success' && !conflictItems.length" class="empty-note">
          Blue points can still move when you edit. The mark exports as it looks either way.
        </p>
        <template v-if="conflictItems.length">
          <p class="empty-note">These rules fight each other. Remove one:</p>
          <ul class="list">
            <li v-for="constraint in conflictItems" :key="constraint.id" class="list-row">
              <span class="glyph">{{ constraintGlyph(constraint) }}</span>
              <span class="grow">{{ describeConstraint(scene, constraint) }}</span>
              <button
                class="btn ghost icon"
                title="Remove"
                @click="studio.deleteConstraint(constraint.id)"
              >
                <StudioIcon name="close" :size="14" />
              </button>
            </li>
          </ul>
        </template>
        <div v-if="canLock" class="lock-card">
          <button class="btn primary" @click="studio.lockLayout()">
            <StudioIcon name="lock" :size="15" /> Define layout
          </button>
          <p class="empty-note">
            Ties every edge, curve point and handle to its neighbours with widths, gaps and
            alignments. Then a corner or a size changes only what it should.
          </p>
        </div>
        <template v-else-if="freeItems.length && !onlyPositionFree">
          <p class="empty-note">Still free (blue). Add dimensions or relations to lock them:</p>
          <ul class="list">
            <li
              v-for="entity in freeItems"
              :key="entity.id"
              class="list-row clickable"
              @click="selectEntity(entity.id)"
            >
              <span class="free-dot" />
              <span class="grow">{{ entityName(entity, scene) }}</span>
            </li>
          </ul>
        </template>
      </section>
      <StudioRules :studio="studio" />
      <section v-if="rules.length" class="section">
        <h2 class="section-title">Repeating sizes</h2>
        <p class="empty-note">Link equal sizes to one name. Then one change updates them all.</p>
        <ul class="list rules">
          <template v-for="rule in rules" :key="rule.key">
            <li
              v-if="rule.type === 'link'"
              class="rule-row"
              @pointerenter="emphasizeRule(rule)"
              @pointerleave="emphasizeRule(null)"
            >
              <span class="rule-what">
                <b>{{ ruleCount(rule) }} {{ ruleLabel[rule.kind] }}</b> are
                <span class="mono">{{ formatNumber(rule.value) }}</span>
              </span>
              <input
                class="field mono rule-name"
                :value="ruleNames[rule.key] ?? rule.name"
                spellcheck="false"
                :aria-label="`Name for ${ruleCount(rule)} ${ruleLabel[rule.kind]}`"
                @input="ruleNames[rule.key] = ($event.target as HTMLInputElement).value"
                @keydown.stop.enter="studio.linkRule(rule, ruleNames[rule.key] ?? rule.name)"
              />
              <button class="btn" @click="studio.linkRule(rule, ruleNames[rule.key] ?? rule.name)">
                Link
              </button>
            </li>
            <li
              v-else
              class="rule-row formula"
              @pointerenter="emphasizeRule(rule)"
              @pointerleave="emphasizeRule(null)"
            >
              <span class="rule-what">
                <b>{{ ruleCount(rule) }} corner{{ ruleCount(rule) === 1 ? "" : "s" }}</b>
                wrap a corner at the gap:
                <span class="mono">R{{ formatNumber(rule.value) }} = {{ rule.expression }}</span>
              </span>
              <button class="btn" @click="studio.applyFormula(rule)">Keep</button>
            </li>
          </template>
        </ul>
      </section>
      <section v-if="studio.reference.value" class="section">
        <h2 class="section-title">
          Reference <span class="count">{{ studio.reference.value.name }}</span>
        </h2>
        <div class="reference-grid">
          <label>
            <span>X</span>
            <StudioValueField
              :value="formatNumber(studio.reference.value.x)"
              label="Reference X"
              @commit="updateReference({ x: Number($event) })"
              @nudge="updateReference({ x: studio.reference.value!.x + $event })"
            />
          </label>
          <label>
            <span>Y</span>
            <StudioValueField
              :value="formatNumber(studio.reference.value.y)"
              label="Reference Y"
              @commit="updateReference({ y: Number($event) })"
              @nudge="updateReference({ y: studio.reference.value!.y + $event })"
            />
          </label>
          <label>
            <span>Width</span>
            <StudioValueField
              :value="formatNumber(studio.reference.value.width)"
              label="Reference width"
              @commit="scaleReference(Number($event))"
              @nudge="scaleReference(studio.reference.value!.width + $event)"
            />
          </label>
          <label class="opacity">
            <span>Fade</span>
            <input
              type="range"
              min="0.05"
              max="1"
              step="0.05"
              :value="studio.reference.value.opacity"
              aria-label="Reference opacity"
              @input="
                updateReference({ opacity: Number(($event.target as HTMLInputElement).value) })
              "
            />
          </label>
        </div>
        <div class="actions reference-actions">
          <button
            class="btn"
            :class="{ on: studio.reference.value.compare }"
            :aria-pressed="studio.reference.value.compare"
            title="Show the reference behind the preview (P)"
            @click="updateReference({ compare: !studio.reference.value.compare })"
          >
            Compare in preview
          </button>
          <button
            class="btn"
            :class="{ on: studio.reference.value.originalColors }"
            :aria-pressed="!!studio.reference.value.originalColors"
            title="Show the reference in its own colors, to see where colored parts meet"
            @click="updateReference({ originalColors: !studio.reference.value.originalColors })"
          >
            Original colors
          </button>
          <button class="btn" @click="studio.setReference(null)">
            <StudioIcon name="trash" :size="15" /> Remove
          </button>
        </div>
      </section>
      <section class="section">
        <h2 class="section-title">How it works</h2>
        <ul class="howto">
          <li><b>Blue</b> geometry can still move. <b>Black</b> is fully defined.</li>
          <li>
            Type while drawing for exact values. <span class="kbd">Tab</span> switches field. The
            command line takes points too: <span class="mono">30,40</span>,
            <span class="mono">@36,0</span>.
          </li>
          <li>
            Name a value with <span class="mono">gap = 10</span>. Formulas like
            <span class="mono">gap * 2</span> follow it. ↑↓ nudge any value.
          </li>
          <li>
            <b>Define layout</b> ties every edge to its neighbours; <b>Repeating sizes</b> links
            equal ones to one name.
          </li>
          <li>
            Guides (<span class="kbd">G</span>) and construction (<span class="kbd">X</span>) snap
            like geometry and never export.
          </li>
          <li><span class="kbd">P</span> previews the mark exactly as it exports.</li>
        </ul>
      </section>
    </template>
  </aside>
</template>

<style scoped>
.measures {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 6px 12px;
  margin: 10px 0 0;
}

.measures dt {
  color: var(--text-2);
}

.measures dd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin: 0;
}

.measures dd.edit {
  display: grid;
  gap: 2px;
}

.measures dd.edit .value-field {
  width: 100%;
}

.caption {
  font-size: var(--text-label);
  color: var(--text-3);
}

.muted {
  color: var(--text-3);
  font-size: var(--text-body);
}

.rule-word {
  margin-right: 5px;
}

.muted-row {
  color: var(--text-2);
}

.lock-card {
  display: grid;
  gap: 6px;
  margin-top: 4px;
}

.lock-card .btn {
  justify-self: start;
}

.rule-row {
  display: grid;
  grid-template-columns: 1fr 78px auto;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  padding: 0 2px 0 4px;
  border-radius: var(--radius-md);
}

.rule-row:hover {
  background: var(--hover);
}

.rule-row.formula {
  grid-template-columns: 1fr auto;
}

.rule-what {
  color: var(--text-2);
}

.rule-what b {
  color: var(--text);
  font-weight: 600;
}

.rule-name {
  height: 28px;
}

.reference-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px 10px;
}

.reference-grid label {
  display: grid;
  gap: 3px;
  color: var(--text-2);
  font-size: var(--text-body);
}

.reference-grid .value-field {
  width: 100%;
}

.reference-grid input[type="range"] {
  width: 100%;
  accent-color: var(--focus);
}

.reference-actions {
  margin-top: 10px;
}

.btn.on {
  border-color: var(--focus);
  color: var(--focus);
}

.link {
  border: 0;
  background: none;
  padding: 0;
  color: var(--focus);
  cursor: pointer;
  font-size: var(--text-body);
  font-family: var(--font-ui);
}

.link:hover {
  text-decoration: underline;
}

.locked-by {
  font-size: var(--text-label);
  color: var(--text-2);
}

.state {
  font-weight: 500;
  font-size: var(--text-label);
  letter-spacing: 0;
  padding: 1px 7px;
  border-radius: var(--radius-full);
  background: var(--panel-2);
  color: var(--free);
}

.state.defined {
  color: var(--text);
}
.state.conflict {
  color: var(--conflict);
}
.state.helper {
  color: var(--helper);
}

.list {
  display: grid;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.list-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  padding: 0 2px 0 4px;
  border-radius: var(--radius-md);
}

.list-row:hover {
  background: var(--hover);
}

.list-row.clickable {
  cursor: pointer;
}

.grow {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.suggestions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.status {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 8px;
  font-size: var(--text-lead);
  font-weight: 600;
}

.status .dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--text-3);
}

.status.success {
  color: var(--success);
}
.status.free .dot {
  background: var(--free);
}
.status.free {
  color: var(--free);
}
.status.conflict {
  color: var(--conflict);
}
.status.conflict .dot {
  background: var(--conflict);
}

.free-dot {
  width: 8px;
  height: 8px;
  margin: 0 5px;
  border-radius: 50%;
  border: 2px solid var(--free);
}

.relation-line {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
}

.row-field {
  display: grid;
  grid-template-columns: 52px 1fr;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  color: var(--text-2);
}

.swatches {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.swatch {
  width: 26px;
  height: 26px;
  border-radius: var(--radius-md);
  border: 1px solid var(--line-strong);
  cursor: pointer;
}

.hex-field {
  display: flex;
  margin-top: 8px;
}

.point-position {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-top: 8px;
}

.point-position label {
  display: grid;
  grid-template-columns: 14px 1fr;
  align-items: center;
  gap: 4px;
  color: var(--text-2);
  font-size: var(--text-body);
}

.stroke-fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.stroke-fields label {
  display: grid;
  gap: 2px;
  color: var(--text-2);
  font-size: var(--text-body);
}

.mini-label {
  display: block;
  margin: 8px 0 4px;
  color: var(--text-2);
  font-size: var(--text-body);
}

.segmented.wide {
  width: 100%;
}

.segmented.wide button {
  flex: 1;
  font-size: var(--text-body);
}

.remove-stroke {
  margin-top: 10px;
}

.handle-fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-top: 8px;
}

.handle-fields label {
  display: grid;
  gap: 2px;
  color: var(--text-2);
  font-size: var(--text-body);
}

.gradient-fields {
  display: grid;
  gap: 4px;
  margin-top: 8px;
}

.gradient-fields label {
  display: grid;
  grid-template-columns: 56px 1fr;
  align-items: center;
  color: var(--text-2);
  font-size: var(--text-body);
}

.paint-mode {
  margin-top: 6px;
}

.swatch.on {
  box-shadow:
    0 0 0 2px var(--panel),
    0 0 0 4px var(--select);
}

.howto {
  display: grid;
  gap: 8px;
  margin: 0;
  padding-left: 16px;
  color: var(--text-2);
  font-size: var(--text-body);
  line-height: 1.5;
}

.howto b {
  color: var(--text);
  font-weight: 600;
}
</style>
