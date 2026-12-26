import { describe, expect, it } from "vitest";
import type { Deck } from "../../schema/deckSchema";
import { applyLook, looks } from "./looks";
import { fontCatalog } from "./fonts/catalog";

describe("applyLook", () => {
  // Wrong behaviour: a look requests an unbundled face and silently falls back on export.
  it("uses exact catalog families, weights and styles for every look", () => {
    for (const look of looks) {
      for (const [name, style] of Object.entries(look.styles)) {
        expect(
          fontCatalog.some(
            (face) =>
              face.family === style.family &&
              face.weight === (style.weight ?? 400) &&
              face.style === (style.italic ? "italic" : "normal"),
          ),
          `${look.id}.${name}`,
        ).toBe(true);
      }
    }
  });
  it("replaces the look's colours and styles and keeps the deck's own", () => {
    const deck: Deck = {
      id: "d",
      name: "Deck",
      palette: { ink: "#ff0000", brand: "#00aa55" },
      styles: { title: { size: 10 }, tag: { size: 12, paint: "brand" } },
      slides: [],
    };
    const ink = looks.find((look) => look.id === "ink");
    if (!ink) throw new Error("the Ink look is missing");
    const dressed = applyLook(deck, ink);
    expect(dressed.palette?.ink).toBe("#f3f3f1");
    expect(dressed.palette?.brand).toBe("#00aa55");
    expect(dressed.styles?.title?.size).toBe(60);
    expect(dressed.styles?.tag).toEqual({ size: 12, paint: "brand" });
    expect(dressed.background).toBe("paper");
  });
});
