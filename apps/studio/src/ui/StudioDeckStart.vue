<script setup lang="ts">
import { looks } from "@lupinum/shape/export";
import { computed, watch } from "vue";
import type { DeckView } from "../state/deckView";
import { setMode } from "../state/operations";
import type { Studio } from "../state/studio";

const props = defineProps<{ studio: Studio; view: DeckView }>();
const studio = props.studio;
const view = props.view;

const empty = computed(
  () => studio.scene.value.regions.length === 0 && studio.scene.value.strokes.length === 0,
);
const hasDecks = computed(() => view.decks.value.length > 0);
/** Each look's cover of this mark; drawn only while the chooser shows. */
const covers = computed(() =>
  empty.value ? [] : looks.map((look) => ({ look, cover: view.coverIn(look) })),
);

// The covers are not decks yet; their fonts are prepared like a deck's.
watch(covers, (list) => view.prepare(list.flatMap(({ cover }) => (cover ? [cover] : []))), {
  immediate: true,
});
</script>

<template>
  <div class="stage deck-start">
    <div v-if="empty" class="empty">
      <p class="empty-title">Nothing to present yet</p>
      <p class="empty-text">
        Fill a closed shape in Build (B). The deck builds itself from the mark.
      </p>
      <button class="btn" @click="setMode(studio, 'build')">Go to Build</button>
    </div>

    <div v-else class="chooser">
      <header class="head">
        <h1 class="title">{{ hasDecks ? "New deck" : "Present this mark" }}</h1>
        <p class="lead">
          Pick a look. Studio builds a first deck from the mark: its construction, outline, sizes
          and colours. Every slide follows the mark when it changes, and you can change the look at
          any time.
        </p>
      </header>

      <ul class="looks" aria-label="Looks">
        <li v-for="{ look, cover } in covers" :key="look.id">
          <button class="look" @click="view.newDeck(look)">
            <img v-if="cover" :src="view.source(cover)" alt="" class="cover" />
            <span class="look-name">{{ look.name }}</span>
            <span class="look-hint">{{ look.hint }}</span>
          </button>
        </li>
      </ul>

      <footer class="foot">
        <button v-if="hasDecks" class="btn ghost" @click="view.choosing.value = false">
          Back to the deck
        </button>
        <button class="btn ghost" @click="studio.sheetOpen.value = true">
          Open the technical sheet
        </button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.deck-start {
  min-height: 0;
  min-width: 0;
  overflow: auto;
  background: var(--canvas);
}

.chooser {
  width: min(100%, 880px);
  margin: 0 auto;
  padding: 48px 32px 64px;
}

.title {
  margin: 0 0 8px;
  font-size: var(--text-title);
  font-weight: 600;
}

.lead {
  max-width: 60ch;
  margin: 0 0 28px;
  color: var(--text-2);
  font-size: var(--text-lead);
  line-height: 1.5;
}

.looks {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.look {
  display: grid;
  gap: 2px;
  width: 100%;
  padding: 0;
  border: 0;
  background: none;
  color: var(--text);
  cursor: pointer;
  text-align: left;
}

.cover {
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
  margin-bottom: 8px;
  border-radius: var(--radius-md);
  outline: 1px solid var(--line);
  filter: var(--shadow-paper);
  transition:
    outline-color 120ms ease,
    transform 160ms ease;
}

.look:hover .cover {
  outline-color: var(--line-strong);
  transform: translateY(-2px);
}

.look:focus-visible {
  outline: none;
}

.look:focus-visible .cover {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}

.look-name {
  font-weight: 600;
}

.look-hint {
  color: var(--text-3);
}

.foot {
  margin-top: 28px;
}

.empty {
  max-width: 360px;
  margin: 18vh auto 0;
  padding: 24px;
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  background: var(--panel);
  text-align: center;
}

.empty-title {
  margin: 0 0 6px;
  font-weight: 600;
}

.empty-text {
  margin: 0 0 16px;
  color: var(--text-2);
}

@media (max-width: 760px) {
  .chooser {
    padding: 24px 16px 48px;
  }
  .looks {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (prefers-reduced-motion: reduce) {
  .cover {
    transition: none;
  }
  .look:hover .cover {
    transform: none;
  }
}
</style>
