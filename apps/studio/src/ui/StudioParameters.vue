<script setup lang="ts">
import { computed, ref } from "vue";
import {
  evaluateParameterTable,
  expressionReferences,
  parameterNamePattern,
  parseParameterExpression,
  type DimensionId,
  type EntityId,
  type PointId,
} from "@lupinum/shape/model";
import { cornerGroups, cornerParameter, cornerPoints } from "../core/corners";
import { dimensionKind, dimensionPoints, sizeWord } from "../core/layout";
import { degrees, formatNumber } from "../core/geometry";
import { entityName } from "../core/relations";
import type { SceneDimension } from "../core/scene";
import type { Studio } from "../state/studio";
import StudioValueField from "./StudioValueField.vue";

const props = defineProps<{ studio: Studio }>();
const studio = props.studio;
const scene = computed(() => studio.scene.value);

function ownerOfPoint(pointId: PointId): string {
  const list = scene.value.incidences.get(pointId) ?? [];
  // Name the straight edge a person picked, not the fillet arc sharing its end.
  const incidence =
    list.find((entry) => scene.value.entityById.get(entry.entityId)?.kind === "line") ?? list[0];
  if (!incidence) return "point";
  return entityName(scene.value.entityById.get(incidence.entityId), scene.value);
}

function lineBetween(first: PointId, second: PointId): EntityId | null {
  for (const entity of scene.value.entities) {
    if (entity.kind !== "line") continue;
    const ids = [entity.startPointId, entity.endPointId];
    if (ids.includes(first) && ids.includes(second)) return entity.id;
  }
  return null;
}

function shapeOfPoint(pointId: PointId): string | null {
  for (const incidence of scene.value.incidences.get(pointId) ?? []) {
    const region = scene.value.regionByEntity.get(incidence.entityId);
    if (region) return `Shape ${scene.value.regions.indexOf(region) + 1}`;
  }
  return null;
}

/** "Gap · Shape 1 ↔ Shape 2", "Width · Shape 2": what the size means, not which line it touches. */
function describeRule(entry: SceneDimension): string | null {
  const kind = dimensionKind(scene.value, entry);
  const points = dimensionPoints(entry);
  if (!kind || !points) return null;
  const constraint = entry.constraint;
  const a = shapeOfPoint(points[0]);
  const b = shapeOfPoint(points[1]);
  if (!a || !b) return null;
  const label = sizeWord(scene.value, entry);
  const axis = constraint.type === "horizontalDistance" ? "↔" : "↕";
  return a === b ? `${label} ${axis} · ${a}` : `${label} ${axis} · ${a} – ${b}`;
}

function describe(entry: SceneDimension): string {
  const rule = describeRule(entry);
  if (rule) return rule;
  const constraint = entry.constraint;
  switch (constraint.type) {
    case "radius":
      return `Radius · ${entityName(scene.value.entityById.get(constraint.targets[0].entityId), scene.value)}`;
    case "diameter":
      return `Diameter · ${entityName(scene.value.entityById.get(constraint.targets[0].entityId), scene.value)}`;
    case "angle":
      return `Angle · ${entityName(scene.value.entityById.get(constraint.targets[0].entityId), scene.value)} to ${entityName(scene.value.entityById.get(constraint.targets[1].entityId), scene.value)}`;
    case "pointLineDistance": {
      const [point, line] = constraint.targets;
      const owner = point.kind === "point" ? ownerOfPoint(point.pointId) : "";
      const target =
        line.kind === "entity"
          ? entityName(scene.value.entityById.get(line.entityId), scene.value)
          : "";
      return `${sizeWord(scene.value, entry)} · ${owner} to ${target}`;
    }
    default: {
      const [first, second] = constraint.targets;
      const line = lineBetween(first.pointId, second.pointId);
      const kind = sizeWord(scene.value, entry);
      if (line) return `${kind} · ${entityName(scene.value.entityById.get(line), scene.value)}`;
      const a = ownerOfPoint(first.pointId);
      const b = ownerOfPoint(second.pointId);
      return `${kind} · ${a === b ? a : `${a} ↔ ${b}`}`;
    }
  }
}

