<script setup lang="ts">
import type { AnnotationId, DimensionId, PointId } from "@lupinum/shape/model";
import { computed, ref } from "vue";
import { defaultNoteOffset } from "../core/tools/noteTool";
import type { Studio } from "../state/studio";

const props = defineProps<{ studio: Studio }>();
const studio = props.studio;

const stage = ref<HTMLElement | null>(null);
const page = ref<HTMLElement | null>(null);

/** How close, in screen pixels, a click must be to a point to pin a note on it. */
const reach = 14;

const placingNote = computed(() => studio.tool.value.id === "note");

type Drag = {
  readonly annotationId: AnnotationId;
  readonly group: SVGGElement;
  readonly from: DOMPoint;
  readonly at: { readonly x: number; readonly y: number };
  moved: { x: number; y: number };
};
let drag: Drag | null = null;

/** The pointer in sheet units, through the SVG's own letterboxing. */
function sheetPoint(event: PointerEvent): DOMPoint | null {
  const svg = page.value?.querySelector("svg");
  const matrix = svg?.getScreenCTM();
  if (!svg || !matrix) return null;
  return new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
}

function pixelsPerUnit() {
  return page.value?.querySelector("svg")?.getScreenCTM()?.a ?? 1;
}

/** The mark's point nearest to the pointer, within reach. */
function nearestPoint(event: PointerEvent): { id: PointId; x: number; y: number } | null {
  const at = sheetPoint(event);
  if (!at) return null;
  const scale = studio.sheet.value.scale;
  const limit = reach / pixelsPerUnit();
  let best: { id: PointId; x: number; y: number; distance: number } | null = null;
  for (const point of studio.doc.value.sketch.points) {
    const distance = Math.hypot(point.x * scale - at.x, point.y * scale - at.y);
    if (distance <= limit && (!best || distance < best.distance))
      best = { distance, id: point.id, x: point.x * scale, y: point.y * scale };
  }
  return best;
}

const hover = ref<{ left: number; top: number } | null>(null);

function onMove(event: PointerEvent) {
  if (drag) {
    const at = sheetPoint(event);
    if (!at) return;
    drag.moved = { x: at.x - drag.from.x, y: at.y - drag.from.y };
    drag.group.setAttribute("transform", `translate(${drag.moved.x} ${drag.moved.y})`);
    return;
  }
  if (!placingNote.value) {
    hover.value = null;
    return;
  }
  const point = nearestPoint(event);
  const svg = page.value?.querySelector("svg");
  const matrix = svg?.getScreenCTM();
  const box = stage.value?.getBoundingClientRect();
  if (!point || !matrix || !box) {
    hover.value = null;
    return;
  }
  const screen = new DOMPoint(point.x, point.y).matrixTransform(matrix);
  hover.value = { left: screen.x - box.left, top: screen.y - box.top };
}

function onDown(event: PointerEvent) {
  if (event.button !== 0) return;
  const target = event.target instanceof Element ? event.target : null;
  if (placingNote.value) {
    const point = nearestPoint(event);
    if (!point) {
      studio.say("A note points at a point of the mark: click on or near one", "warn");
      return;
    }
    const result = studio.run(
      {
        payload: { at: defaultNoteOffset, target: point.id, text: "Note" },
        type: "createAnnotation",
      },
      "Note",
    );
    hover.value = null;
    if (result.status === "committed") {
      studio.say("Note added. Write it in the panel; drag it on the sheet to place it.", "success");
      studio.setTool("select");
    }
    return;
  }
  const note = target?.closest<SVGGElement>("g.annotation[data-annotation-id]");
  const from = sheetPoint(event);
  const id = note?.dataset.annotationId;
  const existing = studio.doc.value.sketch.annotations?.find((entry) => entry.id === id);
  if (note && from && existing) {
    drag = { annotationId: existing.id, at: existing.at, from, group: note, moved: { x: 0, y: 0 } };
    stage.value?.setPointerCapture(event.pointerId);
    return;
  }
  // Automatic sizes come from a switch under Measure, not from a dimension of the mark.
  const automatic = target?.closest<SVGGElement>(
    "g.stroke-width, g.arc-angle, g.overall-width, g.overall-height",
  );
  if (automatic) {
    const where = automatic.classList.contains("stroke-width")
      ? "Stroke widths"
      : automatic.classList.contains("arc-angle")
        ? "Arc angles"
        : "Overall width and height";
    studio.say(`This size is automatic: turn off ${where} under Measure to hide it.`, "info");
    return;
  }
  const dimension = target?.closest<SVGGElement>("g.dimension[data-dimension-id]");
  const dimensionId = dimension?.dataset.dimensionId;
  const entry = studio.doc.value.sketch.dimensions.find(
    (candidate) => candidate.id === dimensionId,
  );
  if (entry) hideDimension(entry.id);
}

