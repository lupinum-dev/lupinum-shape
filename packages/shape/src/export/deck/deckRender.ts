import type { ShapeDocument } from "../../model/shapeDocument";
import type { Deck, DeckElement } from "../../schema/deckSchema";
import { buildExportScene } from "../exportScene";
import { markModel, unionBounds } from "./deckGeometry";
import { markParts, placeMark, renderMark, type MarkTool, type Placement } from "./deckMark";
import { paint, round, type DeckIssueCode, type SlideSink, type SlideFont } from "./deckSvg";
import {
  areaTool,
  edgesTool,
  boxTool,
  gridTool,
  labelTool,
  linkTool,
  measureTool,
  ruleTool,
  shapesTool,
  swatchTool,
  textTool,
  zoneTool,
  type SlideContext,
} from "./deckTools";

export type DeckIssue = {
  readonly deck: string;
  readonly slide: string | null;
  /** Index of the element in its slide, or null for the deck itself. */
  readonly element: number | null;
  readonly code: DeckIssueCode;
  readonly detail: string;
};

export type RenderedSlide = {
  readonly id: string;
  readonly name?: string;
  readonly svg: string;
  readonly width: number;
  readonly height: number;
  readonly fonts: readonly SlideFont[];
};

export type RenderedDeck = {
  readonly id: string;
  readonly name: string;
  readonly slides: readonly RenderedSlide[];
  /** Tools that point at geometry the mark no longer has, and words that name nothing. */
  readonly issues: readonly DeckIssue[];
};

/** Every slide of a deck, drawn from the mark as it is now. */
export function renderDeck(document: ShapeDocument, deck: Deck): RenderedDeck {
  const scene = buildExportScene(document.sketch, { precision: 6, includeSource: false });
  const parts = markParts(scene);
  const issues: DeckIssue[] = [];
  let counter = 0;
  let where: { slide: string | null; element: number | null } = { slide: null, element: null };
  const palette = deck.palette ?? {};
  const sinkWith = (defs: string[], fonts: SlideFont[] = []): SlideSink => ({
    palette,
    styles: deck.styles ?? {},
    defs,
    fonts,
    id: (prefix) => `${prefix}-${(counter += 1)}`,
    issue: (code, detail) => issues.push({ deck: deck.id, ...where, code, detail }),
  });
  const painted = unionBounds(parts.map((part) => part.bounds)) ?? scene.summary.bounds;
  const model = markModel(document, deck, painted, sinkWith([]));
  const ink = palette.ink ?? "#111111";
  const width = deck.size?.w ?? 1920;
  const height = deck.size?.h ?? 1080;

  const slides = deck.slides.map((slide): RenderedSlide => {
    const defs: string[] = [];
    const fonts: SlideFont[] = [];
    const sink = sinkWith(defs, fonts);
    // Place every mark first, so a tool may point at a mark drawn after it.
    const placements = new Map<string, Placement>();
    slide.elements.forEach((element, index) => {
      if (element.tool !== "mark") return;
      where = { slide: slide.id, element: index };
      placements.set(element.id, placeMark(element, parts, model, sink));
    });
    const context: SlideContext = { sink, model, parts, placements, ink };
    const body = slide.elements
      .map((element, index) => {
        where = { slide: slide.id, element: index };
        return draw(element, context, parts, ink);
      })
      .join("");
    where = { slide: slide.id, element: null };
    const background = paint(
      sink,
      slide.background ?? deck.background ?? palette.paper ?? "#ffffff",
    );
    return {
      id: slide.id,
      ...(slide.name === undefined ? {} : { name: slide.name }),
      width,
      height,
      fonts,
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${round(width)}" height="${round(height)}" viewBox="0 0 ${round(width)} ${round(height)}"><defs>${defs.join("")}</defs><rect width="${round(width)}" height="${round(height)}" fill="${background}" />${body}</svg>`,
    };
  });
  return { id: deck.id, name: deck.name, slides, issues };
}

/** Every deck of the document. */
export function renderDecks(document: ShapeDocument): RenderedDeck[] {
  return (document.presentation?.decks ?? []).map((deck) => renderDeck(document, deck));
}

function draw(
  element: DeckElement,
  context: SlideContext,
  parts: Parameters<typeof renderMark>[1],
  ink: string,
): string {
  switch (element.tool) {
    case "mark":
      return markOnSlide(element, context, parts, ink);
    case "shapes":
      return shapesTool(element, context);
    case "edges":
      return edgesTool(element, context);
    case "area":
      return areaTool(element, context);
    case "measure":
      return measureTool(element, context);
    case "link":
      return linkTool(element, context);
    case "label":
      return labelTool(element, context);
    case "text":
      return textTool(element, context);
    case "swatch":
      return swatchTool(element, context);
    case "grid":
      return gridTool(element, context);
    case "box":
      return boxTool(element, context);
    case "rule":
      return ruleTool(element, context);
    case "zone":
      return zoneTool(element, context);
  }
}

function markOnSlide(
  tool: MarkTool,
  context: SlideContext,
  parts: Parameters<typeof renderMark>[1],
  ink: string,
) {
  const placement = context.placements.get(tool.id);
  return placement ? renderMark(tool, parts, placement, context.sink, ink) : "";
}
