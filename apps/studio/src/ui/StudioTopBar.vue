<script setup lang="ts">
import { computed, ref } from "vue";
import { currentMode, exportMark, saveProject, setMode } from "../state/operations";
import type { DeckView } from "../state/deckView";
import type { Studio } from "../state/studio";
import StudioAgent from "./StudioAgent.vue";
import StudioIcon from "./StudioIcon.vue";
import StudioMenu from "./StudioMenu.vue";

const props = defineProps<{ studio: Studio; deckView: DeckView; theme: "light" | "dark" }>();
const emit = defineEmits<{ toggleTheme: [] }>();
const studio = props.studio;
const referenceInput = ref<HTMLInputElement | null>(null);

async function openReference(event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return;
  const input = event.target;
  const file = input.files?.[0];
  if (file) await studio.loadReferenceFile(file);
  input.value = "";
}

const mode = computed(() => currentMode(studio));

/** Where the work is kept: the file on disk when there is one; unsaved edits stay in this browser. */
const fileHint = computed(() => {
  const name = studio.file.value?.name;
  if (!studio.autosaved.value)
    return "This browser cannot keep your changes. Save (⌘S) writes them to a file.";
  if (!studio.dirty.value) return name ? `Saved in ${name}` : "Not saved to a file yet";
  return name
    ? `Changes since the last save are kept in this browser. Save (⌘S) writes them to ${name}.`
    : "Changes are kept in this browser. Save (⌘S) writes them to a file.";
});
const saveHint = computed(() => {
  const name = studio.file.value?.name;
  return name
    ? `Save to ${name} (⌘S) · Save as a new file (⇧⌘S)`
    : "Save the project with all rules to a file (⌘S)";
});

const deliverItem = {
  hint: "SVG, PNGs, favicon set, variants and slides in one ZIP",
  id: "deliver",
  key: "⇧⌘E",
  label: "Deliver files…",
};
const markItem = {
  hint: "Shapes and strokes, no construction",
  id: "exportMark",
  key: "⌘E",
  label: "Mark SVG",
};
const exportItems = [deliverItem, markItem];

/** Present shows the decks when the mark has any; Export then offers the slides. */
const decksShown = computed(
  () => mode.value === "present" && props.deckView.decks.value.length > 0,
);
const deckItems = [
  { hint: "The slide on screen", id: "slideSvg", label: "Slide SVG" },
  { hint: "The slide on screen at its own size", id: "slidePng", label: "Slide PNG" },
  { hint: "Every slide of this deck as SVG and PNG", id: "deckZip", label: "All slides (ZIP)" },
  markItem,
  deliverItem,
];

function exportAs(id: string) {
  if (id === "slideSvg") void props.deckView.exportSlide("svg");
  else if (id === "slidePng") void props.deckView.exportSlide("png");
  else if (id === "deckZip") void props.deckView.exportAll();
  else if (id === "deliver") studio.deliverOpen.value = true;
  else exportMark(studio);
}
</script>

