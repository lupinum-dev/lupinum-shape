<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import type { DeckView } from "../state/deckView";
import StudioIcon from "./StudioIcon.vue";

const props = defineProps<{ view: DeckView }>();
const view = props.view;

const root = ref<HTMLElement | null>(null);
const slides = computed(() => view.deck.value?.slides ?? []);
const index = computed(() => view.shownSlide.value);
/** The slides either side load ahead, so the next step shows at once. */
const neighbours = computed(() =>
  [index.value - 1, index.value + 1]
    .map((at) => slides.value[at])
    .filter((slide) => slide !== undefined),
);

const controls = shallowRef(true);
let idle: ReturnType<typeof setTimeout> | undefined;
function wake() {
  controls.value = true;
  clearTimeout(idle);
  idle = setTimeout(() => (controls.value = false), 2200);
}

const started = Date.now();
const elapsed = shallowRef(0);
const clock = setInterval(() => (elapsed.value = Math.floor((Date.now() - started) / 1000)), 1000);
const time = computed(() => {
  const minutes = Math.floor(elapsed.value / 60);
  return `${minutes}:${String(elapsed.value % 60).padStart(2, "0")}`;
});

function stop() {
  view.playing.value = false;
}

// Play owns the keyboard: Studio's own shortcuts (Esc leaves Present) must not see these keys.
function onKey(event: KeyboardEvent) {
  const keys: Record<string, () => void> = {
    ArrowRight: () => view.step(1),
    ArrowDown: () => view.step(1),
    PageDown: () => view.step(1),
    " ": () => view.step(1),
    Enter: () => view.step(1),
    ArrowLeft: () => view.step(-1),
    ArrowUp: () => view.step(-1),
    PageUp: () => view.step(-1),
    Backspace: () => view.step(-1),
    Home: () => view.goTo(0),
    End: () => view.goTo(slides.value.length - 1),
    Escape: stop,
  };
  const action = keys[event.key];
  event.stopPropagation();
  if (!action) return;
  event.preventDefault();
  action();
}

/** A click on the left third goes back; anywhere else goes on. */
function onClick(event: MouseEvent) {
  if (!(event.currentTarget instanceof HTMLElement)) return;
  const box = event.currentTarget.getBoundingClientRect();
  view.step(event.clientX - box.left < box.width / 3 ? -1 : 1);
}

// Leaving full screen by the browser's own means (Esc, a gesture) ends Play too.
function onFullscreen() {
  if (!document.fullscreenElement) stop();
}

onMounted(() => {
  window.addEventListener("keydown", onKey, { capture: true });
  document.addEventListener("fullscreenchange", onFullscreen);
  root.value?.focus();
  // Full screen can be refused (an embedded frame, a browser setting); Play then fills the window.
  root.value?.requestFullscreen?.().catch(() => undefined);
  wake();
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKey, { capture: true });
  document.removeEventListener("fullscreenchange", onFullscreen);
  clearTimeout(idle);
  clearInterval(clock);
  if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
});
</script>

<template>
  <div
    ref="root"
    class="play"
    :class="{ quiet: !controls }"
    role="dialog"
    aria-modal="true"
    :aria-label="`Playing ${view.deck.value?.name ?? 'deck'}`"
    tabindex="-1"
    @mousemove="wake"
  >
    <div class="screen" @click="onClick">
      <img
        v-if="view.slide.value"
        :key="view.slide.value.id"
        class="slide"
        :src="view.source(view.slide.value)"
        :alt="view.slide.value.name ?? `Slide ${index + 1}`"
      />
      <img
        v-for="slide in neighbours"
        :key="`ahead-${slide.id}`"
        class="ahead"
        :src="view.source(slide)"
        alt=""
        aria-hidden="true"
      />
    </div>

    <div class="controls" @mousemove.stop="wake">
      <button
        class="control"
        :disabled="index === 0"
        aria-label="Previous slide"
        @click="view.step(-1)"
      >
        <StudioIcon name="previous" :size="18" />
      </button>
      <span class="count" aria-live="polite">{{ index + 1 }} / {{ slides.length }}</span>
      <button
        class="control"
        :disabled="index >= slides.length - 1"
        aria-label="Next slide"
        @click="view.step(1)"
      >
        <StudioIcon name="next" :size="18" />
      </button>
      <span class="sep" />
      <span class="time" title="Time since Play started">{{ time }}</span>
      <button class="control" aria-label="Stop playing (Esc)" title="Stop (Esc)" @click="stop">
        <StudioIcon name="close" :size="16" />
      </button>
    </div>
  </div>
</template>

<style scoped>
/* Play is the client's view: black around the slide, nothing of Studio, in either theme. */
.play {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: grid;
  background: #000;
  color: #f2f2f2;
  outline: none;
}

.play.quiet {
  cursor: none;
}

.screen {
  display: grid;
  place-items: center;
  min-height: 0;
  overflow: hidden;
}

.slide {
  display: block;
  max-width: 100vw;
  max-height: 100vh;
  width: 100%;
  height: 100%;
  object-fit: contain;
  animation: appear 140ms ease-out;
}

.ahead {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

.controls {
  position: absolute;
  left: 50%;
  bottom: 24px;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 6px;
  border-radius: var(--radius-full);
  background: rgb(28 28 30 / 0.86);
  box-shadow: 0 8px 28px rgb(0 0 0 / 0.4);
  font-size: var(--text-body);
  transform: translateX(-50%);
  transition:
    opacity 220ms ease,
    transform 220ms ease;
}

.quiet .controls {
  opacity: 0;
  transform: translate(-50%, 6px);
  pointer-events: none;
}

.control {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border: 0;
  border-radius: var(--radius-full);
  background: none;
  color: inherit;
  cursor: pointer;
}

.control:hover:not(:disabled) {
  background: rgb(255 255 255 / 0.12);
}

.control:disabled {
  opacity: 0.35;
  cursor: default;
}

.control:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}

.count,
.time {
  min-width: 52px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.time {
  color: rgb(242 242 242 / 0.6);
}

.sep {
  width: 1px;
  height: 18px;
  margin: 0 4px;
  background: rgb(255 255 255 / 0.18);
}

@keyframes appear {
  from {
    opacity: 0.4;
  }
}

@media (prefers-reduced-motion: reduce) {
  .slide {
    animation: none;
  }
  .controls {
    transition: none;
  }
}
</style>
