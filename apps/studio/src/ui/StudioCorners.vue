<script setup lang="ts">
import { computed } from "vue";
import type { PointId } from "@lupinum/shape/model";
import { cornerGroups } from "../core/corners";
import { formatNumber } from "../core/geometry";
import type { Studio } from "../state/studio";
import StudioValueField from "./StudioValueField.vue";

/**
 * Corner radii of a shape or a selection, grouped by value or parameter.
 * Sharp corners count too: typing a radius rounds them, as on a Figma shape.
 */
const props = defineProps<{ studio: Studio; pointIds: readonly PointId[] }>();
const studio = props.studio;

const split = computed(() => cornerGroups(studio.scene.value, props.pointIds));
const groups = computed(() =>
  split.value.groups.map((group) => ({
    ...group,
    // Clamped on a short edge: say so, since the drawn corner is smaller than asked.
    clamped: group.pointIds.some((pointId) => studio.scene.value.roundings.get(pointId)?.clamped),
    field: group.parameter ?? group.expression ?? formatNumber(group.value, 3),
    label: group.parameter ?? group.expression ?? `R${formatNumber(group.value, 3)}`,
  })),
);
const sharp = computed(() => split.value.sharp);
const rows = computed(() => groups.value.length + (sharp.value.length ? 1 : 0));

function nudge(group: { pointIds: readonly PointId[]; value: number }, step: number) {
  const next = Number((group.value + step).toFixed(6));
  if (next > 0) studio.setCorners(group.pointIds, String(next));
}

function emphasize(pointIds: readonly PointId[]) {
  studio.emphasisPoints.value = pointIds;
}
</script>

<template>
  <section v-if="pointIds.length" class="section">
    <h2 class="section-title">Corners <span class="count">{{ pointIds.length }}</span></h2>
    <ul class="list">
      <li
        v-for="group in groups"
        :key="group.key"
        class="corner-row"
        @pointerenter="emphasize(group.pointIds)"
        @pointerleave="emphasize([])"
      >
        <span class="mono corner-name" :class="{ linked: group.parameter }">{{ group.label }}</span>
        <span class="muted">×{{ group.pointIds.length }}</span>
        <StudioValueField
          class="grow-field"
          :value="group.field"
          :label="`Radius of the ${group.pointIds.length === 1 ? 'selected corner' : `${group.pointIds.length} selected corners`}`"
          @commit="studio.setCorners(group.pointIds, $event)"
          @nudge="nudge(group, $event)"
        />
        <span
          v-if="group.clamped"
          class="clamped"
          title="The edge is too short for this radius; the corner draws smaller"
        >
          Limited by a short edge
        </span>
      </li>
      <li
        v-if="sharp.length"
        class="corner-row"
        @pointerenter="emphasize(sharp)"
        @pointerleave="emphasize([])"
      >
        <span class="mono corner-name">Sharp</span>
        <span class="muted">×{{ sharp.length }}</span>
        <StudioValueField
          class="grow-field"
          value=""
          placeholder="Round · e.g. 8"
          :label="`Round ${sharp.length === 1 ? 'the selected sharp corner' : `${sharp.length} selected sharp corners`}`"
          @commit="studio.setCorners(sharp, $event)"
        />
      </li>
    </ul>
    <div v-if="rows > 1" class="corner-all">
      <StudioValueField
        value=""
        placeholder="All corners · e.g. corner = 5"
        label="Radius for every selected corner"
        @commit="studio.setCorners(pointIds, $event)"
      />
    </div>
  </section>
</template>

<style scoped>
.list {
  display: grid;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.corner-row {
  display: grid;
  grid-template-columns: minmax(44px, auto) auto 1fr;
  align-items: center;
  gap: 8px;
  min-height: 30px;
  padding: 0 2px 0 4px;
  border-radius: var(--radius-md);
}

.corner-row:hover {
  background: var(--hover);
}

.corner-name {
  font-weight: 600;
}

.corner-name.linked {
  color: var(--select);
}

.muted {
  color: var(--text-3);
  font-size: var(--text-body);
}

.clamped {
  grid-column: 1 / -1;
  padding: 0 0 4px;
  color: var(--warn, var(--text-3));
  font-size: var(--text-label);
}

.corner-all {
  margin-top: 8px;
}

.corner-all .value-field {
  width: 100%;
}
</style>
