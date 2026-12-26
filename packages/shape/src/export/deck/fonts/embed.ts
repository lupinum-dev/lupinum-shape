import type { RenderedSlide } from "../deckRender";
import type { SlideFont } from "../deckSvg";
import { fontCatalog, type CatalogFace } from "./catalog";

/** Export issues are separate from geometry issues produced by synchronous rendering. */
export type SlideFontIssue =
  | { readonly code: "unembedded-font"; readonly family: string }
  | { readonly code: "missing-glyph"; readonly family: string; readonly character: string };

/** CSS Fonts 4 §5.2: search in the preferred direction before crossing the requested weight. */
export function resolveFontFace(font: SlideFont): CatalogFace | undefined {
  const faces = fontCatalog.filter(
    (face) => face.family === font.family && face.style === font.style,
  );
  const rank = (weight: number): number => {
    if (font.weight < 400) return weight <= font.weight ? font.weight - weight : 1000 + weight;
    if (font.weight > 500) return weight >= font.weight ? weight - font.weight : 2000 - weight;
    if (weight >= font.weight && weight <= 500) return weight - font.weight;
    return weight < font.weight ? 1000 - weight : 1000 + weight;
  };
  return faces.sort((a, b) => rank(a.weight) - rank(b.weight))[0];
}

function covers(range: string, character: string): boolean {
  const point = character.codePointAt(0)!;
  return range.split(",").some((part) => {
    const [start, end = start] = part.trim().slice(2).split("-");
    return point >= Number.parseInt(start!, 16) && point <= Number.parseInt(end!, 16);
  });
}

function decodeXml(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (entity, name: string) => {
    switch (name) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default: {
        const point = name.startsWith("#x")
          ? Number.parseInt(name.slice(2), 16)
          : Number.parseInt(name.slice(1), 10);
        return point <= 0x10ffff ? String.fromCodePoint(point) : entity;
      }
    }
  });
}

/** Embed only the used faces. Rendering and live preview never load font bytes. */
export async function embedSlideFonts(
  slide: RenderedSlide,
): Promise<{ svg: string; issues: SlideFontIssue[] }> {
  const issues: SlideFontIssue[] = [];
  const faces = new Set<CatalogFace>();
  const unembedded = new Set<string>();
  for (const font of slide.fonts) {
    const face = resolveFontFace(font);
    if (face) faces.add(face);
    else unembedded.add(font.family);
  }
  for (const family of unembedded) issues.push({ code: "unembedded-font", family });

  // Read the renderer's own XML text nodes, not attributes, defs, or geometry labels.
  // This works in Node as well as browsers without a DOM dependency.
  const missing = new Map<string, Set<string>>();
  for (const [, attributes, body] of slide.svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)) {
    const family = decodeXml(/\bfont-family="([^"]*)"/.exec(attributes!)?.[1] ?? "");
    const familyFaces = [...faces].filter((face) => face.family === family);
    if (!familyFaces.length) continue;
    const characters = missing.get(family) ?? new Set<string>();
    for (const character of decodeXml(body!.replace(/<[^>]*>/g, ""))) {
      if (!familyFaces.some((face) => covers(face.unicodeRange, character)))
        characters.add(character);
    }
    missing.set(family, characters);
  }
  for (const [family, characters] of missing) {
    for (const character of characters) issues.push({ code: "missing-glyph", family, character });
  }

  const rules = await Promise.all(
    [...faces].map(async (face) => {
      const { default: base64 } = await face.load();
      return `@font-face{font-family:"${face.family}";font-weight:${face.weight};font-style:${face.style};src:url(data:font/woff2;base64,${base64}) format("woff2");unicode-range:${face.unicodeRange}}`;
    }),
  );
  if (!rules.length) return { svg: slide.svg, issues };
  const style = `<style>${rules.join("\n")}</style>`;
  const svg = /<defs\b[^>]*>/.test(slide.svg)
    ? slide.svg.replace(/<defs\b[^>]*>/, (defs) =>
        defs.endsWith("/>") ? `${defs.slice(0, -2)}>${style}</defs>` : `${defs}${style}`,
      )
    : slide.svg.replace(/<svg\b[^>]*>/, (svg) => `${svg}<defs>${style}</defs>`);
  return { svg, issues };
}
