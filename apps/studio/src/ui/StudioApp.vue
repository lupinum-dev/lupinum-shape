<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import {
  currentMode,
  operationForKey,
  pressEnter,
  runOperation,
  setMode,
} from "../state/operations";
import { createDeckView } from "../state/deckView";
import { createStudio } from "../state/studio";
import StudioCanvas from "./StudioCanvas.vue";
import StudioCommandBar from "./StudioCommandBar.vue";
import StudioDeck from "./StudioDeck.vue";
import StudioDeckPanel from "./StudioDeckPanel.vue";
import StudioDeckStart from "./StudioDeckStart.vue";
import StudioDeliver from "./StudioDeliver.vue";
import StudioInspector from "./StudioInspector.vue";
import StudioSheet from "./StudioSheet.vue";
import StudioSheetPanel from "./StudioSheetPanel.vue";
import StudioParameters from "./StudioParameters.vue";
import StudioPlay from "./StudioPlay.vue";
import StudioToolbar from "./StudioToolbar.vue";
import StudioTopBar from "./StudioTopBar.vue";

const studio = createStudio();
const deckView = createDeckView(studio);
/** Present opens the look chooser: asked for, or a mark with no deck yet. */
const choosingDeck = computed(
  () =>
    studio.settings.present &&
    !studio.sheetOpen.value &&
    (deckView.choosing.value || !deckView.decks.value.length),
);
const canvas = ref<InstanceType<typeof StudioCanvas> | null>(null);
const commandBar = ref<InstanceType<typeof StudioCommandBar> | null>(null);

// ------------------------------------------------------------ theme

const theme = ref<"light" | "dark">(readTheme());

