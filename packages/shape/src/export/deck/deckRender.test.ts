import { createHash } from "node:crypto";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { unsafeBrandRegionId, unsafeBrandStrokeId } from "../../model/ids";
import type { RegionArea, SketchRegion } from "../../model/region";
import { createShapeDocument, serializeShapeDocument } from "../../model/shapeDocument";
import type { Deck, DeckElement, DeckPaint } from "../../schema/deckSchema";
import { parseShapeDocumentEffect } from "../../schema/parseShapeDocumentEffect";
import { entityId } from "../../test/idHelpers";
import { regionPathArea } from "../../test/regionPathArea";
import { sketchFixture, type FixtureResolvedSketchEntity } from "../../test/sketchFixture";
import { exportSketchSvg } from "../svgExport";
import { renderDeck } from "./deckRender";

const circle = (id: string, x: number, y: number, radius: number): FixtureResolvedSketchEntity => ({
  id: entityId(id),
  kind: "circle",
  center: { x, y },
  radius,
  construction: false,
  appearance: { stroke: "none" },
});
const line = (
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): FixtureResolvedSketchEntity => ({
  id: entityId(id),
  kind: "line",
  start: { x: x1, y: y1 },
  end: { x: x2, y: y2 },
  construction: false,
  appearance: { stroke: "none" },
});
const clause = (inside: string[], outside: string[] = []): RegionArea => ({
  inside: inside.map((id) => ({ entityId: entityId(id) })),
  outside: outside.map((id) => ({ entityId: entityId(id) })),
});
const fill = (id: string, color: string, [first, ...rest]: RegionArea[]): SketchRegion => ({
  id: unsafeBrandRegionId(id),
  area: { ...first!, ...(rest.length ? { alternatives: rest } : {}) },
  fill: color,
  fillRule: "nonzero",
  outerSeedEntityId: first!.inside[0]!.entityId,
  holeSeedEntityIds: [],
});

/** A document with one deck of one slide: the mark "m" fills a 1000 px square. */
function render(
  entities: FixtureResolvedSketchEntity[],
  regions: SketchRegion[],
  elements: DeckElement[],
  paint?: DeckPaint,
) {
  const sketch = sketchFixture({
    constraints: [],
    dimensions: [],
    entities,
    regions,
    weldByCoordinate: true,
  });
  const document = createShapeDocument(sketch, {}, "Test");
  const deck: Deck = {
    id: "deck",
    name: "Test",
    unit: { of: "u", measure: "radius", symbol: "u" },
    slides: [
      {
        id: "slide",
        elements: [
          {
            tool: "mark",
            id: "m",
            frame: { x: 0, y: 0, w: 1000, h: 1000 },
            ...(paint ? { paint } : {}),
          },
          ...elements,
        ],
      },
    ],
  };
  const rendered = renderDeck(document, deck);
  return { svg: rendered.slides[0]!.svg, issues: rendered.issues, document, deck };
}

