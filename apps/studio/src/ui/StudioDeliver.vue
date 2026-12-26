<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import { deliverables, pngSizes, type DeliverChoice } from "../core/deliver";
import { zip } from "../core/zip";
import { downloadBlob, fileSlug } from "../state/files";
import type { DeckView } from "../state/deckView";
import type { Studio } from "../state/studio";

const props = defineProps<{ studio: Studio; view: DeckView }>();
const studio = props.studio;
const dialog = ref<HTMLDialogElement | null>(null);
const busy = shallowRef(false);

const options: { id: DeliverChoice; label: string; detail: string }[] = [
  { id: "svg", label: "Mark SVG", detail: "Shapes and strokes, no construction" },
  { id: "png", label: "PNG", detail: `${pngSizes.join(", ")} px on the long side` },
  { id: "favicon", label: "Favicon set", detail: "SVG, 32 px, 180 px for iPhone, 512 px" },
  { id: "variants", label: "One-colour versions", detail: "Black for light pages, white for dark" },
  { id: "slides", label: "Slides", detail: "Every slide as SVG and PNG" },
  { id: "project", label: "Project file", detail: "To change the mark later, rules included" },
];

/** Everything is on by default: a handover is complete unless the designer leaves something out. */
const chosen = shallowRef<ReadonlySet<DeliverChoice>>(new Set(options.map((option) => option.id)));

function toggle(id: DeliverChoice, on: boolean) {
  const next = new Set(chosen.value);
  if (on) next.add(id);
  else next.delete(id);
  chosen.value = next;
}

function onToggle(id: DeliverChoice, event: Event) {
  if (event.target instanceof HTMLInputElement) toggle(id, event.target.checked);
}

const slug = computed(() => fileSlug(studio.doc.value.title));

/** Counted only while the dialog is open: a mark without a deck gets a starter deck for this. */
const slideCount = computed(() =>
  studio.deliverOpen.value
    ? props.view.delivered().reduce((sum, deck) => sum + deck.slides.length, 0)
    : 0,
);

/** What goes out, in one sentence, before anything is written. */
const summary = computed(() => {
  const count = (id: DeliverChoice, files: number) => (chosen.value.has(id) ? files : 0);
  const files =
    count("svg", 1) +
    count("png", pngSizes.length) +
    count("favicon", 4) +
    count("variants", 2) +
    count("slides", 2 * slideCount.value) +
    count("project", 1);
  return files
    ? `${slug.value}.zip with ${files} ${files === 1 ? "file" : "files"}. The mark files carry no construction; the slides and the project file show and keep it.`
    : "Choose at least one item.";
});

watch(
  () => studio.deliverOpen.value,
  (open) => {
    if (open) dialog.value?.showModal();
    else dialog.value?.close();
  },
);

async function deliver() {
  if (!chosen.value.size || busy.value) return;
  busy.value = true;
  try {
    const files = await deliverables(
      {
        slug: slug.value,
        markSvg: studio.svg(),
        slides: props.view.deliveryFiles,
        projectJson: studio.projectJson(),
      },
      chosen.value,
    );
    downloadBlob(`${slug.value}.zip`, zip(files));
    studio.say(`Delivered ${slug.value}.zip: ${files.length} files`, "success");
    studio.deliverOpen.value = false;
  } catch (error) {
    studio.say(
      error instanceof Error ? error.message : "The delivery could not be written",
      "error",
    );
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <dialog
    ref="dialog"
    class="deliver"
    aria-labelledby="deliver-title"
    @close="studio.deliverOpen.value = false"
  >
    <form method="dialog" @submit.prevent="deliver">
      <h2 id="deliver-title">Deliver files</h2>
      <p class="lead">Everything the client needs, in one ZIP.</p>
      <ul>
        <li v-for="option in options" :key="option.id">
          <label>
            <input
              type="checkbox"
              :checked="chosen.has(option.id)"
              @change="onToggle(option.id, $event)"
            />
            <span>
              <b>{{ option.label }}</b>
              <small>{{ option.detail }}</small>
            </span>
          </label>
        </li>
      </ul>
      <p class="summary" aria-live="polite">{{ summary }}</p>
      <div class="actions">
        <button type="button" class="btn" @click="studio.deliverOpen.value = false">Cancel</button>
        <button type="submit" class="btn primary" :disabled="!chosen.size || busy">
          {{ busy ? "Writing…" : "Download ZIP" }}
        </button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
.deliver {
  width: min(420px, calc(100vw - 32px));
  padding: 20px 20px 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  background: var(--panel);
  color: var(--text);
  box-shadow: var(--shadow-dialog);
}

.deliver::backdrop {
  background: var(--scrim);
}

h2 {
  margin: 0 0 4px;
  font-size: var(--text-title);
  font-weight: 600;
}

.lead {
  margin: 0 0 12px;
  color: var(--text-2);
  font-size: var(--text-lead);
}

ul {
  display: grid;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

label {
  display: grid;
  grid-template-columns: auto 1fr;
  align-items: start;
  gap: 10px;
  padding: 7px 6px;
  border-radius: var(--radius-md);
  cursor: pointer;
}

label:hover {
  background: var(--hover);
}

input {
  margin-top: 2px;
}

label span {
  display: grid;
  gap: 1px;
}

label b {
  font-size: var(--text-lead);
  font-weight: 600;
}

label small {
  color: var(--text-3);
  font-size: var(--text-body);
}

.summary {
  margin: 12px 0 14px;
  color: var(--text-2);
  font-size: var(--text-lead);
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
