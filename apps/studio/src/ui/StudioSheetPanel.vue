<script setup lang="ts">
import { exportSheet } from "../state/operations";
import { computed, nextTick, watch } from "vue";
import { resolvePresentationStyle, type Presentation } from "@lupinum/shape/export";
import type { DimensionId } from "@lupinum/shape/model";
import { formatNumber } from "../core/geometry";
import { sizeWord } from "../core/layout";
import type { Studio } from "../state/studio";

const props = defineProps<{ studio: Studio }>();

type Preset = NonNullable<Presentation["preset"]>;
const presets: { id: Preset; label: string; note: string }[] = [
  { id: "construction", label: "Construction", note: "Paper, red guides" },
  { id: "technical", label: "Technical", note: "Drawing, title block" },
  { id: "minimal", label: "Minimal", note: "Light, dashed grey" },
  { id: "night", label: "Night", note: "Dark, white mark" },
];

const presentation = computed<Presentation>(
  () => props.studio.doc.value.presentation ?? { preset: "construction" },
);
const style = computed(() => resolvePresentationStyle(presentation.value));
const swatches = computed(() =>
  Object.fromEntries(
    presets.map(({ id }) => {
      const resolved = resolvePresentationStyle({ preset: id });
      return [id, { background: resolved.sheet.background, line: resolved.guides.color }];
    }),
  ),
);

/** A new preset starts clean: its own look, no overrides from the last one. */
function choosePreset(preset: Preset) {
  const { decks } = presentation.value;
  props.studio.setPresentation({ preset, ...(decks ? { decks } : {}) }, "Sheet preset");
}

type Group = "guides" | "dimensions" | "mark";
function setGroup<G extends Group>(group: G, patch: NonNullable<Presentation[G]>) {
  const current = presentation.value;
  props.studio.setPresentation({ ...current, [group]: { ...current[group], ...patch } });
}

function setFrame(patch: Partial<NonNullable<NonNullable<Presentation["sheet"]>["frame"]>>) {
  const current = presentation.value;
  const frame = { ...style.value.sheet.frame, ...current.sheet?.frame, ...patch };
  props.studio.setPresentation({ ...current, sheet: { ...current.sheet, frame } });
}

const labelModes = [
  { id: "value", label: "Value" },
  { id: "name", label: "Name" },
  { id: "nameValue", label: "Name = value" },
  { id: "formula", label: "Formula" },
] as const;
const circleModes = [
  { id: "none", label: "No labels" },
  { id: "radius", label: "Radius" },
  { id: "name", label: "Name" },
  { id: "ratio", label: "Ratio to the smallest (1, 1.62, 2.62 … for golden)" },
] as const;

function setLabelMode(event: Event) {
  const mode = labelModes.find((option) => option.id === valueOf(event));
  if (mode) setGroup("dimensions", { label: mode.id });
}

function setCircleLabels(event: Event) {
  const mode = circleModes.find((option) => option.id === valueOf(event));
  if (mode) props.studio.setPresentation({ ...presentation.value, circleLabels: mode.id });
}

function valueOf(event: Event) {
  const target = event.target;
  return target instanceof HTMLInputElement ||
    target instanceof HTMLSelectElement ||
    target instanceof HTMLTextAreaElement
    ? target.value
    : "";
}

function numberFrom(event: Event) {
  const value = Number(valueOf(event));
  return Number.isFinite(value) && value > 0 ? value : null;
}

function checkedOf(event: Event) {
  return event.target instanceof HTMLInputElement && event.target.checked;
}

/** Every dimension, as the sheet would label it; a checkbox shows or hides it. */
const sheetDimensions = computed(() =>
  props.studio.scene.value.dimensions.map((entry) => ({
    hidden: entry.dimension.sheet?.hidden === true,
    id: entry.dimension.id,
    label: `${entry.dimension.name ?? sizeWord(props.studio.scene.value, entry)} ${formatNumber(entry.value)}`,
  })),
);