function valueText(entry: SceneDimension) {
  return entry.constraint.type === "angle"
    ? formatNumber(degrees(entry.value), 2)
    : formatNumber(entry.value, 3);
}

function fieldValue(entry: SceneDimension) {
  if (!entry.driving) return `(${valueText(entry)})`;
  return entry.dimension.expression ?? valueText(entry);
}

/** How many other values read a parameter, so renaming or changing it is not a surprise. */
function usage(name: string) {
  const reads = (expression: string | undefined) => {
    if (!expression) return false;
    const parsed = parseParameterExpression(expression);
    return parsed.ok && expressionReferences(parsed.expression).includes(name);
  };
  let count = 0;
  for (const entry of scene.value.dimensions)
    if (entry.dimension.name !== name && reads(entry.dimension.expression)) count += 1;
  for (const spec of scene.value.cornerSpecs.values()) if (reads(spec.expression)) count += 1;
  for (const parameter of scene.value.doc.sketch.parameters ?? [])
    if (parameter.name !== name && reads(parameter.expression)) count += 1;
  return count;
}

function isSelected(id: DimensionId) {
  return studio.selection.value.some((ref) => ref.kind === "dimension" && ref.dimensionId === id);
}

function geometryOf(entry: SceneDimension): EntityId[] {
  const constraint = entry.constraint;
  if (constraint.type === "radius" || constraint.type === "diameter" || constraint.type === "angle")
    return constraint.targets.map((target) => target.entityId);
  const ids = new Set<EntityId>();
  for (const target of constraint.targets) {
    if (target.kind !== "point") continue;
    for (const incidence of scene.value.incidences.get(target.pointId) ?? [])
      if (scene.value.entityById.get(incidence.entityId)?.kind === "line")
        ids.add(incidence.entityId);
  }
  return [...ids];
}

/** For a parameter, "8 corners" or "5 gaps" says more than "Radius · Arc 5". */
function parameterDescription(entry: SceneDimension) {
  const name = entry.dimension.name;
  const followers = scene.value.dimensions.filter(
    (other) => other !== entry && other.dimension.expression?.trim() === name,
  ).length;
  if (entry.constraint.type === "radius")
    return `${followers + 1} corner${followers === 0 ? "" : "s"}`;
  const kind = dimensionKind(scene.value, entry);
  if (kind === "gap" || kind === "width")
    return `${followers + 1} ${kind}${followers === 0 ? "" : "s"}`;
  return describe(entry);
}

/** Values in the parameter table: "corner = 8 · 14 corners". */
const tableRows = computed(() => {
  const table = evaluateParameterTable(scene.value.doc.sketch.parameters);
  return (scene.value.doc.sketch.parameters ?? []).map((parameter) => {
    const corners = [...scene.value.cornerSpecs.entries()].filter(
      ([, spec]) => cornerParameter(spec.expression) === parameter.name,
    );
    const used = usage(parameter.name);
    const plain = !/[^0-9.\s-]/.test(parameter.expression);
    return {
      corners: corners.map(([pointId]) => pointId),
      description:
        corners.length > 0
          ? `${corners.length} corner${corners.length === 1 ? "" : "s"}${used > corners.length ? ` · used ${used}×` : ""}`
          : used > 0
            ? `used ${used}×`
            : "not used yet",
      expression: parameter.expression,
      name: parameter.name,
      value: plain ? null : table.ok ? table.values.get(parameter.name) : undefined,
    };
  });
});

const parameters = computed(() =>
  scene.value.dimensions
    .filter((entry) => entry.dimension.name)
    .map((entry) => ({
      description: parameterDescription(entry),
      entry,
      id: entry.dimension.id,
      name: entry.dimension.name!,
      selected: isSelected(entry.dimension.id),
      unit: entry.constraint.type === "angle" ? "°" : "",
      used: usage(entry.dimension.name!),
    })),
);

