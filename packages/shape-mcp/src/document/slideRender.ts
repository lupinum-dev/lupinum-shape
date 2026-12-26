import { Effect } from "effect";
import { embedSlideFonts, presentedDecks, renderDeck } from "@lupinum/shape/export";
import type { ShapeDocument } from "@lupinum/shape/model";
import { overview } from "../logo/present";
import { toPng } from "../logo/picture";
import { AgentInputError, AgentRenderError, type SlideSelection } from "../protocol";

/**
 * The document's slides as Studio shows them: one of them, or a picture of the whole deck. A
 * document without a saved deck gets the starter deck Studio would build.
 */
export const renderSlides = Effect.fn("Agent.renderSlides")(function* (
  document: ShapeDocument,
  input: SlideSelection,
) {
  const decks = presentedDecks(document);
  const deck = input.deck === undefined ? decks[0] : decks.find((each) => each.id === input.deck);
  if (!deck)
    return yield* Effect.fail(
      AgentInputError.make({
        message: `There is no deck ${input.deck}; decks: ${decks.map((each) => each.id).join(", ")}`,
      }),
    );
  if (input.slide === undefined && input.format === "svg")
    return yield* Effect.fail(
      AgentInputError.make({ message: "Name a slide for SVG; the whole deck comes as one PNG" }),
    );
  const { slides, issues } = yield* Effect.try({
    try: () => renderDeck(document, deck),
    catch: () => AgentRenderError.make({ message: "Unable to render slides" }),
  });
  const slide = input.slide === undefined ? undefined : slides[input.slide];
  if (input.slide !== undefined && !slide)
    return yield* Effect.fail(
      AgentInputError.make({
        message: `Slide ${input.slide} does not exist; the deck has ${slides.length}, counted from 0`,
      }),
    );
  const contents = yield* Effect.tryPromise({
    try: async () => {
      if (!slide) return overview(slides.map((each) => each.svg));
      if (input.format === "svg") return (await embedSlideFonts(slide)).svg;
      return toPng(slide.svg, slide.width * (input.scale ?? 1));
    },
    catch: () => AgentRenderError.make({ message: "Unable to render slides" }),
  });
  return {
    contents,
    metadata: {
      deck: { id: deck.id, name: deck.name, saved: Boolean(document.presentation?.decks?.length) },
      slides: slides.map(({ id, name, width, height }, index) => ({
        index,
        id,
        ...(name ? { name } : {}),
        width,
        height,
      })),
      issues,
    },
  };
});