function showDimension(dimensionId: DimensionId, shown: boolean) {
  props.studio.run(
    { payload: { dimensionId, hidden: !shown }, type: "setDimensionSheet" },
    shown ? "Show dimension on sheet" : "Hide dimension on sheet",
  );
}

function showAllDimensions(shown: boolean) {
  props.studio.host.runAll(
    sheetDimensions.value
      .filter((dimension) => dimension.hidden === shown)
      .map((dimension) => () => ({
        payload: { dimensionId: dimension.id, hidden: !shown },
        type: "setDimensionSheet" as const,
      })),
    shown ? "Show all dimensions" : "Hide all dimensions",
  );
}

/** Notes on the sheet, in the order they were added. */
const notes = computed(() => props.studio.doc.value.sketch.annotations ?? []);
type Note = (typeof notes.value)[number];

// A note just placed on the sheet opens for writing, its placeholder text selected.
const noteFields = new Map<string, HTMLTextAreaElement>();
function noteField(id: string, element: unknown) {
  if (element instanceof HTMLTextAreaElement) noteFields.set(id, element);
  else noteFields.delete(id);
}
watch(
  () => notes.value.length,
  async (count, before) => {
    if (count <= before) return;
    await nextTick();
    const field = noteFields.get(notes.value.at(-1)!.id);
    field?.focus();
    field?.select();
  },
);
const directions = [
  { label: "↖", x: -1, y: -1 },
  { label: "↑", x: 0, y: -1 },
  { label: "↗", x: 1, y: -1 },
  { label: "←", x: -1, y: 0 },
  { label: "→", x: 1, y: 0 },
  { label: "↙", x: -1, y: 1 },
  { label: "↓", x: 0, y: 1 },
  { label: "↘", x: 1, y: 1 },
] as const;

function noteDistance(note: Note) {
  return Math.round(Math.hypot(note.at.x, note.at.y));
}

function placeNote(note: Note, direction: { x: number; y: number }, distance = noteDistance(note)) {
  const length = Math.hypot(direction.x, direction.y) || 1;
  props.studio.run(
    {
      payload: {
        annotationId: note.id,
        at: { x: (direction.x / length) * distance, y: (direction.y / length) * distance },
      },
      type: "setAnnotation",
    },
    "Place note",
  );
}

function setNoteText(note: Note, text: string) {
  const trimmed = text.trim();
  if (!trimmed || trimmed === note.text) return;
  props.studio.run(
    { payload: { annotationId: note.id, text: trimmed.slice(0, 120) }, type: "setAnnotation" },
    "Note text",
  );
}

function pointsToward(note: Note, direction: { x: number; y: number }) {
  return (
    Math.sign(Math.round(note.at.x)) === direction.x &&
    Math.sign(Math.round(note.at.y)) === direction.y
  );
}

const terminators = [
  { id: "arrow", label: "Arrow" },
  { id: "openArrow", label: "Open" },
  { id: "tick", label: "Tick" },
  { id: "dot", label: "Dot" },
  { id: "none", label: "None" },
] as const;
const dashes = [
  { id: "solid", label: "Solid" },
  { id: "dashed", label: "Dashed" },
  { id: "dotted", label: "Dotted" },
] as const;
const markModes = [
  { id: "solid", label: "Solid" },
  { id: "ghost", label: "Ghost" },
  { id: "outline", label: "Outline" },
] as const;
const frames = [
  { id: "none", label: "None" },
  { id: "border", label: "Border" },
  { id: "title", label: "Title block" },
] as const;
</script>