const corners = computed(() =>
  cornerGroups(scene.value, cornerPoints(scene.value)).groups.map((group) => ({
    ...group,
    label: group.parameter ?? `R${formatNumber(group.value, 3)}`,
    // A formula shows in the caption; the field holds the value it gives.
    field: group.parameter ?? formatNumber(group.value, 3),
  })),
);

const cornerCount = computed(() =>
  corners.value.reduce((sum, group) => sum + group.pointIds.length, 0),
);

const others = computed(() =>
  scene.value.dimensions
    .filter((entry) => !entry.dimension.name)
    .map((entry) => ({
      description: describe(entry),
      entry,
      id: entry.dimension.id,
      selected: isSelected(entry.dimension.id),
      unit: entry.constraint.type === "angle" ? "°" : "",
    })),
);

const nameDrafts = ref<Record<string, string>>({});

function commitName(id: DimensionId, current: string | undefined) {
  const text = nameDrafts.value[id];
  delete nameDrafts.value[id];
  if (text === undefined || text.trim() === (current ?? "")) return;
  const trimmed = text.trim();
  if (trimmed !== "" && !parameterNamePattern.test(trimmed)) {
    studio.say(
      "Names use letters, digits and _, and start with a letter (e.g. gap, stem_width)",
      "warn",
    );
    return;
  }
  studio.run(
    {
      payload: { dimensionId: id, name: trimmed === "" ? null : trimmed },
      type: "setDimensionParameter",
    },
    trimmed ? `Name ${trimmed}` : "Remove name",
  );
}

function select(id: DimensionId) {
  studio.host.select([{ dimensionId: id, kind: "dimension" }]);
}

function selectCorners(pointIds: readonly PointId[]) {
  studio.host.select(pointIds.map((pointId) => ({ kind: "point" as const, pointId })));
}

function emphasize(ids: readonly EntityId[]) {
  studio.emphasis.value = ids;
}

function emphasizeCorners(pointIds: readonly PointId[]) {
  studio.emphasisPoints.value = pointIds;
}

const shapes = computed(() =>
  scene.value.regions.map((region, index) => ({
    holes: region.holeContourIds.length,
    id: region.id,
    label: `Shape ${index + 1}`,
    selected: studio.selectedRegion.value === region.id,
  })),
);

/** Stroked paths are shapes too; clicking one selects its edges. */
const strokeShapes = computed(() =>
  scene.value.strokes.map(({ path, stroke }, index) => ({
    entityIds: path.entityIds,
    id: stroke.id,
    label: `Stroke ${index + 1}`,
    width: formatNumber(stroke.width),
  })),
);

const counts = computed(() => {
  let edges = 0;
  let helpers = 0;
  for (const entity of scene.value.entities) {
    if (entity.construction) helpers += 1;
    else edges += 1;
  }
  return { edges, helpers };
});

const named = computed(() => scene.value.entities.filter((entity) => entity.label));
</script>