describe("deck tools on the mark", () => {
  // Wrong behaviour: a measure or a tangent label keeps the number or place it was made with.
  it.each([
    { radius: 10, other: 20, words: ">R5<", touching: true },
    { radius: 12, other: 22, words: ">R6<", touching: true },
    { radius: 12, other: 30, words: ">R6<", touching: false },
  ])("measures r $radius and checks the contact anew", ({ radius, other, words, touching }) => {
    const { svg, issues } = render(
      [circle("a", 0, 0, radius), circle("b", other, 0, 10), circle("u", 100, 0, 2)],
      [fill("disc", "#000000", [clause(["a"]), clause(["b"])])],
      [
        { tool: "measure", on: "m", kind: "radius", of: "a", text: "R{value}" },
        { tool: "label", on: "m", at: { touch: "a", with: "b" }, text: "Touch", dx: 20, dy: -20 },
      ],
    );
    expect(svg).toContain(words);
    expect(issues.some((issue) => issue.code === "not-tangent")).toBe(!touching);
  });

  // Wrong behaviour: an anchor fixed at an angle measures a slanted chord once the circles turn.
  it.each([
    { x: 7, y: 0 },
    { x: 4.95, y: 4.95 },
  ])("measures the gap between facing circles at ($x, $y)", ({ x, y }) => {
    const { svg } = render(
      [circle("a", 0, 0, 5), circle("b", x, y, 5), circle("u", 100, 0, 1)],
      [fill("lens", "#000000", [clause(["a", "b"])])],
      [
        {
          tool: "measure",
          on: "m",
          kind: "distance",
          from: { around: "a", facing: "b" },
          to: { around: "b", facing: "a" },
          text: "w {value}",
        },
      ],
    );
    expect(svg).toContain(">w 3<");
  });

  // Wrong behaviour: a deleted circle silently drops the slide, or draws the measure somewhere wrong.
  it("reports a tool whose geometry is gone and still draws the rest", () => {
    const { svg, issues } = render(
      [circle("a", 0, 0, 10), circle("u", 100, 0, 2)],
      [fill("disc", "#000000", [clause(["a"])])],
      [
        { tool: "measure", on: "m", kind: "radius", of: "gone" },
        { tool: "text", x: 10, y: 10, text: "Still here" },
      ],
    );
    expect(issues).toEqual([
      {
        deck: "deck",
        slide: "slide",
        element: 1,
        code: "missing-ref",
        detail: 'No circle or arc "gone"',
      },
    ]);
    expect(svg).toContain(">Still here<");
  });

  // Wrong behaviour: a gradient restarts in every piece, so bands do not run on from body to leaf.
  it("runs one gradient across all the pieces of the mark", () => {
    const { svg } = render(
      [circle("a", 0, 0, 10), circle("b", 50, 0, 10), circle("u", 100, 0, 2)],
      [fill("left", "#000000", [clause(["a"])]), fill("right", "#000000", [clause(["b"])])],
      [],
      {
        type: "linear",
        angle: 90,
        stops: [
          { offset: 0, color: "#ff0000" },
          { offset: 1, color: "#0000ff" },
        ],
      },
    );
    const gradients = [
      ...svg.matchAll(
        /<linearGradient id="([^"]+)" gradientUnits="userSpaceOnUse" x1="([^"]+)" y1="[^"]+" x2="([^"]+)"/g,
      ),
    ];
    expect(gradients.map(([, , x1, x2]) => [x1, x2])).toEqual([["-10", "60"]]);
    expect(svg.split(`fill="url(#${gradients[0]![1]})"`).length - 1).toBe(2);
  });

  // Wrong behaviour: an area ignores its clause, or cannot show the shape before a cut.
  it.each([
    { skip: [], area: 279.083 },
    { skip: ["k"], area: 314.159 },
  ])("draws a clause from the live fill, skipping $skip", ({ skip, area }) => {
    const { svg } = render(
      [circle("a", 0, 0, 10), circle("k", 10, 0, 5), circle("u", 100, 0, 2)],
      [fill("cut", "#000000", [clause(["a"], ["k"])])],
      [{ tool: "area", on: "m", region: "cut", clauses: [0], skip, paint: "#00ff00" }],
    );
    const d = /<path d="([^"]+)" fill-rule="[^"]+" fill="#00ff00"/.exec(svg)?.[1];
    expect(regionPathArea(d ?? "")).toBeCloseTo(area, 2);
  });

  // Wrong behaviour: every join is dotted alike, or an edge is credited to the wrong circle.
  it("tells smooth joins from corners and credits each edge to its circle", () => {
    const { svg } = render(
      [
        circle("c", 0, 0, 10),
        line("l0", 0, -10, 20, -10),
        line("l1", 20, -10, 20, 10),
        line("l2", 20, 10, 0, 10),
        line("l3", 0, 10, 0, -10),
        circle("u", 100, 0, 2),
      ],
      [fill("pill", "#000000", [clause(["c"]), clause(["l0"])])],
      [{ tool: "edges", on: "m", paints: { c: "#ff0000" }, joins: { size: 3, paint: "#000000" } }],
    );
    expect(svg.match(/r="3" fill="#000000"/g)).toHaveLength(2);
    expect(svg.match(/r="4.5" fill="none"/g)).toHaveLength(2);
    expect(svg.match(/stroke="#ff0000"/g)).toHaveLength(1);
  });

  // Wrong behaviour: decks are dropped when the document is saved and opened again.
  it("keeps its decks through save and load", () => {
    const { document, deck } = render(
      [circle("a", 0, 0, 10), circle("u", 100, 0, 2)],
      [fill("disc", "#000000", [clause(["a"])])],
      [{ tool: "grid", on: "m", step: { x: 2, y: 1 }, cell: { x: 1.5, y: 0 }, bands: "#ff0000" }],
    );
    const saved = serializeShapeDocument({ ...document, presentation: { decks: [deck] } });
    const opened = Effect.runSync(parseShapeDocumentEffect(saved));
    expect(opened.presentation?.decks).toEqual([deck]);
  });
});

