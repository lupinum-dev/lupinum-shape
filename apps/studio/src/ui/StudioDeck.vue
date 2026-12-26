<script setup lang="ts">
import { computed, nextTick, watch } from "vue";
import type { DeckView } from "../state/deckView";
import StudioIcon from "./StudioIcon.vue";

const props = defineProps<{ view: DeckView }>();
const view = props.view;

const deck = computed(() => view.deck.value);
const slides = computed(() => deck.value?.slides ?? []);
const aspect = computed(() => {
  const first = slides.value[0];
  return first ? `${first.width} / ${first.height}` : "16 / 9";
});
/** Width over height, for fitting the slide into the area on both axes. */
const ratio = computed(() => {
  const first = slides.value[0];
  return first ? first.width / first.height : 16 / 9;
});

function onDeck(event: Event) {
  if (event.target instanceof HTMLSelectElement) view.pickDeck(Number(event.target.value));
}

function onKey(event: KeyboardEvent) {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const keys: Record<string, () => void> = {
    ArrowRight: () => view.step(1),
    ArrowDown: () => view.step(1),
    ArrowLeft: () => view.step(-1),
    ArrowUp: () => view.step(-1),
    Home: () => view.goTo(0),
    End: () => view.goTo(slides.value.length - 1),
    Enter: () => (view.playing.value = true),
  };
  const action = keys[event.key];
  if (!action) return;
  event.preventDefault();
  event.stopPropagation();
  action();
}

// The picked slide stays in view in the strip, whether it was picked by key, click or Play.
watch(
  () => view.shownSlide.value,
  async (index) => {
    await nextTick();
    document
      .getElementById(`deck-thumb-${index}`)
      ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  },
);
</script>

<template>
  <div class="stage deck-stage" @keydown="onKey">
    <nav
      class="strip"
      role="listbox"
      tabindex="0"
      :aria-label="`Slides of ${deck?.name ?? 'the deck'}`"
      :aria-activedescendant="`deck-thumb-${view.shownSlide.value}`"
    >
      <button
        v-for="(slide, index) in slides"
        :id="`deck-thumb-${index}`"
        :key="slide.id"
        class="thumb"
        role="option"
        tabindex="-1"
        :aria-selected="index === view.shownSlide.value"
        :aria-label="`Slide ${index + 1}${slide.name ? `: ${slide.name}` : ''}`"
        :class="{ on: index === view.shownSlide.value }"
        @click="view.goTo(index)"
        @dblclick="view.playing.value = true"
      >
        <span class="number">{{ index + 1 }}</span>
        <img :src="view.source(slide)" alt="" :style="{ aspectRatio: aspect }" loading="lazy" />
      </button>
    </nav>

    <div class="view">
      <header class="view-bar">
        <label v-if="view.decks.value.length > 1" class="deck-pick">
          <span class="visually-hidden">Deck</span>
          <select
            class="field"
            :value="Math.min(view.deckIndex.value, view.decks.value.length - 1)"
            @change="onDeck"
          >
            <option v-for="(item, index) in view.decks.value" :key="item.id" :value="index">
              {{ item.name }}
            </option>
          </select>
        </label>
        <span v-else class="deck-name">{{ deck?.name }}</span>
        <span class="where">
          <span v-if="view.slide.value?.name" class="slide-name">{{ view.slide.value.name }}</span>
          <span class="count">{{ view.shownSlide.value + 1 }} / {{ slides.length }}</span>
        </span>
        <button
          class="btn primary play"
          title="Play full screen (Enter)"
          @click="view.playing.value = true"
        >
          <StudioIcon name="play" :size="14" />
          Play
        </button>
      </header>

      <div class="slide-area">
        <div class="slide-box" :style="{ '--ratio': ratio }">
          <img
            v-if="view.slide.value"
            class="slide"
            :src="view.source(view.slide.value)"
            :alt="view.slide.value.name ?? `Slide ${view.shownSlide.value + 1}`"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.deck-stage {
  display: grid;
  grid-template-columns: 168px minmax(0, 1fr);
  min-height: 0;
  min-width: 0;
  background: var(--canvas);
}

.strip {
  display: grid;
  align-content: start;
  gap: 10px;
  padding: 16px 12px 72px 8px;
  overflow-y: auto;
  border-right: 1px solid var(--line);
  background: var(--panel);
  outline: none;
}

.thumb {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr);
  align-items: start;
  gap: 6px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--text-3);
  cursor: pointer;
  text-align: right;
}

.number {
  padding-top: 2px;
  font-size: var(--text-label);
  font-variant-numeric: tabular-nums;
}

.thumb img {
  display: block;
  width: 100%;
  border-radius: var(--radius-sm);
  outline: 1px solid var(--line);
  background: var(--canvas);
  transition: outline-color 120ms ease;
}

.thumb:hover img {
  outline-color: var(--line-strong);
}

.thumb.on {
  color: var(--text);
}

.thumb.on img {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}

.strip:focus-visible .thumb.on img {
  outline-width: 3px;
}

.view {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  min-width: 0;
  min-height: 0;
}

.view-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 24px;
}

.deck-name {
  font-weight: 600;
}

.deck-pick select {
  min-width: 180px;
  font-weight: 600;
}

.where {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  margin-right: auto;
  color: var(--text-2);
}

.slide-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.count {
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.play {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.slide-area {
  display: grid;
  place-items: center;
  min-height: 0;
  padding: 8px 32px 64px;
  overflow: hidden;
}

.slide-box {
  container-type: size;
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
}

/* The slide fits the area on both axes and sits on the canvas like paper. */
.slide {
  display: block;
  width: min(100cqw, 100cqh * var(--ratio));
  height: auto;
  border-radius: var(--radius-xs);
  outline: 1px solid var(--line);
  filter: var(--shadow-paper);
}

@media (max-width: 760px) {
  .deck-stage {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
  }
  .strip {
    grid-auto-flow: column;
    grid-auto-columns: 112px;
    padding: 10px 12px;
    overflow-x: auto;
    overflow-y: hidden;
    border-right: 0;
    border-bottom: 1px solid var(--line);
  }
  .view-bar {
    padding: 10px 12px;
  }
  .deck-pick select {
    min-width: 0;
    max-width: 46vw;
  }
  .slide-area {
    padding: 4px 12px 24px;
  }
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
</style>