<template>
  <aside class="side left" aria-label="Parameters and shapes">
    <section class="section">
      <h2 class="section-title">
        Parameters <span class="count">{{ tableRows.length + parameters.length }}</span>
      </h2>
      <p v-if="tableRows.length + parameters.length === 0" class="empty-note">
        Name a value to reuse it: type <span class="mono">gap = 10</span> in any dimension or corner
        field. Formulas like <span class="mono">gap * 2</span> follow it.
      </p>
      <ul class="params">
        <li
          v-for="row in tableRows"
          :key="`table-${row.name}`"
          class="param"
          @click="selectCorners(row.corners)"
          @pointerenter="emphasizeCorners(row.corners)"
          @pointerleave="emphasizeCorners([])"
        >
          <div class="param-head">
            <span class="name mono table-name">{{ row.name }}</span>
            <span class="what">{{ row.description }}</span>
          </div>
          <div class="param-value">
            <StudioValueField
              :value="row.expression"
              :label="`${row.name} value`"
              @commit="studio.setNamedValue(row.name, $event)"
              @nudge="
                row.value === null &&
                studio.setNamedValue(
                  row.name,
                  String(Number((Number(row.expression) + $event).toFixed(6))),
                )
              "
            />
            <span v-if="row.value !== null && row.value !== undefined" class="evaluated mono"
              >= {{ formatNumber(row.value, 3) }}</span
            >
          </div>
        </li>
        <li
          v-for="row in parameters"
          :key="row.id"
          class="param"
          :class="{ selected: row.selected, reference: !row.entry.driving }"
          @click="select(row.id)"
          @pointerenter="emphasize(geometryOf(row.entry))"
          @pointerleave="emphasize([])"
        >
          <div class="param-head">
            <input
              class="name mono"
              :value="nameDrafts[row.id] ?? row.name"
              spellcheck="false"
              :aria-label="`Name for ${row.name}`"
              title="Rename. Formulas that use it follow the new name."
              @click.stop
              @input="nameDrafts[row.id] = ($event.target as HTMLInputElement).value"
              @keydown.stop="
                ($event.key === 'Enter' || $event.key === 'Escape') &&
                ($event.target as HTMLInputElement).blur()
              "
              @blur="commitName(row.id, row.name)"
            />
            <span class="what"
              >{{ row.description
              }}<template v-if="row.used"> · used {{ row.used }}×</template></span
            >
          </div>
          <div class="param-value">
            <StudioValueField
              :value="fieldValue(row.entry)"
              :readonly="!row.entry.driving"
              :unit="row.unit"
              :label="`${row.name} value`"
              @commit="studio.setDimension(row.id, $event)"
              @nudge="studio.nudgeDimension(row.id, $event)"
            />
            <span v-if="row.entry.dimension.expression" class="evaluated mono"
              >= {{ valueText(row.entry) }}</span
            >
          </div>
        </li>
      </ul>
    </section>

    <section v-if="corners.length" class="section">
      <h2 class="section-title">Corners <span class="count">{{ cornerCount }}</span></h2>
      <ul class="params">
        <li
          v-for="group in corners"
          :key="group.key"
          class="param corner"
          @click="selectCorners(group.pointIds)"
          @pointerenter="emphasizeCorners(group.pointIds)"
          @pointerleave="emphasizeCorners([])"
        >
          <div class="param-head">
            <span class="corner-label">
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                <path d="M2 12V7a5 5 0 0 1 5-5h5" />
              </svg>
              <span class="mono" :class="{ linked: group.parameter }">{{ group.label }}</span>
            </span>
            <span class="what"
              >{{ group.pointIds.length }} corner{{ group.pointIds.length === 1 ? "" : "s"
              }}<template v-if="group.parameter"> · linked</template
              ><template v-else-if="group.expression"> = {{ group.expression }}</template></span
            >
          </div>
          <div class="param-value">
            <StudioValueField
              :value="group.field"
              :label="`${group.label} radius, ${group.pointIds.length} corners in the mark`"
              @commit="studio.setCorners(group.pointIds, $event)"
              @nudge="
                studio.setCorners(group.pointIds, String(Number((group.value + $event).toFixed(6))))
              "
            />
          </div>
        </li>
      </ul>
      <p class="hint">Type <span class="mono">corner = 5</span> to link a group to one name.</p>
    </section>

    <section v-if="others.length" class="section">
      <h2 class="section-title">Dimensions <span class="count">{{ others.length }}</span></h2>
      <ul class="params">
        <li
          v-for="row in others"
          :key="row.id"
          class="param"
          :class="{ selected: row.selected, reference: !row.entry.driving }"
          @click="select(row.id)"
          @pointerenter="emphasize(geometryOf(row.entry))"
          @pointerleave="emphasize([])"
        >
          <div class="param-head">
            <span class="plain">{{ row.description }}</span>
            <span class="what mono">{{ row.id }}</span>
          </div>
          <div class="param-value">
            <StudioValueField
              :value="fieldValue(row.entry)"
              :readonly="!row.entry.driving"
              :unit="row.unit"
              :label="`${row.id} ${row.description}`"
              @commit="studio.setDimension(row.id, $event)"
              @nudge="studio.nudgeDimension(row.id, $event)"
            />
          </div>
        </li>
      </ul>
    </section>

    <section class="section">
      <h2 class="section-title">
        Shapes <span class="count">{{ shapes.length + strokeShapes.length }}</span>
      </h2>
      <p v-if="shapes.length + strokeShapes.length === 0" class="empty-note">
        Close an outline, then use Fill (B) to turn it into a shape.
      </p>
      <ul class="params">
        <li
          v-for="shape in shapes"
          :key="shape.id"
          class="object"
          :class="{ selected: shape.selected }"
          @click="studio.host.selectRegion(shape.id)"
        >
          <span class="swatch" />
          <span>{{ shape.label }}</span>
          <span v-if="shape.holes" class="what"
            >{{ shape.holes }} hole{{ shape.holes === 1 ? "" : "s" }}</span
          >
        </li>
        <li
          v-for="shape in strokeShapes"
          :key="shape.id"
          class="object"
          @click="
            studio.host.select(
              shape.entityIds.map((entityId) => ({ entityId, kind: 'entity' as const })),
            )
          "
        >
          <span class="swatch stroke" />
          <span>{{ shape.label }}</span>
          <span class="what">{{ shape.width }} wide</span>
        </li>
      </ul>
    </section>

    <section class="section">
      <h2 class="section-title">Geometry</h2>
      <p class="empty-note">
        {{ counts.edges }} edge{{ counts.edges === 1 ? "" : "s" }} · {{ counts.helpers }}
        construction
      </p>
      <ul v-if="named.length" class="params named">
        <li
          v-for="entity in named"
          :key="entity.id"
          class="object"
          @click="studio.host.select([{ entityId: entity.id, kind: 'entity' }])"
        >
          <span>{{ entity.label }}</span>
          <span class="what">{{ entity.kind }}</span>
        </li>
      </ul>
    </section>
  </aside>