function readTheme(): "light" | "dark" {
  try {
    const stored = localStorage.getItem("lupinum-studio:theme");
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // Fall back to the system preference.
  }
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

watch(
  theme,
  (value) => {
    document.documentElement.dataset.theme = value;
    try {
      localStorage.setItem("lupinum-studio:theme", value);
    } catch {
      // Theme is a per-viewer convenience.
    }
  },
  { immediate: true },
);

// ------------------------------------------------------------ toasts

type Toast = { id: number; text: string; tone: string };
const toasts = shallowRef<Toast[]>([]);
let lastSeen = 0;

watch(studio.messages, (messages) => {
  for (const message of messages) {
    if (message.id <= lastSeen) continue;
    lastSeen = message.id;
    // The same message again refreshes its toast instead of stacking a copy.
    toasts.value = [
      ...toasts.value.filter((toast) => toast.text !== message.text).slice(-1),
      message,
    ];
    setTimeout(
      () => {
        toasts.value = toasts.value.filter((toast) => toast.id !== message.id);
      },
      message.tone === "error" ? 5200 : 3200,
    );
  }
});

// ------------------------------------------------------------ keyboard

function isTyping(target: EventTarget | null) {
  const element = target as HTMLElement | null;
  return (
    !!element &&
    (element.tagName === "INPUT" || element.tagName === "TEXTAREA" || element.isContentEditable)
  );
}

function onKeyDown(event: KeyboardEvent) {
  if (isTyping(event.target)) return;
  const mod = event.metaKey || event.ctrlKey;
  const key = event.key.toLowerCase();

  // ⇧1 reads "!" on most layouts and something else on others; the key's position decides.
  const pressed = event.shiftKey && event.code === "Digit1" ? "!" : event.key;
  if (mod && key === "y") {
    event.preventDefault();
    studio.redo();
    return;
  }

  if (!mod && event.key === "Escape") {
    event.preventDefault();
    if (studio.editing.value) {
      studio.editing.value = null;
      return;
    }
    if (studio.tool.value.escape()) {
      studio.bumpTool();
      return;
    }
    if (studio.tool.value.id !== "select") {
      studio.setTool("select");
      return;
    }
    if (studio.selection.value.length > 0 || studio.selectedRegion.value) {
      studio.host.select([]);
      studio.host.selectRegion(null);
      return;
    }
    // The technical sheet's editor sits inside Present: Esc goes back to the slides first.
    if (studio.sheetOpen.value) {
      studio.sheetOpen.value = false;
      return;
    }
    if (currentMode(studio) !== "build") setMode(studio, "build");
    return;
  }
  if (!mod && event.key === "Enter" && currentMode(studio) === "build") {
    event.preventDefault();
    pressEnter(studio);
    return;
  }
  if (!mod && !event.shiftKey && /^[0-9.-]$/.test(event.key) && studio.fields.value.length > 0) {
    event.preventDefault();
    canvas.value?.focusHud(event.key);
    return;
  }
  if (!mod && event.key === "/") {
    event.preventDefault();
    commandBar.value?.focus();
    return;
  }
  if (event.altKey) return;
  const operation = operationForKey(pressed, { mod, shift: event.shiftKey }, currentMode(studio));
  if (!operation) return;
  event.preventDefault();
  runOperation(studio, operation);
}

onMounted(() => window.addEventListener("keydown", onKeyDown));
onBeforeUnmount(() => window.removeEventListener("keydown", onKeyDown));

// View settings are per viewer; keep every toggle across reloads.
watch(studio.settings, () => studio.saveSettings(), { deep: true });
</script>

<template>
  <div
    class="studio"
    :class="{
      'is-preview': studio.settings.preview && !studio.settings.present,
      'is-present': studio.settings.present,
      'is-choosing': choosingDeck,
    }"
  >
    <StudioTopBar
      :studio="studio"
      :deck-view="deckView"
      :theme="theme"
      @toggle-theme="theme = theme === 'dark' ? 'light' : 'dark'"
    />
    <StudioToolbar :studio="studio" />
    <StudioParameters :studio="studio" />
    <StudioCanvas v-show="!studio.settings.present" ref="canvas" :studio="studio" />
    <StudioInspector v-show="!studio.settings.present" :studio="studio" />
    <template v-if="studio.settings.present && studio.sheetOpen.value">
      <StudioSheet :studio="studio" />
      <StudioSheetPanel :studio="studio" />
    </template>
    <StudioDeckStart v-else-if="choosingDeck" :studio="studio" :view="deckView" />
    <template v-else-if="studio.settings.present">
      <StudioDeck :view="deckView" />
      <StudioDeckPanel :studio="studio" :view="deckView" />
    </template>
    <StudioCommandBar ref="commandBar" :studio="studio" />
    <StudioDeliver :studio="studio" :view="deckView" />
    <StudioPlay v-if="deckView.playing.value" :view="deckView" />

    <div class="too-small">
      <strong>Shape Studio needs a larger window</strong>
      <p>Open it on a computer, with a mouse or trackpad.</p>
      <a href="https://shape.lupinum.com/docs/draw-in-studio">Read how it works</a>
    </div>

    <div class="toasts" aria-live="polite">
      <div v-for="toast in toasts" :key="toast.id" class="toast" :class="toast.tone">
        {{ toast.text }}
      </div>
    </div>
  </div>
</template>

<style scoped>
.too-small {
  display: none;
}

/* Below this width the panels leave no room for the drawing. */
@media (max-width: 820px) {
  .too-small {
    position: fixed;
    inset: 0;
    z-index: 100;
    display: grid;
    align-content: center;
    gap: 8px;
    padding: 32px;
    background: var(--bg);
    color: var(--text);
    font-size: 16px;
    line-height: 1.5;
  }

  .too-small strong {
    font-size: 20px;
    line-height: 1.25;
  }

  .too-small p {
    margin: 0;
    color: var(--text-2);
  }

  .too-small a {
    color: inherit;
  }
}

.toasts {
  position: fixed;
  left: 50%;
  bottom: 48px;
  transform: translateX(-50%);
  display: grid;
  justify-items: center;
  gap: 6px;
  pointer-events: none;
  z-index: 10;
}

.toast {
  max-width: min(560px, calc(100vw - 32px));
  padding: 7px 12px;
  border-radius: var(--radius-lg);
  background: var(--panel);
  border: 1px solid var(--line);
  box-shadow: var(--shadow);
  font-size: var(--text-lead);
  animation: rise 160ms ease-out;
}

.toast.success {
  border-color: color-mix(in oklch, var(--success) 45%, var(--line));
}
.toast.warn {
  border-color: color-mix(in oklch, var(--warn) 55%, var(--line));
}
.toast.error {
  border-color: color-mix(in oklch, var(--conflict) 60%, var(--line));
  color: var(--conflict);
}

@keyframes rise {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
}
</style>
