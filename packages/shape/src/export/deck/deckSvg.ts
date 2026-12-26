import type { Bounds } from "../../geometry/bounds";
import type { DeckLine, DeckPaint, DeckTextStyle } from "../../schema/deckSchema";
import { escapeXml, linearGradientSvg } from "../svgExport";

/** Everything a slide collects while its tools draw: shared definitions and what went wrong. */
export type SlideSink = {
  readonly palette: Readonly<Record<string, string>>;
  readonly styles: Readonly<Record<string, DeckTextStyle>>;
  readonly defs: string[];
  readonly fonts: SlideFont[];
  /** A document-unique id for a definition. */
  id(prefix: string): string;
  issue(code: DeckIssueCode, detail: string): void;
};

export type SlideFont = {
  readonly family: string;
  readonly weight: number;
  readonly style: "normal" | "italic";
};

export type DeckIssueCode =
  | "missing-ref"
  | "not-tangent"
  | "unknown-token"
  | "unknown-color"
  | "bad-clause";

const fallbackInk = "#111111";

export function color(sink: SlideSink, value: string): string {
  if (value.startsWith("#")) return value;
  const named = sink.palette[value];
  if (named) return named;
  sink.issue("unknown-color", `No colour "${value}" in the palette`);
  return fallbackInk;
}

/**
 * The value of a fill or stroke attribute. A gradient spans `span` in the current user space
 * when given (one gradient across a whole mark), otherwise each shape's own box.
 */
export function paint(sink: SlideSink, value: DeckPaint, span?: Bounds): string {
  if (typeof value === "string") return color(sink, value);
  const id = sink.id(value.type === "linear" ? "lg" : "rg");
  const stops = value.stops
    .map(
      (stop) =>
        `<stop offset="${round(stop.offset)}" stop-color="${color(sink, stop.color)}"${
          stop.opacity === undefined ? "" : ` stop-opacity="${round(stop.opacity)}"`
        } />`,
    )
    .join("");
  if (value.type === "linear") {
    // CSS angles: 0 points up, 90 right, 180 down.
    const radians = (value.angle * Math.PI) / 180;
    const dx = Math.sin(radians);
    const dy = -Math.cos(radians);
    if (span) {
      const w = span.maxX - span.minX;
      const h = span.maxY - span.minY;
      const half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2;
      const cx = span.minX + w / 2;
      const cy = span.minY + h / 2;
      sink.defs.push(
        `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${round(cx - dx * half)}" y1="${round(cy - dy * half)}" x2="${round(cx + dx * half)}" y2="${round(cy + dy * half)}">${stops}</linearGradient>`,
      );
    } else {
      sink.defs.push(
        `<linearGradient id="${id}" x1="${round(0.5 - dx / 2)}" y1="${round(0.5 - dy / 2)}" x2="${round(0.5 + dx / 2)}" y2="${round(0.5 + dy / 2)}">${stops}</linearGradient>`,
      );
    }
    return `url(#${id})`;
  }
  const x = value.x ?? 0.5;
  const y = value.y ?? 0.5;
  const r = value.r ?? 0.5;
  if (span) {
    const w = span.maxX - span.minX;
    const h = span.maxY - span.minY;
    sink.defs.push(
      `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${round(span.minX + x * w)}" cy="${round(span.minY + y * h)}" r="${round(r * Math.max(w, h))}">${stops}</radialGradient>`,
    );
  } else {
    sink.defs.push(
      `<radialGradient id="${id}" cx="${round(x)}" cy="${round(y)}" r="${round(r)}">${stops}</radialGradient>`,
    );
  }
  return `url(#${id})`;
}

/** A paint of the document, drawn exactly as the SVG export draws it. */
export function documentPaint(sink: SlideSink, value: DeckPaint, box?: Bounds): string {
  if (typeof value === "string" || value.type !== "linear") return paint(sink, value, box);
  const id = sink.id("lg");
  sink.defs.push(linearGradientSvg(id, value, (number) => String(exact(number)), box));
  return `url(#${id})`;
}

/**
 * Stroke attributes for a line. `per` divides widths and dashes, for a line drawn inside a
 * group scaled to model units: it stays the same width on the slide at any zoom.
 */