<template>
  <aside class="side right sheet-panel" aria-label="Sheet style">
    <section class="section">
      <button class="btn ghost back" @click="studio.sheetOpen.value = false">← Slides</button>
      <h2 class="section-title">Technical sheet</h2>
      <div class="presets" role="radiogroup" aria-label="Sheet preset">
        <button
          v-for="preset in presets"
          :key="preset.id"
          role="radio"
          class="preset"
          :class="{ on: style.preset === preset.id }"
          :aria-checked="style.preset === preset.id"
          @click="choosePreset(preset.id)"
        >
          <span
            class="swatch"
            :style="{
              background: swatches[preset.id]!.background,
              borderColor: swatches[preset.id]!.line,
            }"
            ><i :style="{ background: swatches[preset.id]!.line }"
          /></span>
          <span class="name">{{ preset.label }}</span>
          <span class="note">{{ preset.note }}</span>
        </button>
      </div>
    </section>

    <section class="section">
      <h2 class="section-title">Mark</h2>
      <div class="segmented wide" role="radiogroup" aria-label="Mark">
        <button
          v-for="mode in markModes"
          :key="mode.id"
          role="radio"
          :class="{ on: style.mark.mode === mode.id }"
          :aria-checked="style.mark.mode === mode.id"
          @click="setGroup('mark', { mode: mode.id })"
        >
          {{ mode.label }}
        </button>
      </div>
    </section>

    <section class="section">
      <h2 class="section-title">Guides</h2>
      <div class="segmented wide" role="radiogroup" aria-label="Guide line">
        <button
          v-for="dash in dashes"
          :key="dash.id"
          role="radio"
          :class="{ on: style.guides.dash === dash.id }"
          :aria-checked="style.guides.dash === dash.id"
          @click="setGroup('guides', { dash: dash.id })"
        >
          {{ dash.label }}
        </button>
      </div>
      <div class="row">
        <label class="pair">
          <span>Colour</span>
          <input
            type="color"
            :value="style.guides.color"
            aria-label="Guide colour"
            @change="setGroup('guides', { color: valueOf($event) })"
          />
        </label>
        <label class="pair">
          <span>Weight</span>
          <input
            class="field num"
            type="number"
            min="0.1"
            step="0.1"
            :value="style.guides.width"
            aria-label="Guide weight"
            @change="numberFrom($event) && setGroup('guides', { width: numberFrom($event)! })"
          />
        </label>
      </div>
      <label class="check">
        <input
          type="checkbox"
          :checked="style.guides.centers"
          @change="setGroup('guides', { centers: checkedOf($event) })"
        />
        Mark circle centers
      </label>
      <label class="check">
        <input
          type="checkbox"
          :checked="style.guides.centerlines"
          @change="setGroup('guides', { centerlines: checkedOf($event) })"
        />
        Stroke centerlines
      </label>
      <label class="check">
        <input
          type="checkbox"
          :checked="style.guides.handles"
          @change="setGroup('guides', { handles: checkedOf($event) })"
        />
        Anchors and curve handles
      </label>
      <label class="check">
        <input
          type="checkbox"
          :checked="style.guides.outlines"
          @change="setGroup('guides', { outlines: checkedOf($event) })"
        />
        Outlines over the fills
      </label>
    </section>

    <section class="section">
      <h2 class="section-title">Dimensions</h2>
      <span class="label">Ends</span>
      <div class="segmented wide" role="radiogroup" aria-label="Dimension ends">
        <button
          v-for="end in terminators"
          :key="end.id"
          role="radio"
          :class="{ on: style.dimensions.terminator === end.id }"
          :aria-checked="style.dimensions.terminator === end.id"
          @click="setGroup('dimensions', { terminator: end.id })"
        >
          {{ end.label }}
        </button>
      </div>
      <div class="row">
        <label class="pair">
          <span>Label</span>
          <select
            class="field"
            :value="style.dimensions.label"
            aria-label="Dimension label"
            @change="setLabelMode"
          >
            <option v-for="mode in labelModes" :key="mode.id" :value="mode.id">
              {{ mode.label }}
            </option>
          </select>
        </label>
        <label class="pair">
          <span>Text</span>
          <input
            class="field num"
            type="number"
            min="4"
            step="1"
            :value="style.dimensions.textSize"
            aria-label="Dimension text size"
            @change="
              numberFrom($event) && setGroup('dimensions', { textSize: numberFrom($event)! })
            "
          />
        </label>
      </div>
      <div class="row">
        <label class="pair">
          <span>Colour</span>
          <input
            type="color"
            :value="style.dimensions.color"
            aria-label="Dimension colour"
            @change="setGroup('dimensions', { color: valueOf($event), textColor: valueOf($event) })"
          />
        </label>
        <label class="pair">
          <span>Unit</span>
          <input
            class="field"
            maxlength="8"
            :value="style.dimensions.unit"
            placeholder="none"
            aria-label="Dimension unit"
            @change="setGroup('dimensions', { unit: valueOf($event) })"
          />
        </label>
      </div>
    </section>

    <section class="section">
      <h2 class="section-title">Measure</h2>
      <label class="check">
        <input
          type="checkbox"
          :checked="style.dimensions.overall"
          @change="setGroup('dimensions', { overall: checkedOf($event) })"
        />
        Overall width and height
      </label>
      <label class="check">
        <input
          type="checkbox"
          :checked="style.dimensions.strokeWidths"
          @change="setGroup('dimensions', { strokeWidths: checkedOf($event) })"
        />
        Stroke widths
      </label>
      <label class="check">
        <input
          type="checkbox"
          :checked="style.dimensions.arcAngles"
          @change="setGroup('dimensions', { arcAngles: checkedOf($event) })"
        />
        Arc angles
      </label>
    </section>

    <section v-if="sheetDimensions.length" class="section">
      <h2 class="section-title">
        On the sheet
        <span class="count"
          >{{ sheetDimensions.filter((dimension) => !dimension.hidden).length }} of
          {{ sheetDimensions.length }}</span
        >
      </h2>
      <div class="all">
        <button class="btn ghost" @click="showAllDimensions(true)">Show all</button>
        <button class="btn ghost" @click="showAllDimensions(false)">Hide all</button>
      </div>
      <label v-for="dimension in sheetDimensions" :key="dimension.id" class="check">
        <input
          type="checkbox"
          :checked="!dimension.hidden"
          @change="showDimension(dimension.id, checkedOf($event))"
        />
        {{ dimension.label }}
      </label>
    </section>

    <section class="section">
      <h2 class="section-title">Notes <span class="count">{{ notes.length }}</span></h2>
      <p v-if="notes.length === 0" class="empty-note">
        Pick Note in the toolbar, then click a point of the mark. Drag a note on the sheet to move
        it; click a dimension there to hide it.
      </p>
      <div v-for="(note, index) in notes" :key="note.id" class="note">
        <textarea
          :ref="(element) => noteField(note.id, element)"
          class="field note-text"
          rows="2"
          maxlength="120"
          :value="note.text"
          :aria-label="`Note ${index + 1} text`"
          @change="setNoteText(note, valueOf($event))"
        />
        <div class="note-place">
          <div class="pad" role="group" :aria-label="`Note ${index + 1} direction`">
            <button
              v-for="direction in directions"
              :key="direction.label"
              class="btn icon"
              :class="{ on: pointsToward(note, direction) }"
              :aria-label="`Place note ${index + 1} ${direction.label}`"
              @click="placeNote(note, direction)"
            >
              {{ direction.label }}
            </button>
          </div>
          <label class="pair">
            <span>Distance</span>
            <input
              class="field num"
              type="number"
              min="10"
              step="10"
              :value="noteDistance(note)"
              :aria-label="`Note ${index + 1} distance`"
              @change="
                numberFrom($event) &&
                placeNote(
                  note,
                  { x: Math.sign(note.at.x), y: Math.sign(note.at.y) },
                  numberFrom($event)!,
                )
              "
            />
          </label>
          <button
            class="btn ghost"
            @click="
              studio.run(
                { payload: { annotationId: note.id }, type: 'deleteAnnotation' },
                'Delete note',
              )
            "
          >
            Delete
          </button>
        </div>
      </div>
    </section>

    <section class="section">
      <h2 class="section-title">Circles</h2>
      <select
        class="field"
        :value="style.circleLabels"
        aria-label="Circle labels"
        @change="setCircleLabels"
      >
        <option v-for="mode in circleModes" :key="mode.id" :value="mode.id">
          {{ mode.label }}
        </option>
      </select>
    </section>

    <section class="section">
      <h2 class="section-title">Frame</h2>
      <div class="segmented wide" role="radiogroup" aria-label="Frame">
        <button
          v-for="frame in frames"
          :key="frame.id"
          role="radio"
          :class="{ on: style.sheet.frame.kind === frame.id }"
          :aria-checked="style.sheet.frame.kind === frame.id"
          @click="setFrame({ kind: frame.id })"
        >
          {{ frame.label }}
        </button>
      </div>
      <template v-if="style.sheet.frame.kind === 'title'">
        <input
          v-for="key in ['title', 'subtitle', 'author', 'date'] as const"
          :key="key"
          class="field frame-field"
          maxlength="80"
          :value="style.sheet.frame[key]"
          :placeholder="
            key === 'title' ? studio.doc.value.title : key[0]!.toUpperCase() + key.slice(1)
          "
          :aria-label="`Frame ${key}`"
          @change="setFrame({ [key]: valueOf($event) })"
        />
      </template>
    </section>

    <section class="section">
      <button
        class="btn primary export"
        title="The technical sheet at its own size"
        @click="exportSheet(studio)"
      >
        Export sheet SVG
      </button>
    </section>
  </aside>
