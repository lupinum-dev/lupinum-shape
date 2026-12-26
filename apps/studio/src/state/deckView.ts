import {
  applyLook,
  embedSlideFonts,
  presentedDecks,
  renderDeck,
  renderDecks,
  starterDeck,
  type Look,
  type RenderedDeck,
  type RenderedSlide,
  type SlideFontIssue,
} from "@lupinum/shape/export";
import { computed, shallowRef, watch } from "vue";
import { zip, type ZipEntry } from "../core/zip";
import { download, downloadBlob, fileSlug, renderPng } from "./files";
import type { Studio } from "./studio";

/**
 * What Present shows of the document's decks: every deck drawn from the mark as it is now, the
 * deck and slide the designer looks at, and whether the deck plays full screen.
 */
export function createDeckView(studio: Studio) {
  const decks = computed<readonly RenderedDeck[]>(() =>
    studio.doc.value.presentation?.decks?.length ? renderDecks(studio.doc.value) : [],
  );
  const deckIndex = shallowRef(0);
  const slideIndex = shallowRef(0);
  const playing = shallowRef(false);

  const deck = computed(() => {
    const list = decks.value;
    return list.length ? (list[Math.min(deckIndex.value, list.length - 1)] ?? null) : null;
  });
  const slide = computed<RenderedSlide | null>(() => {
    const slides = deck.value?.slides ?? [];
    return slides.length ? (slides[Math.min(slideIndex.value, slides.length - 1)] ?? null) : null;
  });
  /** The index actually shown: the stored one can point past a deck that lost slides. */
  const shownSlide = computed(() =>
    Math.min(slideIndex.value, Math.max(0, (deck.value?.slides.length ?? 1) - 1)),
  );

  function pickDeck(index: number) {
    deckIndex.value = index;
    slideIndex.value = 0;
  }

  /** Moves by `delta` slides; stays on the first or last slide at either end. */
  function step(delta: number) {
    const count = deck.value?.slides.length ?? 0;
    if (!count) return;
    slideIndex.value = Math.min(count - 1, Math.max(0, shownSlide.value + delta));
  }

  function goTo(index: number) {
    const count = deck.value?.slides.length ?? 0;
    if (count) slideIndex.value = Math.min(count - 1, Math.max(0, index));
  }

  // ---------------------------------------------------------------- fonts

  /**
   * Slides with their fonts inside, by the slide's SVG. A slide shows as an image, and an image
   * cannot use the page's fonts, so preview, Play and every export use the embedded SVG. Until a
   * slide is embedded it shows as drawn, with the system's fallback font.
   */
  const embedded = shallowRef(new Map<string, { svg: string; issues: SlideFontIssue[] }>());
  const embedding = new Set<string>();
  /** Enough for every slide of a few decks; older entries go first. */
  const keep = 240;

  async function embed(slide: RenderedSlide) {
    const hit = embedded.value.get(slide.svg);
    if (hit) return hit;
    const result = await embedSlideFonts(slide);
    const next = new Map(embedded.value);
    next.set(slide.svg, result);
    while (next.size > keep) next.delete(next.keys().next().value ?? "");
    embedded.value = next;
    return result;
  }

  function schedule(slides: readonly RenderedSlide[]) {
    for (const slide of slides) {
      if (embedded.value.has(slide.svg) || embedding.has(slide.svg)) continue;
      embedding.add(slide.svg);
      void embed(slide)
        .catch(() => undefined)
        .finally(() => embedding.delete(slide.svg));
    }
  }

  watch(decks, (list) => schedule(list.flatMap((each) => each.slides)), { immediate: true });

  /** The slide as an image source, with its fonts once they are embedded. */
  function source(slide: RenderedSlide) {
    return slideSource(embedded.value.get(slide.svg)?.svg ?? slide.svg);
  }

  /** Words a client would see in a fallback font: faces Studio cannot embed, letters they lack. */
  const fontIssues = computed(() => {
    const seen = new Set<string>();
    const out: { slide: string; text: string }[] = [];
    for (const each of deck.value?.slides ?? []) {
      for (const issue of embedded.value.get(each.svg)?.issues ?? []) {
        const text =
          issue.code === "unembedded-font"
            ? `${issue.family} is not a bundled font, so it may look different on other machines`
            : `${issue.family} has no “${issue.character}”; it shows in a fallback font`;
        if (seen.has(text)) continue;
        seen.add(text);
        out.push({ slide: each.id, text });
      }
    }
    return out;
  });

  /** The look chooser is open: a mark without decks starts there, and New deck opens it. */
  const choosing = shallowRef(false);

  /** The cover each look would give this mark, drawn live for the chooser. */
  function coverIn(look: Look): RenderedSlide | null {
    const deck = starterDeck(studio.doc.value, look, "preview");
    return (
      renderDeck(studio.doc.value, { ...deck, slides: deck.slides.slice(0, 1) }).slides[0] ?? null
    );
  }

  /** A new starter deck in `look`, as one undoable step, shown at its first slide. */
  function newDeck(look: Look) {
    const presentation = studio.doc.value.presentation ?? {};
    const existing = presentation.decks ?? [];
    const taken = new Set(existing.map((each) => each.id));
    let number = existing.length + 1;
    while (taken.has(`deck-${number}`)) number += 1;
    const deck = starterDeck(studio.doc.value, look, `deck-${number}`);
    studio.setPresentation(
      { ...presentation, decks: [...existing, deck] },
      `New deck · ${look.name}`,
    );
    pickDeck(existing.length);
    choosing.value = false;
  }

  /** The deck on screen dressed in another look, as one undoable step. */
  function dress(look: Look) {
    const presentation = studio.doc.value.presentation ?? {};
    const existing = presentation.decks ?? [];
    const index = Math.min(deckIndex.value, existing.length - 1);
    const current = existing[index];
    if (!current) return;
    const decks = existing.map((each, at) => (at === index ? applyLook(each, look) : each));
    studio.setPresentation({ ...presentation, decks }, `Look · ${look.name}`);
  }

  /** An export is running; the export controls wait for it. */
  const busy = shallowRef(false);

  function baseName() {
    return `${fileSlug(studio.doc.value.title)}-${fileSlug(deck.value?.name ?? "deck")}`;
  }

  async function exporting(work: () => Promise<void>, failure: string) {
    busy.value = true;
    try {
      await work();
    } catch (error) {
      studio.say(error instanceof Error ? error.message : failure, "error");
    } finally {
      busy.value = false;
    }
  }

  /** The slide on screen as an SVG or a PNG at its own size. */
  function exportSlide(format: "svg" | "png") {
    const shown = slide.value;
    if (!shown || busy.value) return Promise.resolve();
    const name = `${baseName()}-${slideFile(shown, shownSlide.value)}`;
    return exporting(
      async () => {
        const { svg } = await embed(shown);
        if (format === "svg") download(`${name}.svg`, svg, "image/svg+xml");
        else downloadBlob(`${name}.png`, await renderPng(svg, shown.width, shown.height));
      },
      format === "svg" ? "The SVG could not be made" : "The PNG could not be made",
    );
  }

  /** Every slide of a deck as SVG and PNG, numbered in deck order. */
  async function slideFiles(slides: readonly RenderedSlide[]) {
    const encoder = new TextEncoder();
    const entries: ZipEntry[] = [];
    for (const [index, each] of slides.entries()) {
      const name = slideFile(each, index);
      const { svg } = await embed(each);
      entries.push({ name: `svg/${name}.svg`, data: encoder.encode(svg) });
      const png = await renderPng(svg, each.width, each.height);
      entries.push({ name: `png/${name}.png`, data: new Uint8Array(await png.arrayBuffer()) });
    }
    return entries;
  }

  function exportAll() {
    const slides = deck.value?.slides ?? [];
    if (!slides.length || busy.value) return Promise.resolve();
    return exporting(async () => {
      downloadBlob(`${baseName()}.zip`, zip(await slideFiles(slides)));
      studio.say(`${slides.length} slides saved as SVG and PNG`, "success");
    }, "The slides could not be saved");
  }

  /** The decks a delivery holds: every saved one, or a starter deck for a mark without any. */
  function delivered() {
    return presentedDecks(studio.doc.value).map((each) => renderDeck(studio.doc.value, each));
  }

  /** The slides of a delivery; with several decks, each has its own folder. */
  async function deliveryFiles() {
    const list = delivered();
    const files: ZipEntry[] = [];
    for (const [index, each] of list.entries()) {
      const folder =
        list.length > 1 ? `${String(index + 1).padStart(2, "0")}-${fileSlug(each.name)}/` : "";
      for (const file of await slideFiles(each.slides))
        files.push({ ...file, name: `${folder}${file.name}` });
    }
    return files;
  }

  return {
    decks,
    deck,
    deckIndex,
    slide,
    shownSlide,
    playing,
    choosing,
    busy,
    source,
    prepare: schedule,
    fontIssues,
    coverIn,
    newDeck,
    dress,
    pickDeck,
    step,
    goTo,
    exportSlide,
    exportAll,
    delivered,
    deliveryFiles,
  };
}

export type DeckView = ReturnType<typeof createDeckView>;

/** An SVG as an image source. An image keeps each slide's SVG ids apart from every other one. */
export function slideSource(svg: string) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** A slide's file name in deck order: `03-construction`. */
function slideFile(slide: RenderedSlide, index: number) {
  return `${String(index + 1).padStart(2, "0")}-${fileSlug(slide.name ?? slide.id)}`;
}
