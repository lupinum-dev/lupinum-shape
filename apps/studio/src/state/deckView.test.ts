import { looks } from "@lupinum/shape/export";
import { describe, expect, it } from "vitest";
import { createDeckView } from "./deckView";
import { createStudio } from "./studio";

const deck = (id: string, slides: number) => ({
  id,
  name: id,
  slides: Array.from({ length: slides }, (_, index) => ({
    id: `${id}-${index + 1}`,
    elements: [],
  })),
});

function studioWithDecks(...decks: ReturnType<typeof deck>[]) {
  const studio = createStudio();
  studio.newDocument();
  studio.setPresentation({ decks }, "Decks");
  return studio;
}

describe("the deck view", () => {
  it("stays on the first and last slide at either end", () => {
    const view = createDeckView(studioWithDecks(deck("a", 3)));
    view.step(-1);
    expect(view.slide.value?.id).toBe("a-1");
    view.step(5);
    expect(view.slide.value?.id).toBe("a-3");
    view.step(1);
    expect(view.shownSlide.value).toBe(2);
    view.step(-1);
    expect(view.slide.value?.id).toBe("a-2");
  });

  it("starts another deck on its first slide", () => {
    const view = createDeckView(studioWithDecks(deck("a", 4), deck("b", 2)));
    view.goTo(3);
    view.pickDeck(1);
    expect(view.slide.value?.id).toBe("b-1");
  });

  it("shows the last slide when the deck loses the slide on screen", () => {
    const studio = studioWithDecks(deck("a", 5));
    const view = createDeckView(studio);
    view.goTo(4);
    studio.setPresentation({ decks: [deck("a", 2)] }, "Remove slides");
    expect(view.slide.value?.id).toBe("a-2");
    view.step(-1);
    expect(view.slide.value?.id).toBe("a-1");
  });

  it("adds a new deck under a free id and shows it", () => {
    const studio = studioWithDecks(deck("deck-2", 1));
    const view = createDeckView(studio);
    view.newDeck(looks[0]!);
    const ids = studio.doc.value.presentation?.decks?.map((each) => each.id);
    expect(ids).toEqual(["deck-2", "deck-3"]);
    expect(view.deck.value?.id).toBe("deck-3");
  });

  it("dresses only the deck on screen", () => {
    const studio = studioWithDecks(deck("a", 1), deck("b", 1));
    const view = createDeckView(studio);
    view.pickDeck(1);
    view.dress(looks[1]!);
    const [first, second] = studio.doc.value.presentation?.decks ?? [];
    expect(first?.palette).toBeUndefined();
    expect(second?.palette?.paper).toBe(looks[1]!.palette.paper);
  });
});
