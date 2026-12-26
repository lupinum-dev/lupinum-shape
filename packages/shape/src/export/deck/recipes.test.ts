import { describe, expect, it } from "vitest";
import { unsafeBrandRegionId } from "../../model/ids";
import type { SketchRegion } from "../../model/region";
import { createShapeDocument } from "../../model/shapeDocument";
import { entityId } from "../../test/idHelpers";
import { sketchFixture, type FixtureResolvedSketchEntity } from "../../test/sketchFixture";
import { renderDeck } from "./deckRender";
import { looks } from "./looks";
import { starterDeck } from "./recipes";

const circle = (id: string, x: number, y: number, radius: number): FixtureResolvedSketchEntity => ({
  id: entityId(id),
  kind: "circle",
  center: { x, y },
  radius,
  construction: false,
  appearance: { stroke: "none" },
});
const disc = (id: string, of: string, fill: string): SketchRegion => ({
  id: unsafeBrandRegionId(id),
  area: { inside: [{ entityId: entityId(of) }], outside: [] },
  fill,
  fillRule: "nonzero",
  outerSeedEntityId: entityId(of),
  holeSeedEntityIds: [],
});

function documentWith(entities: FixtureResolvedSketchEntity[], regions: SketchRegion[]) {
  const sketch = sketchFixture({
    constraints: [],
    dimensions: [],
    entities,
    regions,
    weldByCoordinate: true,
  });
  return createShapeDocument(sketch, {}, "Study");
}

describe("starterDeck", () => {
  it.each([
    {
      name: "circles of two sizes with fills",
      entities: [circle("a", 0, 0, 30), circle("b", 60, 0, 10)],
      regions: [disc("fa", "a", "#ff0000"), disc("fb", "b", "#ff0000")],
      slides: ["cover", "construction", "outline", "proportion", "colour", "small"],
    },
    {
      name: "circles of one size",
      entities: [circle("a", 0, 0, 20), circle("b", 50, 0, 20)],
      regions: [disc("fa", "a", "currentColor")],
      slides: ["cover", "construction", "outline", "colour", "small"],
    },
    {
      name: "circles with nothing filled",
      entities: [circle("a", 0, 0, 20), circle("b", 50, 0, 5)],
      regions: [],
      slides: ["cover", "construction", "proportion"],
    },
  ])("shows only what the mark has: $name", ({ entities, regions, slides }) => {
    const document = documentWith(entities, regions);
    for (const look of looks) {
      const deck = starterDeck(document, look);
      expect(deck.slides.map((slide) => slide.id)).toEqual(slides);
      expect(renderDeck(document, deck).issues).toEqual([]);
    }
  });

  it("shows one swatch per colour, not per fill", () => {
    const document = documentWith(
      [circle("a", 0, 0, 30), circle("b", 60, 0, 10), circle("c", 120, 0, 10)],
      [disc("fa", "a", "#ff0000"), disc("fb", "b", "#FF0000"), disc("fc", "c", "#0000ff")],
    );
    const colour = starterDeck(document, looks[0]!).slides.find((slide) => slide.id === "colour");
    const swatches = colour?.elements.filter((element) => element.tool === "swatch") ?? [];
    expect(swatches.map((swatch) => swatch.paint)).toEqual([{ region: "fa" }, { region: "fc" }]);
  });
});
