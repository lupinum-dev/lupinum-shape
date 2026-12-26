/// <reference types="node" />
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { createShapeDocument, type ShapeDocument } from "../model/shapeDocument";
import { parseShapeDocumentEffect } from "../schema/parseShapeDocumentEffect";
import { importSupportedSvg } from "../export/svgImport";
import { analyzeConstruction, type Relation } from "./analyzeConstruction";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

function load(path: string): ShapeDocument {
  const source = readFileSync(`${root}${path}`, "utf8");
  if (path.endsWith(".json")) return Effect.runSync(parseShapeDocumentEffect(source));
  const imported = importSupportedSvg(source);
  if (!imported.ok) throw new Error(`${path}: ${imported.losses[0]?.detail}`);
  return createShapeDocument(imported.sketch, {}, path);
}

const degrees = (radians: number) => Math.round((radians * 180) / Math.PI);
const round = (value: number) => Math.round(value * 100) / 100;

/** A short, stable word for each relation, for literal expectations. */
function word(relation: Relation): string {
  const mark = relation.provenance === "declared" ? "=" : "≈";
  switch (relation.kind) {
    case "mirror":
      return `mirror ${degrees(relation.axis.angle)}°`;
    case "rotation":
      return `rotation ${relation.order}`;
    case "angles":
      return `angles ${degrees(relation.step)}°`;
    case "centre":
      return "centre";
    case "radius":
      return `radius ${mark}${round(relation.radius)}`;
    case "series":
      return `series ${relation.ratioName}`;
    case "gap":
    case "weight":
      return `${relation.kind} ${mark}${round(relation.width)}`;
    case "tangent":
      return relation.join ? "join" : "tangent";
    case "align":
      return `align ${relation.axis}`;
  }
}

/**
 * What each kind of mark must show, and what it must not claim. The "never" column guards
 * against chance relations: a pen-drawn leaf has no symmetry, a shield's slanted sides are no
 * angle system, three blades have no mirror.
 */
const cases: { mark: string; shows: string[]; never: string[] }[] = [
  {
    mark: "test/marks/orthogonal-steps.svg",
    shows: ["angles 90°", "gap ≈10", "weight ≈40"],
    never: ["mirror 90°"],
  },
  {
    mark: "test/marks/diagonal-chevrons.svg",
    shows: ["angles 45°", "gap ≈12", "weight ≈24.04", "mirror 0°"],
    never: ["mirror 90°"],
  },
  { mark: "test/marks/circle-crescent.svg", shows: ["mirror 0°"], never: ["rotation 2", "centre"] },
  {
    mark: "test/marks/organic-leaf.svg",
    shows: [],
    never: ["mirror 0°", "mirror 90°", "rotation 2", "angles 90°"],
  },
  {
    mark: "test/marks/mirror-house.svg",
    shows: ["mirror 90°", "angles 30°"],
    never: ["mirror 0°"],
  },
  {
    mark: "test/marks/radial-blades.svg",
    shows: ["rotation 3"],
    never: ["mirror 0°", "mirror 90°", "angles 30°"],
  },
  {
    mark: "test/marks/radial-petals.svg",
    shows: ["rotation 6", "radius ≈48", "mirror 0°", "mirror 90°"],
    never: [],
  },
  {
    mark: "test/marks/wordmark-lumo.svg",
    shows: ["weight ≈14", "gap ≈14", "align y", "angles 90°"],
    never: ["mirror 90°"],
  },
  {
    mark: "test/marks/negative-arrow.svg",
    shows: ["mirror 0°"],
    never: ["mirror 90°", "rotation 2"],
  },
  {
    mark: "test/marks/multicolour-grid.svg",
    shows: ["mirror 45°", "radius ≈70", "gap ≈10"],
    never: ["mirror 0°"],
  },
  { mark: "test/marks/emblem-ring.svg", shows: ["centre", "weight ≈10"], never: ["mirror 90°"] },
  {
    mark: "test/marks/pixel-heart.svg",
    shows: ["mirror 90°", "gap ≈2", "weight ≈10"],
    never: ["rotation 2"],
  },
  {
    mark: "test/marks/wide-dash-dot.svg",
    shows: ["mirror 0°", "radius ≈20"],
    never: ["mirror 90°"],
  },
  { mark: "test/marks/tall-arrow.svg", shows: ["mirror 90°"], never: ["mirror 0°"] },
  { mark: "test/marks/shield.svg", shows: ["mirror 90°"], never: ["angles 15°", "mirror 0°"] },
  {
    mark: "examples/studio/lupinum-mark.lshape.json",
    shows: ["gap =10", "weight =36", "radius =5", "radius =15", "angles 90°", "centre"],
    never: ["gap ≈10", "mirror 90°"],
  },
];

describe("analyzeConstruction on the corpus", () => {
  it.each(cases)("$mark", ({ mark, shows, never }) => {
    const words = new Set(analyzeConstruction(load(mark)).relations.map(word));
    for (const expected of shows) expect(words, `${mark} shows ${expected}`).toContain(expected);
    for (const unexpected of never)
      expect(words, `${mark} never shows ${unexpected}`).not.toContain(unexpected);
  });

  it("keeps a declared gap declared and names it after its dimension", () => {
    const gap = analyzeConstruction(
      load("examples/studio/lupinum-mark.lshape.json"),
    ).relations.find((relation) => relation.kind === "gap");
    expect(gap).toMatchObject({ provenance: "declared", name: "gap", width: 10, tier: "exact" });
  });
});
