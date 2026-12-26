<script setup lang="ts">
import { exampleSvg, examples, type Example } from "../state/examples";
import { setMode } from "../state/operations";
import type { Studio } from "../state/studio";
import StudioIcon from "./StudioIcon.vue";

const props = defineProps<{ studio: Studio }>();
const studio = props.studio;

const marks = examples.map((example) => ({ example, svg: exampleSvg(example) }));

/** An example opens on its deck when it has one, else in Build to show how it is built. */
function openExample(example: Example) {
  if (!studio.openProject(example.json)) return;
  if (studio.doc.value.presentation?.decks?.length) setMode(studio, "present");
}

const draw: { tool: Parameters<Studio["setTool"]>[0]; key: string; label: string }[] = [
  { tool: "circle", key: "C", label: "Circle" },
  { tool: "line", key: "L", label: "Line" },
  { tool: "pen", key: "N", label: "Pen" },
  { tool: "helper", key: "G", label: "Guide" },
];
</script>

<template>
  <section class="start" aria-labelledby="start-title" @pointerdown.stop>
    <h2 id="start-title" class="title">Start a mark</h2>

    <div class="ways">
      <div class="way">
        <h3 class="way-title">Construct</h3>
        <p class="way-text">Draw with exact values, tie it with rules, then fill it.</p>
        <div class="tools">
          <button
            v-for="item in draw"
            :key="item.tool"
            class="btn"
            @click="studio.setTool(item.tool)"
          >
            <span class="kbd">{{ item.key }}</span> {{ item.label }}
          </button>
        </div>
      </div>
      <div class="way">
        <h3 class="way-title">Rebuild a logo</h3>
        <p class="way-text">Open or drop an SVG here. It becomes shapes you can edit and tie.</p>
        <button class="btn" @click="studio.open()">
          <StudioIcon name="open" :size="15" /> Open SVG…
        </button>
      </div>
      <div class="way">
        <h3 class="way-title">Continue</h3>
        <p class="way-text">Open a project you saved, with all its rules and decks.</p>
        <button class="btn" @click="studio.open()">
          <StudioIcon name="file" :size="15" /> Open project…
        </button>
      </div>
    </div>

    <h3 class="examples-title">Or open an example</h3>
    <ul class="examples">
      <li v-for="{ example, svg } in marks" :key="example.id">
        <button class="example" @click="openExample(example)">
          <span class="thumb" aria-hidden="true" v-html="svg ?? ''" />
          <span class="example-name">{{ example.name }}</span>
          <span class="example-hint">{{ example.hint }}</span>
        </button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.start {
  position: absolute;
  left: 50%;
  top: 46%;
  transform: translate(-50%, -50%);
  width: min(720px, calc(100% - 32px));
  max-height: calc(100% - 32px);
  overflow: auto;
  padding: 24px;
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  background: var(--panel);
  box-shadow: var(--shadow);
}

.title {
  margin: 0 0 16px;
  font-size: var(--text-title);
  font-weight: 650;
}

.ways {
  display: grid;
  grid-template-columns: 1.3fr 1fr 1fr;
  gap: 16px;
  padding-bottom: 20px;
  border-bottom: 1px solid var(--line);
}

.way {
  display: grid;
  align-content: start;
  justify-items: start;
  gap: 8px;
}

.way-title,
.examples-title {
  margin: 0;
  font-size: var(--text-body);
  font-weight: 600;
}

.way-text {
  margin: 0;
  color: var(--text-2);
  line-height: 1.45;
}

.tools {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.way .btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.examples-title {
  margin: 18px 0 10px;
}

.examples {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.example {
  display: grid;
  gap: 1px;
  width: 100%;
  padding: 0;
  border: 0;
  background: none;
  color: var(--text);
  cursor: pointer;
  text-align: left;
}

/* The mark in the Studio's ink, so the thumbnails follow the theme. */
.thumb {
  display: grid;
  place-items: center;
  aspect-ratio: 4 / 3;
  margin-bottom: 6px;
  padding: 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--canvas);
  color: var(--ink);
  transition: border-color 120ms ease;
}

.thumb :deep(svg) {
  width: 100%;
  height: 100%;
}

.example:hover .thumb {
  border-color: var(--line-strong);
}

.example:focus-visible {
  outline: none;
}

.example:focus-visible .thumb {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}

.example-name {
  font-weight: 600;
}

.example-hint {
  color: var(--text-3);
  font-size: var(--text-label);
}

@media (max-width: 700px) {
  .ways {
    grid-template-columns: minmax(0, 1fr);
  }
  .examples {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
