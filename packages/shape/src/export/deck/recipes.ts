import { resolveEntities } from "../../model/resolveEntity";
import type { ShapeDocument } from "../../model/shapeDocument";
import type { Deck, DeckElement, DeckSlide } from "../../schema/deckSchema";
import { buildExportScene } from "../exportScene";
import type { Bounds } from "../../geometry/bounds";
import { unionBounds } from "./deckGeometry";
import { applyLook, looks, type Look } from "./looks";
import { markParts } from "./deckMark";

const W = 1920;
const margin = 120;

/** Circles whose radii differ by less than this share are one size. */
const sameSize = 1e-6;

/**
 * A first deck for any mark, built from what the mark has: a cover, its circles, its outline, its
 * sizes, its colours, and the mark small and with clear space. Slides that the mark has nothing
 * for are left out. Every number comes from a token or a measure, so the deck follows the mark;
 * the designer edits from here.
 */
export function starterDeck(document: ShapeDocument, look: Look, id = "starter"): Deck {
  const entities = resolveEntities(document.sketch);
  const circles = entities
    .filter((entity) => entity.kind === "circle")
    .map((circle) => ({ id: String(circle.id), radius: circle.radius, center: circle.center }))
    .sort((a, b) => b.radius - a.radius);
  const fills = document.sketch.regions.map((region) => String(region.id));
  const colours = uniqueColours(document);
  const smallest = circles.at(-1);
  const sizes = radiusFamilies(circles);
  const scene = buildExportScene(document.sketch, { precision: 6, includeSource: false });
  const painted = unionBounds(markParts(scene).map((part) => part.bounds));
  const view = constructionView(painted, circles);
  const clear = smallest && painted ? clearSpaceOf(painted, smallest.radius) : null;

  const slides: DeckSlide[] = [cover(circles.length > 0, titleFits(document.title, look))];
  if (circles.length) slides.push(construction(view));
  const curved = entities.some((entity) => entity.kind === "circle" || entity.kind === "arc");
  if (fills.length) slides.push(outline(curved));
  if (sizes.length > 1) slides.push(proportion(sizes, view));
  if (fills.length) slides.push(colour(colours));
  if (fills.length) slides.push(smallAndClear(clear));

  return applyLook(
    {
      id,
      name: `${look.name} starter`,
      ...(smallest ? { unit: { of: smallest.id, measure: "radius", symbol: "u" } } : {}),
      slides,
    },
    look,
  );
}

/** What the document presents: its saved decks, or a starter deck when it has none yet. */
export function presentedDecks(document: ShapeDocument): readonly Deck[] {
  const saved = document.presentation?.decks ?? [];
  return saved.length ? saved : [starterDeck(document, looks[0]!)];
}

type Circle = { id: string; radius: number; center: { x: number; y: number } };
type View = { x: number; y: number; w: number; h: number };

/** One circle per size, largest first. */
function radiusFamilies(circles: readonly Circle[]) {
  const families: Circle[] = [];
  for (const circle of circles) {
    const last = families.at(-1);
    if (!last || Math.abs(last.radius - circle.radius) > sameSize * last.radius)
      families.push(circle);
  }
  return families;
}

/**
 * The box that holds the painted mark and every whole circle, so a construction slide shows the
 * circles that reach past the mark instead of cutting them at the frame.
 */
function constructionView(painted: Bounds | null, circles: readonly Circle[]): View | undefined {
  const box = unionBounds([
    painted,
    ...circles.map(({ center, radius }) => ({
      minX: center.x - radius,
      minY: center.y - radius,
      maxX: center.x + radius,
      maxY: center.y + radius,
    })),
  ]);
  return box
    ? { x: box.minX, y: box.minY, w: box.maxX - box.minX, h: box.maxY - box.minY }
    : undefined;
}

/** Widest title, in slide pixels, that the cover's text column holds beside the mark. */
const coverColumn = 820;

/**
 * Whether the title fits the cover's column in the display style. Text is not measured here, so
 * this uses an average letter width; a title that may not fit takes the smaller title style.
 */
