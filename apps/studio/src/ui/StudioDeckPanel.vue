<script setup lang="ts">
import { looks } from "@lupinum/shape/export";
import { computed } from "vue";
import type { DeckView } from "../state/deckView";
import type { Studio } from "../state/studio";
import StudioIcon from "./StudioIcon.vue";

const props = defineProps<{ studio: Studio; view: DeckView }>();
const view = props.view;

const deck = computed(() => view.deck.value);
const issues = computed(() => deck.value?.issues ?? []);
const size = computed(() => {
  const first = deck.value?.slides[0];
  return first ? `${first.width} × ${first.height}` : "";
});
const busy = computed(() => view.busy.value);
/** The look the deck wears now: the one whose paper and ink it has. */
const currentLook = computed(() => {
  const source =
    props.studio.doc.value.presentation?.decks?.[
      Math.min(view.deckIndex.value, view.decks.value.length - 1)
    ];
  return looks.find(
    (look) =>
      source?.palette?.paper === look.palette.paper && source?.palette?.ink === look.palette.ink,
  )?.id;
});

/** Where a check is, in the words of the deck: "Slide 3 · Construction". */
function placeOf(slideId: string | null) {
  if (slideId === null) return "Whole deck";
  const at = deck.value?.slides.findIndex((slide) => slide.id === slideId) ?? -1;
  if (at < 0) return slideId;
  const name = deck.value?.slides[at]?.name;
  return `Slide ${at + 1}${name ? ` · ${name}` : ""}`;
}

function openSlide(slideId: string | null) {
  const at = deck.value?.slides.findIndex((slide) => slide.id === slideId) ?? -1;
  if (at >= 0) view.goTo(at);
}
</script>

<template>
  <aside class="side right deck-panel" aria-label="Deck">
    <section class="section">
      <h2 class="section-title">Deck</h2>
      <p class="deck-title">{{ deck?.name }}</p>
      <p class="facts">
        {{ deck?.slides.length ?? 0 }} slides <span v-if="size">· {{ size }}</span>
      </p>
    </section>

    <section class="section">
      <h2 class="section-title">Look</h2>
      <div class="looks" role="radiogroup" aria-label="Look">
        <button
          v-for="look in looks"
          :key="look.id"
          role="radio"
          class="look"
          :class="{ on: currentLook === look.id }"
          :aria-checked="currentLook === look.id"
          :title="look.hint"
          @click="view.dress(look)"
        >
          <span class="chip" :style="{ background: look.palette.paper }">
            <i :style="{ background: look.palette.ink }" />
            <b :style="{ background: look.palette.accent }" />
          </span>
          <span class="look-name">{{ look.name }}</span>
        </button>
      </div>
      <button class="btn wide" @click="view.choosing.value = true">
        <StudioIcon name="plus" :size="14" />
        New deck
      </button>
    </section>

    <section class="section">
      <h2 class="section-title">
        Checks <span class="count">{{ issues.length + view.fontIssues.value.length }}</span>
      </h2>
      <p v-if="!issues.length && !view.fontIssues.value.length" class="all-good">
        <StudioIcon name="check" :size="14" />
        Every slide finds its geometry in the mark.
      </p>
      <ul v-else class="issues">
        <li v-for="(issue, index) in issues" :key="index">
          <button class="issue" @click="openSlide(issue.slide)">
            <span class="issue-place">{{ placeOf(issue.slide) }}</span>
            <span class="issue-text">{{ issue.detail }}</span>
          </button>
        </li>
        <li v-for="issue in view.fontIssues.value" :key="issue.text">
          <button class="issue" @click="openSlide(issue.slide)">
            <span class="issue-place">{{ placeOf(issue.slide) }} · Type</span>
            <span class="issue-text">{{ issue.text }}</span>
          </button>
        </li>
      </ul>
    </section>

    <section class="section">
      <h2 class="section-title">Export</h2>
      <div class="exports">
        <button class="btn" :disabled="busy || !view.slide.value" @click="view.exportSlide('svg')">
          Slide SVG
        </button>
        <button class="btn" :disabled="busy || !view.slide.value" @click="view.exportSlide('png')">
          Slide PNG
        </button>
      </div>
      <button class="btn wide" :disabled="busy || !deck?.slides.length" @click="view.exportAll()">
        <StudioIcon name="download" :size="14" />
        {{ busy ? "Saving…" : "All slides (ZIP)" }}
      </button>
    </section>

    <section class="section">
      <h2 class="section-title">Technical sheet</h2>
      <button class="btn wide" @click="studio.sheetOpen.value = true">
        Edit dimensions, notes, style
      </button>
    </section>
  </aside>
</template>

<style scoped>
.deck-title {
  margin: 0;
  font-size: var(--text-lead);
  font-weight: 600;
}

.facts {
  margin: 2px 0 12px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.wide {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
}

.looks {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
  margin-bottom: 8px;
}

.look {
  display: grid;
  justify-items: center;
  gap: 4px;
  padding: 4px 2px 2px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: none;
  color: var(--text-2);
  cursor: pointer;
  font-size: var(--text-label);
}

.look:hover {
  background: var(--hover);
}

.look.on {
  border-color: var(--focus);
  color: var(--text);
}

.chip {
  position: relative;
  width: 100%;
  height: 28px;
  border-radius: var(--radius-sm);
  outline: 1px solid var(--line);
}

.chip i,
.chip b {
  position: absolute;
  bottom: 6px;
  height: 3px;
  border-radius: 2px;
}

.chip i {
  left: 6px;
  width: 40%;
}

.chip b {
  right: 6px;
  width: 18%;
}

.all-good {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 0;
  color: var(--text-2);
}

.all-good :deep(svg) {
  flex: none;
  margin-top: 1px;
  color: var(--success);
}

.issues {
  display: grid;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.issue {
  display: grid;
  gap: 1px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-left: 2px solid var(--warn);
  border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
  background: none;
  color: var(--text);
  cursor: pointer;
  text-align: left;
}

.issue:hover {
  background: var(--hover);
}

.issue-place {
  color: var(--text-3);
  font-size: var(--text-label);
}

.exports {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  margin-bottom: 6px;
}
</style>
