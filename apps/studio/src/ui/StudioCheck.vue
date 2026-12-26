<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch } from "vue";
import { fitScore } from "../core/fit";
import type { Studio } from "../state/studio";

const props = defineProps<{ studio: Studio }>();
const studio = props.studio;

/** The sizes a mark must survive: favicon, toolbar, list, app icon. */
const sizes = [64, 32, 24, 16];

/** The mark as exported; its default colour (currentColor) reads as ink on each background, as on the canvas. */
const markSrc = computed(() => {
  const svg = studio.svg();
  const on = (ink: string) =>
    `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replaceAll("currentColor", ink))}`;
  return { light: on("#111111"), dark: on("#f5f5f5") };
});

/** The fit to the reference, measured a moment after the last change. */
const fit = shallowRef<number | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
watch(
  [() => studio.doc.value, () => studio.reference.value?.src],
  ([, src]) => {
    clearTimeout(timer);
    if (!src) {
      fit.value = null;
      return;
    }
    timer = setTimeout(() => {
      fitScore(studio.svg(), src)
        .then((score) => (fit.value = score))
        .catch(() => (fit.value = null));
    }, 250);
  },
  { immediate: true },
);
onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
  <aside class="check" aria-label="Small sizes and fit">
    <div v-for="background in ['light', 'dark']" :key="background" class="row" :class="background">
      <figure v-for="size in sizes" :key="size">
        <span class="box" :style="{ width: `${size}px`, height: `${size}px` }">
          <img :src="background === 'dark' ? markSrc.dark : markSrc.light" alt="" />
        </span>
        <figcaption>{{ size }}</figcaption>
      </figure>
    </div>
    <p v-if="fit !== null" class="fit">
      Fit to the reference <b>{{ (fit * 100).toFixed(1) }} %</b>
    </p>
  </aside>
</template>

<style scoped>
.check {
  position: absolute;
  right: 16px;
  bottom: 16px;
  display: grid;
  gap: 6px;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--panel);
  font-size: var(--text-label);
  color: var(--text-2);
}

.row {
  display: flex;
  align-items: flex-end;
  gap: 12px;
  padding: 8px 10px 6px;
  border-radius: var(--radius-md);
}

.row.light {
  background: #ffffff;
  color: #6b6b6b;
}

/* The mark's own colours stay; on dark it is shown as delivered on a dark page. */
.row.dark {
  background: #161616;
  color: #9a9a9a;
}

figure {
  display: grid;
  justify-items: center;
  gap: 4px;
  margin: 0;
}

.box {
  display: flex;
  align-items: center;
  justify-content: center;
}

/* The box is the size; the mark fits inside it at its own proportions. */
.box img {
  display: block;
  max-width: 100%;
  max-height: 100%;
}

figcaption {
  font-variant-numeric: tabular-nums;
}

.fit {
  margin: 0;
  padding: 0 2px;
}

.fit b {
  color: var(--text);
  font-variant-numeric: tabular-nums;
}
</style>