<template>
  <header class="top">
    <div class="brand">
      <svg width="22" height="22" viewBox="-39 -39 78 78" aria-hidden="true">
        <path
          fill="currentColor"
          d="M0 -39A39 39 0 0 0 -39 0L-39 9L3 9A6 6 0 1 1 3 21L-39 21L-39 39L0 39A39 39 0 0 0 39 0L39 -9L-3 -9A6 6 0 0 1 -3 -21L39 -21L39 -39L0 -39Z"
        />
      </svg>
      <span class="product">Shape Studio</span>
      <span class="sep">/</span>
      <span class="title" :title="fileHint">{{ studio.doc.value.title }}</span>
      <span v-if="studio.dirty.value" class="edited" :title="fileHint">Edited</span>
    </div>

    <div class="center">
      <button
        class="btn ghost icon"
        :disabled="!studio.canUndo.value"
        :title="studio.undoLabel.value ? `Undo ${studio.undoLabel.value} (⌘Z)` : 'Nothing to undo'"
        @click="studio.undo()"
      >
        <StudioIcon name="undo" :size="17" />
      </button>
      <button
        class="btn ghost icon"
        :disabled="!studio.canRedo.value"
        :title="studio.redoLabel.value ? `Redo ${studio.redoLabel.value} (⇧⌘Z)` : 'Nothing to redo'"
        @click="studio.redo()"
      >
        <StudioIcon name="redo" :size="17" />
      </button>
      <div class="segmented" role="radiogroup" aria-label="Mode">
        <button
          role="radio"
          :aria-checked="mode === 'build'"
          :class="{ on: mode === 'build' }"
          title="Build — draw, modify and tie the mark with rules"
          @click="setMode(studio, 'build')"
        >
          Build
        </button>
        <button
          role="radio"
          :aria-checked="mode === 'preview'"
          :class="{ on: mode === 'preview' }"
          title="Preview (P) — the mark exactly as it exports"
          @click="setMode(studio, 'preview')"
        >
          Preview
        </button>
        <button
          role="radio"
          :aria-checked="mode === 'present'"
          :class="{ on: mode === 'present' }"
          title="Present — slides that show how the mark is built, ready for a client"
          @click="setMode(studio, 'present')"
        >
          Present
        </button>
      </div>
      <button
        v-if="mode === 'preview'"
        class="btn ghost"
        title="Switch the preview background"
        @click="
          studio.settings.previewBackground =
            studio.settings.previewBackground === 'light' ? 'dark' : 'light'
        "
      >
        On {{ studio.settings.previewBackground === "light" ? "light" : "dark" }}
      </button>
    </div>

    <div class="end">
      <StudioAgent :studio="studio" />
      <button
        class="btn ghost icon"
        :title="theme === 'dark' ? 'Light theme' : 'Dark theme'"
        @click="emit('toggleTheme')"
      >
        <StudioIcon :name="theme === 'dark' ? 'sun' : 'moon'" :size="17" />
      </button>
      <button class="btn ghost" title="Start a new mark" @click="studio.newDocument()">
        <StudioIcon name="file" :size="16" /><span class="label">New</span>
      </button>
      <button
        class="btn ghost"
        title="Put an SVG or image under the canvas to trace it. To edit an SVG as shapes, open, drop or paste it."
        @click="referenceInput?.click()"
      >
        <StudioIcon name="eye" :size="16" /><span class="label">Reference</span>
      </button>
      <input
        ref="referenceInput"
        type="file"
        accept=".svg,image/svg+xml,image/png,image/jpeg,image/webp"
        hidden
        @change="openReference"
      />
      <button
        class="btn ghost"
        title="Open a project, or an SVG logo to edit as shapes"
        @click="studio.open()"
      >
        <StudioIcon name="open" :size="16" /><span class="label">Open</span>
      </button>
      <button class="btn ghost" :title="saveHint" @click="saveProject(studio)">
        <StudioIcon name="download" :size="16" /><span class="label">Save</span>
      </button>
      <StudioMenu
        :items="decksShown ? deckItems : exportItems"
        label="Export"
        button-class="btn primary"
        title="Export the mark (⌘E) or deliver every file (⇧⌘E)"
        align="end"
        @pick="exportAs"
      >
        Export ▾
      </StudioMenu>
    </div>
  </header>
</template>

<style scoped>
.top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 10px 0 12px;
  background: var(--panel);
  border-bottom: 1px solid var(--line);
  min-width: 0;
}

.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.product {
  font-weight: 650;
  white-space: nowrap;
}

.sep {
  color: var(--text-3);
}

.title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-2);
}

.edited {
  flex: none;
  color: var(--text-3);
  font-size: var(--text-label);
}

.edited::before {
  content: "— ";
}

.center,
.end {
  display: flex;
  align-items: center;
  gap: 4px;
}

.segmented {
  margin: 0 6px;
}

.segmented button {
  padding: 0 12px;
}

/* Narrow windows keep every action, as an icon with its tooltip. */
@media (max-width: 1100px) {
  .end .label {
    display: none;
  }
}
</style>
