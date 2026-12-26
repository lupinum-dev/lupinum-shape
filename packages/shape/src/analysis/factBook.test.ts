import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { analyzeConstruction } from "./analyzeConstruction";
import { createShapeDocument } from "../model/shapeDocument";
import { importSupportedSvg } from "../export/svgImport";
import { documentFacts } from "./factBook";

function factsOf(svg: string) {
  const imported = importSupportedSvg(svg);
  if (!imported.ok) throw new Error(imported.losses[0]?.detail);
  const document = createShapeDocument(imported.sketch, {}, "mark");
  return documentFacts(document);
}

const bullseye = (radii: readonly number[]) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path fill-rule="evenodd" d="${radii
    .map((r) => `M ${50 + r} 50 A ${r} ${r} 0 1 0 ${50 - r} 50 A ${r} ${r} 0 1 0 ${50 + r} 50 Z`)
    .join(" ")}"/></svg>`;

it.each([
  { radii: [10, 20, 30], sentence: "The centre's radius and 2 rings are one width: 10" },
  // The outer ring is 0.8 wider: measured and said, never explained.
  { radii: [10, 20, 30.8], sentence: "Centre radius to ring widths: 1 : 1 : 1.08" },
])("says a bullseye's proportions as ratios of its centre: $sentence", ({ radii, sentence }) => {
  const proportion = factsOf(bullseye(radii)).find((fact) => fact.kind === "proportion");
  expect(proportion?.sentence).toBe(sentence);
});

it("names each fact by what it is about, not by where the analysis listed it", () => {
  const svg = readFileSync(
    new URL("../../../../test/marks/radial-petals.svg", import.meta.url),
    "utf8",
  );
  const imported = importSupportedSvg(svg);
  if (!imported.ok) throw new Error(imported.losses[0]?.detail);
  const document = createShapeDocument(imported.sketch, {}, "petals");
  const analysis = analyzeConstruction(document);
  const byId = (facts: ReturnType<typeof documentFacts>) =>
    Object.fromEntries(facts.map((fact) => [fact.id, fact.sentence]));
  const facts = byId(documentFacts(document, analysis));
  expect(Object.keys(facts).length).toBe(documentFacts(document, analysis).length);
  expect(Object.values(facts)).toContain("6-fold rotation: every 60°");
  // A script cites ids; the same mark analysed in another order must keep them.
  const reordered = { ...analysis, relations: [...analysis.relations].reverse() };
  expect(byId(documentFacts(document, reordered))).toEqual(facts);
});

const svgOf = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300">${body}</svg>`;
const kappa = 0.5522847498;
const ellipse = (rx: number, ry: number) => {
  const [cx, cy, kx, ky] = [150, 150, rx * kappa, ry * kappa];
  return `<path d="M ${cx + rx} ${cy} C ${cx + rx} ${cy + ky} ${cx + kx} ${cy + ry} ${cx} ${cy + ry} C ${cx - kx} ${cy + ry} ${cx - rx} ${cy + ky} ${cx - rx} ${cy} C ${cx - rx} ${cy - ky} ${cx - kx} ${cy - ry} ${cx} ${cy - ry} C ${cx + kx} ${cy - ry} ${cx + rx} ${cy - ky} ${cx + rx} ${cy} Z"/>`;
};

it.each([
  {
    mark: "a thorn, thick in the middle and sharp at both ends",
    body: `<path d="M 0 150 Q 150 30 300 150 Q 150 110 0 150 Z"/>`,
    sentences: ["Tapers from 39.5 to 2 sharp points"],
  },
  {
    // Handles 0.03 long at the right tip: rounding in the source file, not a direction.
    mark: "a thorn whose tip keeps two tiny handles",
    body: `<path d="M 0 150 C 100 100 299.98 149.97 300 150 C 300.03 150.01 100 120 0 150 Z"/>`,
    sentences: ["Tapers from 9 to 2 sharp points"],
  },
  {
    mark: "a thin bar beside a bar twice as wide",
    body: `<path d="M 40 20 h 10 v 260 h -10 Z M 200 20 h 20 v 260 h -20 Z"/>`,
    sentences: ["Strokes run from 10 to 20 wide"],
  },
  {
    // A filled disc is as wide as it is: no strokes, no contrast.
    mark: "an ellipse drawn as four curves",
    body: ellipse(120, 80),
    sentences: ["4 joins without a corner, each keeping its curvature"],
  },
])("measures how $mark is drawn", ({ body, sentences }) => {
  const craft = factsOf(svgOf(body)).filter((fact) =>
    ["taper", "contrast", "joins"].includes(fact.kind),
  );
  expect(craft.map((fact) => fact.sentence)).toEqual(sentences);
});

it.each([
  {
    mark: "a bracket and a triangle that touch at two points",
    gap: 0,
    spaces: ["A closed shape in the white space between 2 pieces"],
  },
  // Apart, the space between them runs out to the page: no shape of its own.
  { mark: "a bracket and a triangle 2 apart", gap: 2, spaces: [] },
])("finds the shape $mark draw in their white space", ({ gap, spaces }) => {
  const x = 60 + gap;
  const svg = svgOf(
    `<path d="M 0 0 H 60 L 55 10 H 10 V 90 H 55 L 60 100 H 0 Z"/><path d="M ${x} 0 L ${x + 60} 50 L ${x} 100 Z"/>`,
  );
  const found = factsOf(svg).filter((fact) => fact.kind === "space");
  expect(found.map((fact) => fact.sentence)).toEqual(spaces);
});

it("does not take a letter's own counter for a shape between pieces", () => {
  const ring = svgOf(
    `<path fill-rule="evenodd" d="M 50 150 A 100 100 0 1 0 250 150 A 100 100 0 1 0 50 150 Z M 100 150 A 50 50 0 1 0 200 150 A 50 50 0 1 0 100 150 Z"/>`,
  );
  expect(factsOf(ring).filter((fact) => fact.kind === "space")).toEqual([]);
});