</template>

<style scoped>
.presets {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}

.preset {
  display: grid;
  grid-template-columns: 22px 1fr;
  grid-template-rows: auto auto;
  column-gap: 8px;
  align-items: center;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--panel);
  text-align: left;
  cursor: pointer;
}

.preset:hover {
  background: var(--hover);
}

.preset.on {
  border-color: var(--text);
  box-shadow: inset 0 0 0 1px var(--text);
}

.swatch {
  grid-row: 1 / 3;
  position: relative;
  width: 22px;
  height: 22px;
  border: 1px solid;
  border-radius: var(--radius-sm);
  overflow: hidden;
}

.swatch i {
  position: absolute;
  inset: 50% -2px auto;
  height: 1px;
  transform: rotate(-35deg);
}

.name {
  font-size: var(--text-body);
  font-weight: 600;
}

.note {
  font-size: var(--text-label);
  color: var(--text-3);
}

.segmented.wide {
  width: 100%;
}

.segmented.wide button {
  flex: 1;
  min-width: 0;
  padding: 0 2px;
  font-size: var(--text-body);
}

.row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-top: 8px;
}

.pair {
  display: grid;
  gap: 3px;
  color: var(--text-2);
  font-size: var(--text-body);
}

.pair input[type="color"] {
  width: 100%;
  height: 28px;
  padding: 2px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--panel);
}