function titleFits(title: string, look: Look) {
  const display = look.styles.display;
  const average = display.upper ? 0.62 : 0.52;
  return title.length * average * (display.size ?? 120) <= coverColumn;
}

/**
 * Clear space: a quarter of the mark's height, in half units of its smallest circle, and the view
 * that holds the mark with that space around it, so the zone fills its frame.
 */
function clearSpaceOf(painted: Bounds, unit: number) {
  const height = painted.maxY - painted.minY;
  const by = Math.max(0.5, Math.round(((0.25 * height) / unit) * 2) / 2);
  const grow = by * unit;
  const view: View = {
    x: painted.minX - grow,
    y: painted.minY - grow,
    w: painted.maxX - painted.minX + 2 * grow,
    h: height + 2 * grow,
  };
  return { by, view };
}

function heading(label: string, title: string): DeckElement[] {
  return [
    { tool: "text", x: margin, y: 132, text: label, font: { style: "label" } },
    { tool: "text", x: margin, y: 214, text: title, font: { style: "title" } },
  ];
}

const coverSize: DeckElement[] = [
  {
    tool: "text",
    x: margin,
    y: 1000,
    text: "{width} × {height} {unit}",
    font: { style: "caption" },
  },
];

function cover(hasCircles: boolean, fits: boolean): DeckSlide {
  return {
    id: "cover",
    name: "Cover",
    elements: [
      { tool: "mark", id: "m", frame: { x: 1000, y: 160, w: 760, h: 760 } },
      { tool: "text", x: margin, y: 420, text: "Construction study", font: { style: "label" } },
      {
        tool: "text",
        x: margin,
        y: 540,
        text: "{title}",
        font: { style: fits ? "display" : "title" },
      },
      {
        tool: "text",
        x: margin,
        y: 640,
        text: hasCircles
          ? "Built from {count:circles|word} circles."
          : "Drawn with exact geometry.",
        font: { style: "lead" },
      },
      {
        tool: "rule",
        x1: margin,
        y1: 960,
        x2: W - margin,
        y2: 960,
        line: { paint: "line", width: 1 },
      },
      // The size means something only in units of the mark's own circle.
      ...(hasCircles ? coverSize : []),
    ],
  };
}

function construction(view: View | undefined): DeckSlide {
  return {
    id: "construction",
    name: "Construction",
    elements: [
      ...heading("Construction", "{count:circles|Word} circles"),
      {
        tool: "text",
        x: margin,
        y: 300,
        text: "Every curve of the mark\nis an arc of one of them.",
        font: { style: "body" },
      },
      {
        tool: "mark",
        id: "m",
        frame: { x: 760, y: 120, w: 1040, h: 840 },
        pad: 40,
        opacity: 0.18,
        ...(view ? { view } : {}),
      },
      {
        tool: "shapes",
        on: "m",
        whole: true,
        line: { paint: "ink", width: 1.25 },
        centers: { size: 3, paint: "accent" },
      },
      { tool: "edges", on: "m", line: { paint: "ink", width: 2.5 } },
    ],
  };
}

function outline(curved: boolean): DeckSlide {
  return {
    id: "outline",
    name: "Outline",
    elements: [
      ...heading("Outline", "Edge by edge"),
      {
        tool: "text",
        x: margin,
        y: 300,
        text: curved
          ? "Each edge is cut from a circle\nor a line. A dot marks where\nthe outline runs on smoothly,\na ring where it turns a corner."
          : "Every edge is a straight line.\nA ring marks each corner.",
        font: { style: "body" },
      },
      { tool: "mark", id: "m", frame: { x: 760, y: 120, w: 1040, h: 840 }, pad: 40, fill: false },
      {
        tool: "edges",
        on: "m",
        line: { paint: "ink", width: 3 },
        joins: { size: 7, paint: "accent" },
      },
    ],
  };
}