describe("a slide and the SVG export show one mark", () => {
  const stage: Deck = {
    id: "deck",
    name: "Test",
    slides: [
      {
        id: "slide",
        elements: [
          { tool: "mark", id: "m", frame: { x: 0, y: 0, w: 1000, h: 1000 } },
          { tool: "text", x: 0, y: 0, text: "{width} · {count:circles}" },
        ],
      },
    ],
  };
  const slide = (sketch: Parameters<typeof createShapeDocument>[0]) =>
    renderDeck(createShapeDocument(sketch, {}, "Test"), stage).slides[0]!.svg;

  // Wrong behaviour: slides end strokes square and leave their width out of {width}.
  it("keeps line ends and counts the stroke width", () => {
    const sketch = {
      ...sketchFixture({
        constraints: [],
        dimensions: [],
        entities: [line("l", 0, 0, 80, 0)],
        regions: [],
      }),
      strokes: [
        {
          id: unsafeBrandStrokeId("s"),
          cap: "round",
          join: "bevel",
          paint: "#112233",
          seedEntityId: entityId("l"),
          width: 10,
        } as const,
      ],
    };
    const svg = slide(sketch);
    expect(svg).toContain('stroke-linecap="round" stroke-linejoin="bevel"');
    expect(svg).toContain(">90 · 0<");
  });

  // Wrong behaviour: a slanted gradient has other colours in the corners than the exported file.
  it("draws the mark's own gradient as the export does", () => {
    const gradient = {
      angle: 135,
      stops: [
        { color: "#ff0000", offset: 0 },
        { color: "#0000ff", offset: 1 },
      ],
      type: "linear",
    } as const;
    const wide = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        line("a", 0, 0, 400, 0),
        line("b", 400, 0, 400, 100),
        line("c", 400, 100, 0, 100),
        line("d", 0, 100, 0, 0),
      ],
      regions: [{ ...fill("r", "#000000", [clause(["a"])]), fill: gradient }],
      weldByCoordinate: true,
    });
    const vector = (svg: string) =>
      ["x1", "y1", "x2", "y2"].map((key) =>
        Number(new RegExp(`<linearGradient[^>]* ${key}="([^"]+)"`).exec(svg)?.[1]).toFixed(4),
      );
    expect(vector(slide(wide))).toEqual(vector(exportSketchSvg(wide).svg));
  });

  // Wrong behaviour: a shape the designer has hidden is still counted and drawn on.
  it("leaves hidden shapes out", () => {
    const svg = slide(
      sketchFixture({
        constraints: [],
        dimensions: [],
        entities: [circle("a", 0, 0, 10), { ...circle("b", 50, 0, 10), hidden: true }],
        regions: [fill("r", "#000000", [clause(["a"])])],
      }),
    );
    expect(svg).toContain(">20 · 1<");
  });
});

describe("module grid drawing", () => {
  function grid(element: Extract<DeckElement, { tool: "grid" }>) {
    const document = createShapeDocument(
      sketchFixture({
        entities: [
          {
            id: entityId("u"),
            kind: "circle",
            center: { x: 0, y: 0 },
            radius: 1,
            construction: false,
          },
        ],
        constraints: [],
        dimensions: [],
        regions: [],
      }),
    );
    const result = renderDeck(document, {
      id: "deck",
      name: "Test",
      unit: { of: "u", measure: "radius", symbol: "u" },
      slides: [
        {
          id: "slide",
          elements: [
            {
              tool: "mark",
              id: "m",
              frame: { x: 0, y: 0, w: 100, h: 100 },
              view: { x: -2, y: -2, w: 4, h: 4 },
            },
            element,
          ],
        },
      ],
    });
    expect(result.issues).toEqual([]);
    return result.slides[0]!.svg;
  }

  // Wrong behaviour: a scalar-only implementation loses the unequal axis pitches.
  it("draws x steps twice as far apart as y steps", () => {
    const svg = grid({ tool: "grid", on: "m", step: { x: 2, y: 1 } });
    expect(svg).toContain('d="M-2 -2V2M0 -2V2M2 -2V2M-2 -2H2M-2 -1H2M-2 0H2M-2 1H2M-2 2H2"');
  });

  // Wrong behaviour: only pitch edges render, or cell offsets use the wrong axis.
  it("adds an edge inside each pitch for columns and gutters", () => {
    const svg = grid({ tool: "grid", on: "m", step: { x: 2, y: 1 }, cell: { x: 1.5, y: 0.75 } });
    expect(svg).toContain("M-0.5 -2V2M1.5 -2V2M-2 -1.25H2M-2 -0.25H2M-2 0.75H2M-2 1.75H2");
  });

  // Wrong behaviour: bands fill the gutters, omit partial cells, or cover the lines.
  it.each([
    { cell: { x: 1.5, y: 0.75 }, width: "1.5", height: "0.75" },
    { cell: { x: 1.5, y: 0 }, width: "1.5", height: "1" },
    { cell: 0.5, width: "0.5", height: "0.5" },
  ])("fills one rectangle per visible cell: $cell", ({ cell, width, height }) => {
    const svg = grid({ tool: "grid", on: "m", step: { x: 2, y: 1 }, cell, bands: "#ff0000" });
    const rectangles = svg.match(/<rect [^>]*fill="#ff0000" \/>/g);
    expect(rectangles).toHaveLength(8);
    expect(rectangles![0]).toBe(
      `<rect x="-2" y="-2" width="${width}" height="${height}" fill="#ff0000" />`,
    );
    expect(rectangles![7]).toBe(
      `<rect x="0" y="1" width="${width}" height="${height}" fill="#ff0000" />`,
    );
    expect(svg.indexOf('fill="#ff0000"')).toBeLessThan(svg.indexOf('d="M-2 -2V2'));
  });

  // Wrong behaviour: a new field changes SVG ordering, formatting, or old major/minor lines.
  it("keeps the plain grid byte for byte", () => {
    const svg = grid({ tool: "grid", on: "m", step: 1, major: { every: 2 } });
    expect(createHash("sha256").update(svg).digest("hex")).toBe(
      "475adc604e581242eb4790785386e4d5d583327b5b6fbb4c93cd45dee5d052ce",
    );
  });
});
