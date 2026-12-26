<script setup lang="ts">
import { computed, ref } from "vue";
import { formatNumber } from "../core/geometry";
import { commandSuggestions, runCommandLine } from "../state/commandLine";
import { currentMode, toolOperation } from "../state/operations";
import type { Studio } from "../state/studio";
import StudioIcon from "./StudioIcon.vue";

const props = defineProps<{ studio: Studio }>();
const studio = props.studio;
const input = ref<HTMLInputElement | null>(null);
const text = ref("");

/** The operation's label, so the prompt bar and the toolbar say the same name. */
const toolName = computed(() => {
  const tool = studio.tool.value;
  return tool.id === "relation" ? tool.title : (toolOperation(tool.id)?.label ?? tool.title);
});

/** In Present, Select works on the slides (or the technical sheet), not the geometry. */
const promptText = computed(() => {
  if (currentMode(studio) !== "present" || studio.tool.value.id !== "select")
    return studio.prompt.value;
  if (studio.sheetOpen.value)
    return "Click a dimension to hide it · drag a note to move it · Note pins a new one";
  return studio.doc.value.presentation?.decks?.length
    ? "← → move between slides · ↵ or double-click plays the deck · Esc goes back to Build"
    : "Pick a look: Studio builds a first deck from the mark";
});
/** Snapping and canvas display only mean something while building. */
const building = computed(() => currentMode(studio) === "build");
const options = computed(() => {
  void studio.toolVersion.value;
  return studio.tool.value.options();
});

function setOption(key: string, value: string) {
  studio.tool.value.setOption(key, value);
  studio.bumpTool();
}

/** What the next Esc does, so backing out is never a guess. */
const escapeHint = computed(() => {
  void studio.toolVersion.value;
  const tool = studio.tool.value;
  if (tool.id === "select") return "";
  // A tool in the middle of a step ends that step first.
  return tool.anchor() !== undefined || tool.fields().length > 0 ? "Esc: end step" : "Esc: Select";
});
const suggestions = computed(() => commandSuggestions(text.value));

const status = computed(() => {
  const analysis = studio.scene.value.analysis;
  switch (analysis.status) {
    case "empty":
      return { text: "Empty", tone: "muted" };
    case "fully-constrained":
      return { text: "Fully defined", tone: "success" };
    case "under-constrained":
      return studio.scene.value.positionOnly
        ? { text: "Defined", tone: "success" }
        : { text: `${analysis.degreesOfFreedom} free`, tone: "free" };
    case "conflicting":
      return { text: "Conflict", tone: "conflict" };
    default:
      return { text: "Unsolved", tone: "conflict" };
  }
});

const coordinates = computed(() => {
  const point = studio.pointer.value?.snap.point ?? studio.pointer.value?.world;
  return point ? `${formatNumber(point.x, 2)}, ${formatNumber(point.y, 2)}` : "–";
});

function submit() {
  const result = runCommandLine(studio, text.value);
  if (!result.ok && result.message) studio.say(result.message, "error");
  text.value = "";
  input.value?.blur();
}

function onKey(event: KeyboardEvent) {
  event.stopPropagation();
  if (event.key === "Enter") {
    event.preventDefault();
    submit();
  } else if (event.key === "Escape") {
    text.value = "";
    input.value?.blur();
  } else if (event.key === "Tab" && suggestions.value[0]) {
    event.preventDefault();
    text.value = `${suggestions.value[0]} `;
  }
}

function focus(initial = "") {
  text.value = initial;
  input.value?.focus();
}

function toggle(key: "snap" | "tracking" | "grid") {
  studio.settings[key] = !studio.settings[key];
  studio.saveSettings();
}

defineExpose({ focus });
</script>

