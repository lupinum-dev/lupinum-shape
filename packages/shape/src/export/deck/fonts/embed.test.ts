import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { describe, expect, it } from "vitest";
import { createDocument } from "../../../model/shapeDocument";
import type { DeckElement, DeckTextStyle } from "../../../schema/deckSchema";
import { renderDeck } from "../deckRender";
import { fontCatalog } from "./catalog";
import { embedSlideFonts } from "./embed";

function slide(
  text = "Portable type",
  style: DeckTextStyle = { family: "Inter", weight: 600 },
  extra: DeckElement[] = [],
) {
  const document = createDocument({ title: "Fonts" });
  return renderDeck(document, {
    id: "deck",
    name: "Fonts",
    size: { w: 400, h: 120 },
    slides: [
      {
        id: "slide",
        elements: [{ tool: "text", x: 10, y: 45, text, font: { size: 32, ...style } }, ...extra],
      },
    ],
  }).slides[0]!;
}

describe("embedSlideFonts", () => {
  // Wrong behaviour: the renderer omits used faces or embedding repeats their data for each text.
  it("records and embeds a used face once, leaving the rendered text unchanged", async () => {
    const rendered = slide("One", { family: "Inter", weight: 600 }, [
      { tool: "text", x: 10, y: 90, text: "Two", font: { family: "Inter", weight: 600 } },
    ]);
    expect(rendered.fonts).toEqual([{ family: "Inter", weight: 600, style: "normal" }]);
    expect(rendered.svg).not.toContain("@font-face");
    const embedded = await embedSlideFonts(rendered);
    expect(embedded.issues).toEqual([]);
    expect(embedded.svg.match(/@font-face/g)).toHaveLength(1);
    expect(embedded.svg).toContain(
      '<defs><style>@font-face{font-family:"Inter";font-weight:600;font-style:normal;src:url(data:font/woff2;base64,',
    );
    expect(embedded.svg.replace(/<style>[\s\S]*?<\/style>/, "")).toBe(rendered.svg);
  });

  // Wrong behaviour: numeric distance is used instead of CSS's directional search.
  it.each([
    { family: "Inter", weight: 650, chosen: 700 },
    { family: "Inter", weight: 300, chosen: 400 },
    { family: "Inter", weight: 450, chosen: 500 },
    { family: "EB Garamond", weight: 450, chosen: 400 },
    { family: "Inter", weight: 800, chosen: 700 },
  ])("matches $family $weight to $chosen", async ({ family, weight, chosen }) => {
    const embedded = await embedSlideFonts(slide("Type", { family, weight }));
    expect(embedded.svg).toContain(`@font-face{font-family:"${family}";font-weight:${chosen};`);
    expect(embedded.issues).toEqual([]);
  });

  // Wrong behaviour: unbundled families silently change to a bundled family.
  it("reports Helvetica Neue without adding a rule or changing text", async () => {
    const rendered = slide("Type", { family: "Helvetica Neue" });
    expect(rendered.fonts).toEqual([{ family: "Helvetica Neue", weight: 400, style: "normal" }]);
    expect(await embedSlideFonts(rendered)).toEqual({
      svg: rendered.svg,
      issues: [{ code: "unembedded-font", family: "Helvetica Neue" }],
    });
  });

  // Wrong behaviour: italic text loads the normal face, or fonts leak between slides.
  it("collects default weight and italic separately for each slide", async () => {
    const rendered = slide("Italic", { family: "Inter", italic: true });
    expect(rendered.fonts).toEqual([{ family: "Inter", weight: 400, style: "italic" }]);
    expect((await embedSlideFonts(rendered)).svg).toContain("font-weight:400;font-style:italic;");
    expect(slide("Normal", { family: "Inter" }).fonts).toEqual([
      { family: "Inter", weight: 400, style: "normal" },
    ]);
  });

  // Wrong behaviour: math and Greek outside the latin range are declared portable.
  it("reports literal uncovered characters once per family, after XML decoding", async () => {
    const inter = fontCatalog.find(
      (face) => face.family === "Inter" && face.weight === 600 && face.style === "normal",
    )!;
    expect(inter.unicodeRange).toBe(
      "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD",
    );
    const embedded = await embedSlideFonts(slide("≈ φ ≈ & < > − €"));
    expect(embedded.issues).toEqual([
      { code: "missing-glyph", family: "Inter", character: "≈" },
      { code: "missing-glyph", family: "Inter", character: "φ" },
    ]);
  });

  // Wrong behaviour: slides without definitions never receive the embedded rule.
  it.each(["", "<defs />"])(
    "fills definitions %s and deduplicates requests resolving to the same face",
    async (defs) => {
      const rendered = slide("Type", { family: "Inter", weight: 650 }, [
        { tool: "text", x: 10, y: 90, text: "Bold", font: { family: "Inter", weight: 700 } },
      ]);
      const embedded = await embedSlideFonts({
        ...rendered,
        svg: rendered.svg.replace("<defs></defs>", defs),
      });
      expect(embedded.svg.match(/@font-face/g)).toHaveLength(1);
      expect(embedded.svg).toMatch(/<defs\s*><style>/);
    },
  );

  // Wrong behaviour: a corrupt bundled face or wrong font identity leaves raster text empty.
  it("rasterises text with only the bundled face and no system fonts", async () => {
    const rendered = slide();
    const embedded = await embedSlideFonts(rendered);
    const face = fontCatalog.find(
      (face) => face.family === "Inter" && face.weight === 600 && face.style === "normal",
    )!;
    const directory = await mkdtemp(join(tmpdir(), "shape-font-"));
    try {
      const file = join(directory, "inter-600.woff2");
      await writeFile(file, Buffer.from((await face.load()).default, "base64"));
      // Node resvg accepts SFNT fonts, so decode these same WOFF2 bytes for its font loader.
      const ttf = join(directory, "inter-600.ttf");
      await promisify(execFile)(process.execPath, [
        createRequire(import.meta.url).resolve("wawoff2/bin/woff2_decompress.js"),
        file,
        ttf,
      ]);
      // Remove the slide background so only text can produce non-transparent pixels.
      const svg = embedded.svg.replace(/<rect\b[^>]*\/>/, "");
      const without = new Resvg(svg, { font: { loadSystemFonts: false } }).render();
      expect(without.pixels.some((value, index) => index % 4 === 3 && value > 0)).toBe(false);
      const image = new Resvg(svg, {
        font: { loadSystemFonts: false, fontFiles: [ttf] },
      }).render();
      expect(image.pixels.some((value, index) => index % 4 === 3 && value > 0)).toBe(true);
      expect(image.asPng().subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