function proportion(sizes: readonly Circle[], view: View | undefined): DeckSlide {
  const shown = sizes.slice(0, 4);
  return {
    id: "proportion",
    name: "Proportion",
    elements: [
      ...heading("Proportion", "Radii in units of the smallest circle"),
      {
        tool: "mark",
        id: "m",
        frame: { x: 760, y: 120, w: 1040, h: 840 },
        pad: 60,
        opacity: 0.12,
        ...(view ? { view } : {}),
      },
      {
        tool: "shapes",
        on: "m",
        ids: shown.map((size) => size.id),
        whole: true,
        line: { paint: "ink", width: 1.5 },
        centers: { size: 3, paint: "accent" },
        labels: { text: "{r}", angle: -45, offset: 14, font: { style: "measure" } },
      },
      ...shown.map((size, index): DeckElement => ({
        tool: "text",
        x: margin,
        y: 360 + index * 72,
        text: `{r:${size.id}} {unit} · {name:${size.id}}`,
        font: { style: "lead" },
      })),
    ],
  };
}

/**
 * One swatch per colour the mark paints, in fill order. A fill without its own colour takes the
 * ink of wherever the mark is placed; it shows as the deck's ink.
 */
function uniqueColours(document: ShapeDocument): string[] {
  const seen = new Map<string, string>();
  for (const region of document.sketch.regions) {
    const own =
      typeof region.fill === "string" && region.fill.startsWith("#") ? region.fill : "ink";
    const key = own.toLowerCase();
    if (!seen.has(key)) seen.set(key, own === "ink" ? "ink" : String(region.id));
  }
  return [...seen.values()];
}

function colour(colours: readonly string[]): DeckSlide {
  const shown = colours.slice(0, 6);
  const chip = 200;
  const gap = 32;
  return {
    id: "colour",
    name: "Colour",
    elements: [
      ...heading("Colour", shown.length === 1 ? "One colour" : "The colours"),
      ...shown.map((region, index): DeckElement => ({
        tool: "swatch",
        gap: 36,
        x: margin + index * (chip + gap),
        y: 300,
        w: chip,
        h: chip,
        radius: 6,
        paint: region === "ink" ? "ink" : { region },
        text: region === "ink" ? "Ink · {hex}\nTakes the colour it is placed in" : "{hex}\n{rgb}",
        font: { style: "caption" },
        line: { paint: "line", width: 1 },
      })),
      {
        tool: "box",
        x: margin,
        y: 620,
        w: 820,
        h: 340,
        paint: "paper",
        line: { paint: "line", width: 1 },
      },
      { tool: "mark", id: "m", frame: { x: margin, y: 620, w: 820, h: 340 }, pad: 60 },
      { tool: "box", x: 980, y: 620, w: 820, h: 340, paint: "ink" },
      {
        tool: "mark",
        id: "m2",
        frame: { x: 980, y: 620, w: 820, h: 340 },
        pad: 60,
        paint: "paper",
      },
    ],
  };
}

function smallAndClear(clear: { by: number; view: View } | null): DeckSlide {
  const pixels = [128, 64, 32, 16];
  let x = 1040;
  const base = 760;
  const strip = pixels.flatMap((size, index): DeckElement[] => {
    const left = x;
    x += size + 72;
    return [
      { tool: "mark", id: `s${index}`, frame: { x: left, y: base - size, w: size, h: size } },
      { tool: "text", x: left, y: base + 40, text: `${size} px`, font: { style: "caption" } },
    ];
  });
  return {
    id: "small",
    name: "Small and clear",
    elements: [
      ...heading("In use", clear ? "Clear space and small sizes" : "Small sizes"),
      ...(clear
        ? ([
            {
              tool: "mark",
              id: "m",
              frame: { x: margin, y: 330, w: 640, h: 540 },
              view: clear.view,
            },
            {
              tool: "zone",
              on: "m",
              by: clear.by,
              hatch: true,
              line: { paint: "accent", width: 1 },
            },
            {
              tool: "text",
              x: margin,
              y: 930,
              text: `Keep ${clear.by} {unit} free on every side.`,
              font: { style: "caption" },
            },
          ] satisfies DeckElement[])
        : ([
            { tool: "mark", id: "m", frame: { x: margin, y: 330, w: 640, h: 540 }, pad: 80 },
          ] satisfies DeckElement[])),
      ...strip,
    ],
  };
}