.num {
  font-variant-numeric: tabular-nums;
}

.label {
  display: block;
  margin-bottom: 4px;
  color: var(--text-2);
  font-size: var(--text-body);
}

.check {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  color: var(--text-2);
  font-size: var(--text-body);
}

.all {
  display: flex;
  gap: 4px;
  margin-bottom: 2px;
}

.note {
  display: grid;
  gap: 6px;
  padding: 8px 0;
  border-top: 1px solid var(--line);
}

.note-text {
  height: auto;
  min-height: 44px;
  padding: 6px 8px;
  resize: vertical;
  font: inherit;
}

.note-place {
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: end;
  gap: 8px;
}

/* Eight directions around an empty centre, like a compass. */
.pad {
  display: grid;
  grid-template-columns: repeat(3, 24px);
  gap: 2px;
}

.pad .btn.icon {
  width: 24px;
  height: 24px;
  font-size: var(--text-body);
}

.pad .btn.icon:nth-child(5) {
  grid-column: 3;
}

.pad .btn.on {
  background: var(--active-bg);
  border-color: var(--active-bg);
  color: var(--active-fg);
}

.frame-field {
  margin-top: 6px;
}

.back {
  margin: -4px 0 8px -8px;
}

.export {
  width: 100%;
  justify-content: center;
}
</style>