<template>
  <footer class="bottom">
    <div class="prompt">
      <span class="tool">{{ toolName }}</span>
      <span class="prompt-text">{{ promptText }}</span>
      <div
        v-for="option in options"
        :key="option.key"
        class="segmented options"
        role="radiogroup"
        :aria-label="option.label"
      >
        <button
          v-for="choice in option.choices"
          :key="choice.value"
          role="radio"
          :aria-checked="option.value === choice.value"
          :class="{ on: option.value === choice.value }"
          :title="choice.hint"
          @click="setOption(option.key, choice.value)"
        >
          {{ choice.label }}
        </button>
      </div>
      <span v-if="escapeHint" class="escape-hint">{{ escapeHint }}</span>
    </div>
    <div class="command">
      <StudioIcon name="command" :size="15" />
      <input
        ref="input"
        v-model="text"
        class="mono"
        placeholder="Type a command · line, fillet 8, d3 = 40"
        aria-label="Command line"
        @keydown="onKey"
      />
      <span v-if="suggestions.length" class="suggest mono">{{ suggestions.join(" · ") }}</span>
      <span v-else class="kbd">/</span>
    </div>
    <div class="status-group">
      <span class="solve" :class="status.tone"><span class="dot" />{{ status.text }}</span>
      <template v-if="building">
        <button
          class="toggle"
          :class="{ on: studio.settings.snap }"
          :aria-pressed="studio.settings.snap"
          title="Snap to points, edges and intersections (hold ⌘ or Ctrl to place freely)"
          @click="toggle('snap')"
        >
          Snap
        </button>
        <button
          class="toggle"
          :class="{ on: studio.settings.tracking }"
          :aria-pressed="studio.settings.tracking"
          title="Tracking lines from points you hover"
          @click="toggle('tracking')"
        >
          Track
        </button>
        <button
          class="toggle"
          :class="{ on: studio.settings.grid }"
          :aria-pressed="studio.settings.grid"
          title="Snap to the grid"
          @click="toggle('grid')"
        >
          Grid
        </button>
        <button
          v-if="studio.symmetryAxis.value"
          class="toggle on"
          aria-pressed="true"
          title="Drawing symmetric: new edges are mirrored across the axis. Click to stop."
          @click="studio.setSymmetryAxis(null)"
        >
          Symmetric ✕
        </button>
        <button
          class="toggle"
          :class="{ on: studio.settings.allRelations }"
          :aria-pressed="studio.settings.allRelations"
          title="Show every relation (F8). Otherwise they show with the geometry you point at."
          @click="studio.settings.allRelations = !studio.settings.allRelations"
        >
          Relations
        </button>
        <button
          class="toggle"
          :class="{ on: studio.settings.allDimensions }"
          :aria-pressed="studio.settings.allDimensions"
          title="Show every dimension (F9). Otherwise they show with the geometry you point at."
          @click="studio.settings.allDimensions = !studio.settings.allDimensions"
        >
          Dimensions
        </button>
        <span class="coords mono">{{ coordinates }}</span>
        <button class="btn ghost icon" title="Zoom to fit (⇧1)" @click="studio.fit()">
          <StudioIcon name="fit" :size="16" />
        </button>
      </template>
    </div>
  </footer>
</template>

<style scoped>
.bottom {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(220px, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 0 6px 0 10px;
  background: var(--panel);
  border-top: 1px solid var(--line);
  min-width: 0;
}

.prompt {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.tool {
  flex: none;
  padding: 1px 8px;
  border-radius: var(--radius-full);
  background: var(--active-bg);
  color: var(--active-fg);
  font-size: var(--text-label);
  font-weight: 600;
}

.options {
  flex: none;
  padding: 1px;
}

.options button {
  height: 20px;
  padding: 0 7px;
  font-size: var(--text-body);
}

.escape-hint {
  flex: none;
  font-size: var(--text-label);
  color: var(--text-3);
}

.prompt-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text);
}

.command {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 6px 0 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--canvas);
  color: var(--text-3);
  min-width: 0;
}

.command:focus-within {
  border-color: var(--focus);
}

.command input {
  flex: 1;
  min-width: 0;
  height: 100%;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text);
  font-size: var(--text-body);
}

.suggest {
  font-size: var(--text-label);
  white-space: nowrap;
}

.status-group {
  display: flex;
  align-items: center;
  gap: 4px;
}

.solve {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-right: 6px;
  font-weight: 600;
  white-space: nowrap;
}

.solve .dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--text-3);
}

.solve.success {
  color: var(--success);
}
.solve.success .dot {
  background: var(--success);
}
.solve.free {
  color: var(--free);
}
.solve.free .dot {
  background: var(--free);
}
.solve.conflict {
  color: var(--conflict);
}
.solve.conflict .dot {
  background: var(--conflict);
}

.toggle {
  height: 22px;
  padding: 0 7px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: transparent;
  cursor: pointer;
  font-size: var(--text-body);
  color: var(--text-3);
}

.toggle:hover {
  background: var(--hover);
}

.toggle.on {
  color: var(--text);
  border-color: var(--line);
  background: var(--panel-2);
}

.coords {
  width: 112px;
  text-align: right;
  font-size: var(--text-body);
  color: var(--text-2);
}

@media (max-width: 1100px) {
  .bottom {
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .command {
    display: none;
  }
}
</style>
