import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { analyzeConstruction } from "../analysis/analyzeConstruction";
import { documentFacts } from "../analysis/factBook";
import { emptyHistory, recordStep, undoStep } from "../commands/history";
import { importSupportedSvg } from "../export/svgImport";
import { createShapeDocument } from "../model/shapeDocument";
import { applyProposals, confidentProposals, makeExact, proposeExact } from "./proposeExact";
import { outlineOf, outlineShift } from "./outlineShift";

const kappa = 0.5522847498;
const r2 = (value: number) => Math.round(value * 100) / 100;

/** A circle the way Figma writes it: four cubic quarters, coordinates rounded to 2 decimals. */
function cubicCircle(cx: number, cy: number, r: number) {
  const k = r * kappa;
  const p = (x: number, y: number) => `${r2(cx + x)} ${r2(cy + y)}`;
  return [
    `M ${p(r, 0)}`,
    `C ${p(r, k)} ${p(k, r)} ${p(0, r)}`,
    `C ${p(-k, r)} ${p(-r, k)} ${p(-r, 0)}`,
    `C ${p(-r, -k)} ${p(-k, -r)} ${p(0, -r)}`,
    `C ${p(k, -r)} ${p(r, -k)} ${p(r, 0)} Z`,
  ].join(" ");
}

function importExport(svg: string) {
  const imported = importSupportedSvg(svg);
  if (!imported.ok) throw new Error(imported.losses[0]?.detail);
  return createShapeDocument(imported.sketch, {}, "export");
}