export function strokeAttributes(
  sink: SlideSink,
  line: DeckLine | undefined,
  defaults: { paint: DeckPaint; width: number },
  per = 1,
  span?: Bounds,
): string {
  const width = (line?.width ?? defaults.width) / per;
  const dash = line?.dash ?? "solid";
  const pattern =
    dash === "dashed"
      ? [4, 3]
      : dash === "dotted"
        ? [0, 2.5]
        : dash === "dashdot"
          ? [10, 3, 1.5, 3]
          : null;
  // Dashes scale with the line, but never shorter than they read on a slide.
  const unit = Math.max(width, 1.2 / per);
  return [
    `stroke="${paint(sink, line?.paint ?? defaults.paint, span)}"`,
    `stroke-width="${exact(width)}"`,
    pattern ? `stroke-dasharray="${pattern.map((part) => exact(part * unit)).join(" ")}"` : "",
    dash === "dotted" ? `stroke-linecap="round"` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** A line that fills nothing. */
export function lineAttributes(...args: Parameters<typeof strokeAttributes>) {
  return `fill="none" ${strokeAttributes(...args)}`;
}

export type TextLook = {
  readonly family: string;
  readonly size: number;
  readonly weight: number;
  readonly italic: boolean;
  readonly tracking: number;
  readonly leading: number;
  readonly paint: DeckPaint;
  readonly align: "start" | "middle" | "end";
  readonly upper: boolean;
  readonly halo?: { readonly paint: string; readonly width: number };
};

const defaultLook: TextLook = {
  family: "SF Pro Text, Helvetica Neue, Helvetica, Arial, sans-serif",
  size: 24,
  weight: 400,
  italic: false,
  tracking: 0,
  leading: 1.25,
  paint: "ink",
  align: "start",
  upper: false,
};

/** A text style with its deck style applied first, then the element's own choices. */
export function look(sink: SlideSink, style: DeckTextStyle | undefined, base?: DeckTextStyle) {
  const named = style?.style ?? base?.style;
  const from = named ? sink.styles[named] : undefined;
  if (named && !from) sink.issue("missing-ref", `No text style "${named}"`);
  const merged = { ...defaultLook, ...strip(from), ...strip(base), ...strip(style) };
  // A palette that lacks "ink" still gets readable words.
  return merged.paint === "ink" && !sink.palette.ink ? { ...merged, paint: fallbackInk } : merged;
}

function strip(style: DeckTextStyle | undefined): Partial<TextLook> {
  if (!style) return {};
  const { style: _named, ...rest } = style;
  return rest;
}

/** Words on the slide; lines break at `\n`, the first baseline at `y`. */
export function textSvg(
  sink: SlideSink,
  x: number,
  y: number,
  words: string,
  look: TextLook,
  extra = "",
): string {
  const font: SlideFont = {
    family: look.family,
    weight: look.weight,
    style: look.italic ? "italic" : "normal",
  };
  if (
    !sink.fonts.some(
      (used) =>
        used.family === font.family && used.weight === font.weight && used.style === font.style,
    )
  ) {
    sink.fonts.push(font);
  }
  const lines = (look.upper ? words.toUpperCase() : words).split("\n");
  const spans = lines
    .map(
      (line, index) =>
        `<tspan x="${round(x)}" y="${round(y + index * look.size * look.leading)}">${escapeXml(line)}</tspan>`,
    )
    .join("");
  const halo = look.halo
    ? ` stroke="${color(sink, look.halo.paint)}" stroke-width="${round(look.halo.width)}" stroke-linejoin="round" paint-order="stroke"`
    : "";
  return `<text font-family="${escapeXml(look.family)}" font-size="${round(look.size)}" font-weight="${look.weight}"${
    look.italic ? ` font-style="italic"` : ""
  }${look.tracking ? ` letter-spacing="${round((look.tracking / 1000) * look.size)}"` : ""} text-anchor="${look.align}" fill="${paint(sink, look.paint)}"${halo}${extra}>${spans}</text>`;
}

export function opacityAttribute(value: number | undefined) {
  return value === undefined || value === 1 ? "" : ` opacity="${round(value)}"`;
}

/** For numbers in model units, where a small mark needs more than three decimals. */
export function exact(value: number) {
  return Number(value.toPrecision(9));
}

export function round(value: number) {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}
