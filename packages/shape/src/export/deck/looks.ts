import type { Deck, DeckTextStyle } from "../../schema/deckSchema";

/**
 * A look dresses a deck: its colours and its type. Every look names the same colours and styles,
 * and recipes use only these names, so any look fits any recipe. Families come from the bundled
 * open-licence set, so an exported slide looks the same on every machine.
 */
export type LookColor = "paper" | "ink" | "accent" | "muted" | "line";
export type LookStyle =
  | "display"
  | "title"
  | "lead"
  | "body"
  | "label"
  | "caption"
  | "measure"
  | "numeral";

export type Look = {
  readonly id: string;
  readonly name: string;
  /** One line on when the look fits, for the picker. */
  readonly hint: string;
  readonly palette: Readonly<Record<LookColor, string>>;
  readonly styles: Readonly<Record<LookStyle, DeckTextStyle>>;
};

const sans = "Inter";
const mono = "IBM Plex Mono";

export const looks: readonly Look[] = [
  {
    id: "paper",
    name: "Paper",
    hint: "Warm and editorial, for a mark with a story",
    palette: {
      paper: "#f6f3ec",
      ink: "#1c1b19",
      accent: "#b2442c",
      muted: "#8a857b",
      line: "#d8d2c6",
    },
    styles: {
      display: { family: "EB Garamond", size: 128, weight: 400, tracking: -20, leading: 1.02 },
      title: { family: "EB Garamond", size: 64, weight: 400, tracking: -10, leading: 1.08 },
      lead: { family: "EB Garamond", size: 32, weight: 400, italic: true, leading: 1.3 },
      body: { family: sans, size: 21, weight: 400, leading: 1.5, paint: "ink" },
      label: { family: sans, size: 14, weight: 600, tracking: 90, upper: true, paint: "muted" },
      caption: { family: sans, size: 15, weight: 400, leading: 1.4, paint: "muted" },
      measure: { family: mono, size: 17, weight: 500, paint: "accent" },
      numeral: { family: "EB Garamond", size: 220, weight: 400, tracking: -30, paint: "accent" },
    },
  },
  {
    id: "ink",
    name: "Ink",
    hint: "Dark stage, the mark lit like a product",
    palette: {
      paper: "#0b0b0c",
      ink: "#f3f3f1",
      accent: "#e3b25b",
      muted: "#8b8b90",
      line: "#2b2b2f",
    },
    styles: {
      display: { family: sans, size: 120, weight: 700, tracking: -45, leading: 1.0 },
      title: { family: sans, size: 60, weight: 600, tracking: -25, leading: 1.06 },
      lead: { family: sans, size: 30, weight: 400, tracking: -8, leading: 1.35, paint: "muted" },
      body: { family: sans, size: 21, weight: 400, leading: 1.5, paint: "muted" },
      label: { family: sans, size: 14, weight: 600, tracking: 100, upper: true, paint: "muted" },
      caption: { family: sans, size: 15, weight: 400, leading: 1.4, paint: "muted" },
      measure: { family: mono, size: 17, weight: 400, paint: "accent" },
      numeral: { family: sans, size: 240, weight: 700, tracking: -60, paint: "accent" },
    },
  },
  {
    id: "blueprint",
    name: "Blueprint",
    hint: "Technical drawing, for showing the construction",
    palette: {
      paper: "#12306a",
      ink: "#eaf1ff",
      accent: "#ffd166",
      muted: "#93a9d8",
      line: "#3a5a9e",
    },
    styles: {
      display: {
        family: "Barlow Condensed",
        size: 132,
        weight: 600,
        tracking: 0,
        upper: true,
        leading: 0.96,
      },
      title: {
        family: "Barlow Condensed",
        size: 64,
        weight: 600,
        tracking: 10,
        upper: true,
        leading: 1.0,
      },
      lead: { family: mono, size: 24, weight: 400, leading: 1.45 },
      body: { family: mono, size: 18, weight: 400, leading: 1.55, paint: "muted" },
      label: { family: mono, size: 14, weight: 500, tracking: 60, upper: true, paint: "muted" },
      caption: { family: mono, size: 14, weight: 400, leading: 1.45, paint: "muted" },
      measure: { family: mono, size: 17, weight: 500, paint: "accent" },
      numeral: { family: "Barlow Condensed", size: 240, weight: 600, paint: "accent" },
    },
  },
  {
    id: "gallery",
    name: "Gallery",
    hint: "White wall, high contrast type, the mark as the artwork",
    palette: {
      paper: "#ffffff",
      ink: "#111111",
      accent: "#7b5b3a",
      muted: "#9b9b9b",
      line: "#e6e6e6",
    },
    styles: {
      display: { family: "Playfair Display", size: 124, weight: 400, tracking: -15, leading: 1.02 },
      title: { family: "Playfair Display", size: 60, weight: 400, tracking: -5, leading: 1.08 },
      lead: { family: "Playfair Display", size: 30, weight: 400, italic: true, leading: 1.32 },
      body: { family: sans, size: 20, weight: 400, leading: 1.55 },
      label: { family: sans, size: 13, weight: 500, tracking: 140, upper: true, paint: "muted" },
      caption: { family: sans, size: 14, weight: 400, leading: 1.45, paint: "muted" },
      measure: { family: sans, size: 16, weight: 500, paint: "accent" },
      numeral: { family: "Playfair Display", size: 230, weight: 700, paint: "ink" },
    },
  },
];

/**
 * The deck dressed in `look`: the look's colours and styles replace the ones of the same name,
 * and the deck's own extra colours and styles stay, so slides that use them keep working.
 */
export function applyLook(deck: Deck, look: Look): Deck {
  return {
    ...deck,
    background: "paper",
    palette: { ...deck.palette, ...look.palette },
    styles: { ...deck.styles, ...look.styles },
  };
}