// Two dots of r 30.004 and r 29.997: one radius to the eye, drawn as cubics.
const dots = importExport(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><path d="${cubicCircle(50, 50, 30.004)}" fill="#111111"/><path d="${cubicCircle(150, 50, 29.997)}" fill="#111111"/></svg>`,
);

describe("Make exact", () => {
  it("finds the arcs in an exported circle and the one radius they share", () => {
    const proposals = proposeExact(dots);
    expect(proposals.filter((proposal) => proposal.kind === "arc")).toHaveLength(8);
    expect(proposals.filter((proposal) => proposal.kind === "circle")).toHaveLength(2);
    expect(proposals.some((proposal) => proposal.kind === "radius")).toBe(true);
  });

  it("makes everything exact in one step that one undo reverts", () => {
    const proposals = proposeExact(dots);
    const result = applyProposals(dots, proposals, confidentProposals(proposals));
    expect(result.status).toBe("committed");
    if (result.status !== "committed") return;
    expect(result.skipped.map((entry) => `${entry.id}: ${entry.message}`)).toEqual([]);
    const kinds = result.after.sketch.entities.map((entity) => entity.kind);
    expect(kinds.filter((kind) => kind === "bezier")).toHaveLength(0);
    expect(kinds.filter((kind) => kind === "arc")).toHaveLength(8);
    expect(result.after.sketch.regions).toHaveLength(2);
    const undone = undoStep(result.after, recordStep(emptyHistory, result.step));
    expect(undone?.document).toEqual(dots);
  });

  it("does not offer again the rules it has just made exact", () => {
    const proposals = proposeExact(dots);
    const result = applyProposals(dots, proposals, confidentProposals(proposals));
    if (result.status !== "committed") throw new Error("Make exact did not apply");
    const again = proposeExact(result.after).map((proposal) => proposal.kind);
    expect(again).not.toContain("circle");
    expect(again).not.toContain("radius");
    expect(again).not.toContain("arc");
  });

  it("turns a close rule into an exact fact", () => {
    const radius = (document: typeof dots) =>
      documentFacts(document).find((fact) => fact.kind === "radius");
    expect(radius(dots)?.tier).not.toBe("exact");
    const proposals = proposeExact(dots);
    const result = applyProposals(dots, proposals, confidentProposals(proposals));
    if (result.status !== "committed") throw new Error("Make exact did not apply");
    expect(radius(result.after)).toMatchObject({ tier: "exact" });
    expect(radius(result.after)?.sentence).toMatch(/^2 arcs share one radius: r 30/);
  });

  it("looks again after the first rules, so one click makes every safe rule exact", () => {
    // The split disc turns about a centre the first round creates; only then can the second
    // round see that the disc shares that centre.
    const disc = importExport(
      readFileSync(new URL("../../../../test/marks/split-disc.svg", import.meta.url), "utf8"),
    );
    const proposals = proposeExact(disc);
    const once = applyProposals(disc, proposals, confidentProposals(proposals));
    const result = makeExact(disc);
    if (once.status !== "committed" || result.status !== "committed")
      throw new Error("Make exact did not apply");
    expect(result.applied.filter((id) => !once.applied.includes(id))).toEqual([
      expect.stringMatching(/^center:/),
    ]);
  });

  it("makes an exported bullseye concentric without moving its outline visibly", () => {
    // Three cubic circles as Illustrator writes a target, centres 0.03 apart. Fitting the arcs
    // already changes 0.5 % of the area, which an area budget took as a reason to refuse the
    // one rule that matters: one centre.
    const target = importExport(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 260 260"><path fill-rule="evenodd" d="${cubicCircle(130, 130, 127)} ${cubicCircle(130.03, 130, 82.6)} ${cubicCircle(130, 130.03, 41.3)}"/></svg>`,
    );
    const result = makeExact(target);
    if (result.status !== "committed") throw new Error("Make exact did not apply");
    expect(result.applied).toContainEqual(expect.stringMatching(/^center:/));
    const tight = 2e-3 * Math.hypot(254, 254);
    expect(outlineShift(outlineOf(target), outlineOf(result.after), tight)).toBeLessThanOrEqual(
      tight,
    );
  });

  it("turns an almost 3-fold mark into an exact rotation", () => {
    const blades = importExport(
      readFileSync(new URL("../../../../test/marks/radial-blades.svg", import.meta.url), "utf8"),
    );
    const result = makeExact(blades);
    if (result.status !== "committed") throw new Error("Make exact did not apply");
    expect(result.applied).toContain("rotation:3");
    expect(documentFacts(result.after).find((fact) => fact.kind === "rotation")).toMatchObject({
      tier: "exact",
      sentence: "3-fold rotation: every 120°",
    });
  });

  it("declares a mirror whose halves are drawn with different points once it is tied", () => {
    // The left wall has an extra corner point the right wall lacks, and the right roof sits
    // 0.1 off: the ties can only hold the paired points, so a tiny rest remains.
    const house = importExport(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M0 100V70V40L50 0L100.1 40V100Z"/></svg>`,
    );
    const result = makeExact(house);
    if (result.status !== "committed") throw new Error("Make exact did not apply");
    expect(result.applied).toContain("mirror:90");
    const mirror = analyzeConstruction(result.after).relations.find(
      (relation) => relation.kind === "mirror",
    );
    expect(mirror).toMatchObject({ provenance: "declared" });
  });

  it("measures the gaps between slanted bars across the bars, not along an axis", () => {
    // Three 45° bars 10 wide, gaps 5.004 and 4.997 measured at right angles to the bars.
    const bar = (offset: number) => {
      const x = offset * Math.SQRT2;
      const w = 10 * Math.SQRT2;
      return `M${x} 0 L${x + w} 0 L${x + w + 60} 60 L${x + 60} 60 Z`;
    };
    const bars = importExport(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 60"><path d="${[0, 15.004, 29.997].map(bar).join(" ")}"/></svg>`,
    );
    const result = makeExact(bars);
    if (result.status !== "committed") throw new Error("Make exact did not apply");
    expect(result.applied).toContainEqual(expect.stringMatching(/^gap:/));
    expect(result.after.sketch.parameters).toEqual([
      { name: "gap", expression: "5" },
      { name: "stem", expression: "10" },
    ]);
  });

  it("leaves a curve as drawn when its arc would meet the next curve at a corner", () => {
    // Two curves flowing into each other at the top: the right one is close to an arc, but that
    // arc would leave the join at an angle the drawing never had.
    const flowing = importExport(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><path d="M20 100 C20 40 60 20 100 20 C150 20 180 60 178 100 L150 180 Z"/></svg>`,
    );
    const result = makeExact(flowing);
    expect(result.status).toBe("no-op");
    expect(result.skipped).toEqual([
      {
        id: "arc:svg-e2",
        message: "It would put a corner in a smooth curve, so the curve stays as drawn",
      },
    ]);
  });
});