</template>

<style scoped>
.params {
  display: grid;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.named {
  margin-top: 8px;
}

.param {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  padding: 5px 6px;
  border-radius: var(--radius-md);
  cursor: pointer;
}

.param:hover,
.object:hover {
  background: var(--hover);
}

.param.selected,
.object.selected {
  background: var(--select-soft);
}

.param-head {
  display: grid;
  min-width: 0;
}

.name {
  width: 100%;
  min-width: 0;
  padding: 1px 4px;
  margin-left: -4px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  font-size: var(--text-body);
  font-weight: 600;
}

.table-name {
  display: block;
  margin-left: 0;
  padding: 1px 0;
  color: var(--select);
}

.name::placeholder {
  color: var(--text-2);
  font-weight: 500;
}

.name:hover {
  border-color: var(--line);
}

.name:focus {
  outline: none;
  border-color: var(--focus);
  background: var(--canvas);
}

.param-value {
  flex-wrap: wrap;
  justify-content: flex-end;
}

.evaluated {
  width: 100%;
  text-align: right;
  font-size: var(--text-micro);
  color: var(--text-3);
}

.what {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-label);
  color: var(--text-3);
}

.param-value {
  display: flex;
  align-items: center;
  gap: 2px;
}

.param-value .value-field {
  width: 84px;
}

.plain {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.corner-label {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-weight: 600;
  font-size: var(--text-body);
}

.corner-label svg path {
  fill: none;
  stroke: var(--text-2);
  stroke-width: 1.6;
  stroke-linecap: round;
}

.corner-label .linked {
  color: var(--select);
}

.hint {
  margin: 8px 6px 0;
  font-size: var(--text-label);
  color: var(--text-3);
}

.object {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  padding: 0 6px;
  border-radius: var(--radius-md);
  cursor: pointer;
}

.object .what {
  margin-left: auto;
}

.swatch {
  width: 12px;
  height: 12px;
  border-radius: var(--radius-xs);
  background: var(--ink);
}

/* A stroke reads as a band, not a filled square. */
.swatch.stroke {
  height: 4px;
  border-radius: var(--radius-xs);
}
</style>
