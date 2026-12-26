<script setup lang="ts">
import { computed } from "vue";

import type { StudioIconName } from "./icons";

export type { StudioIconName };

const props = withDefaults(defineProps<{ name: StudioIconName; size?: number }>(), { size: 20 });

// 24×24 strokes drawn for this app; CAD-specific tools have no stock icon.
const paths: Record<StudioIconName, string> = {
  arc: "M5 18a9 9 0 0 1 14-10|M5 18h0|M19 8h0",
  check: "M5 12.5l4.5 4.5L19 7.5",
  circle: "M12 4a8 8 0 1 0 0.01 0Z|M12 12h0",
  close: "M6 6l12 12|M18 6L6 18",
  command: "M8 9l3 3-3 3|M13 15h4",
  copy: "M8.5 8.5h10v10h-10z|M5.5 15.5v-10h10",
  rotate: "M19 12a7 7 0 1 1-2.05-4.95|M19.5 4v4h-4|M12 12h0",
  scale: "M4 20h8v-8H4z|M12 4h8v8|dash:M12 12l8-8|M15.5 4H20v4.5",
  dimension: "M4 8v8|M20 8v8|M4 12h16|M7 10l-3 2 3 2|M17 10l3 2-3 2",
  download: "M12 4v11|M7.5 10.5L12 15l4.5-4.5|M5 19h14",
  extend: "M4 17L14 7|M14 7l2.5-2.5|M18 3.5v8|dash:M14 7l6-6",
  eye: "M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z|M12 9.5a2.5 2.5 0 1 0 0.01 0Z",
  file: "M6.5 3.5h7l4 4v13h-11z|M13.5 3.5v4h4",
  fill: "M5 5h14v14H5z|fill:M5 5h14v14H5z",
  stroke:
    "M3.5 12c4.5-8 12.5-8 17 0|M3.5 18c4.5-8 12.5-8 17 0|M3.5 12v6|M20.5 12v6|dash:M3.5 15c4.5-8 12.5-8 17 0",
  fillet: "M5 20V13a8 8 0 0 1 8-8h6|dash:M5 5v8|dash:M5 5h8",
  fit: "M4 9V4h5|M20 9V4h-5|M4 15v5h5|M20 15v5h-5|M9 9h6v6H9z",
  helper: "dash:M2 20L22 4|M9 14.5h0|M15 9.5h0",
  helperMode: "dash:M4 20L20 4|M4 12h7|M12 20v-7",
  line: "M5 19L19 5|M5 19h0|M19 5h0",
  lock: "M7 11V8a5 5 0 0 1 10 0v3|M5.5 11h13v9h-13z",
  mirror: "dash:M12 3v18|M9 7L4 17h5z|M15 7l5 10h-5z",
  moon: "M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z",
  move: "M12 3v18|M3 12h18|M9.5 5.5L12 3l2.5 2.5|M9.5 18.5L12 21l2.5-2.5|M5.5 9.5L3 12l2.5 2.5|M18.5 9.5L21 12l-2.5 2.5",
  offset: "M4 19V9a5 5 0 0 1 5-5h11|M8 19v-9a2 2 0 0 1 2-2h10",
  pen: "M4 20c3-9 7-13 16-16|M4 20h0|M20 4h0|dash:M4 20l5-11|dash:M20 4L9 9",
  note: "M4 20l6-6|M4 20h0|M10 14h10v-8H10z|M13 9h4|M13 12h2",
  golden: "M3 6h18v12H3z|M15 6v12|M15 10.5h6|M15 18a12 12 0 0 1-12-12|M21 10.5a6 6 0 0 0-6-4.5",
  open: "M3.5 7.5v11h17v-9h-9l-2-2z",
  plus: "M12 5v14|M5 12h14",
  play: "M8 5.5v13l10.5-6.5z",
  previous: "M15 6l-6 6 6 6",
  next: "M9 6l6 6-6 6",
  redo: "M15 5l4 4-4 4|M19 9H9a5 5 0 0 0 0 10h3",
  rectangle: "M4.5 6.5h15v11h-15z",
  relations: "M4 7h6|M4 12h6|M14 5v14|M20 5v14|M14 12h6",
  select: "M5.5 3.5l13 7-5.5 1.8-2.3 5.7z",
  split: "M3 18L10 11|M14 13l7-7|M10.5 7.5l3 9",
  sun: "M12 8a4 4 0 1 0 0.01 0Z|M12 2.5v2|M12 19.5v2|M2.5 12h2|M19.5 12h2|M5.3 5.3l1.4 1.4|M17.3 17.3l1.4 1.4|M5.3 18.7l1.4-1.4|M17.3 6.7l1.4-1.4",
  trash: "M5 7h14|M10 7V4.5h4V7|M7 7l1 13h8l1-13",
  trim: "M4 20L20 4|M4 4l6 6|dash:M14 14l6 6",
  undo: "M9 5L5 9l4 4|M5 9h10a5 5 0 0 1 0 10h-3",
};

const parts = computed(() =>
  paths[props.name].split("|").map((part) => {
    if (part.startsWith("dash:")) return { d: part.slice(5), kind: "dash" as const };
    if (part.startsWith("fill:")) return { d: part.slice(5), kind: "fill" as const };
    return { d: part, kind: "stroke" as const };
  }),
);
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <template v-for="(part, index) in parts" :key="index">
      <path
        v-if="part.kind === 'fill'"
        :d="part.d"
        fill="currentColor"
        fill-opacity="0.22"
        stroke="none"
      />
      <path
        v-else-if="part.kind === 'dash'"
        :d="part.d"
        stroke-dasharray="2.2 2.4"
        opacity="0.75"
      />
      <path v-else :d="part.d" />
    </template>
  </svg>
</template>