function hideDimension(dimensionId: DimensionId) {
  const result = studio.run(
    { payload: { dimensionId, hidden: true }, type: "setDimensionSheet" },
    "Hide on sheet",
  );
  if (result.status === "committed")
    studio.say("Hidden on the sheet. Show it again under On the sheet.", "info");
}

function onUp() {
  if (!drag) return;
  const { annotationId, at, group, moved } = drag;
  drag = null;
  group.removeAttribute("transform");
  if (Math.hypot(moved.x, moved.y) < 1) return;
  studio.run(
    {
      payload: { annotationId, at: { x: at.x + moved.x, y: at.y + moved.y } },
      type: "setAnnotation",
    },
    "Move note",
  );
}
</script>

<template>
  <!-- The engine's sheet SVG, exactly as it exports; it scales to fit the stage. -->
  <div
    ref="stage"
    class="stage sheet-stage"
    :class="{ placing: placingNote }"
    aria-label="Presentation sheet"
    @pointermove="onMove"
    @pointerdown="onDown"
    @pointerup="onUp"
    @pointercancel="onUp"
    @pointerleave="hover = null"
  >
    <div ref="page" class="page" v-html="studio.sheet.value.svg" />
    <span
      v-if="hover"
      class="snap-mark"
      :style="{ left: `${hover.left}px`, top: `${hover.top}px` }"
      aria-hidden="true"
    />
    <p v-if="studio.sheet.value.warnings.length" class="sheet-warnings">
      {{ studio.sheet.value.warnings.join(" · ") }}
    </p>
  </div>
</template>

<style scoped>
.sheet-stage {
  position: relative;
  min-height: 0;
  min-width: 0;
  padding: 40px;
  background: var(--canvas);
  overflow: hidden;
}

.sheet-stage.placing {
  cursor: crosshair;
}

.page {
  width: 100%;
  height: 100%;
}

/* The SVG letterboxes itself; the shadow follows the painted page, not the box. */
.page :deep(svg) {
  display: block;
  width: 100%;
  height: 100%;
  filter: var(--shadow-paper);
}

/* Dimensions hide with a click; notes move with a drag. */
.sheet-stage:not(.placing) .page :deep(g.dimension),
.sheet-stage:not(.placing) .page :deep(g.stroke-width),
.sheet-stage:not(.placing) .page :deep(g.arc-angle),
.sheet-stage:not(.placing) .page :deep(g[class^="overall-"]) {
  cursor: pointer;
}

.sheet-stage:not(.placing) .page :deep(g.dimension:hover) {
  opacity: 0.45;
}

.sheet-stage:not(.placing) .page :deep(g.annotation) {
  cursor: move;
}

.snap-mark {
  position: absolute;
  width: 12px;
  height: 12px;
  margin: -6px 0 0 -6px;
  border: 2px solid var(--focus);
  border-radius: 50%;
  pointer-events: none;
}

.sheet-warnings {
  position: absolute;
  left: 16px;
  bottom: 12px;
  margin: 0;
  color: var(--text-3);
  font-size: var(--text-body);
}
</style>
