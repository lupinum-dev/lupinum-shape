import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { importSupportedSvg } from "../export/svgImport";
import { createShapeDocument } from "../model/shapeDocument";
import { dimensionValue } from "../model/sketch";
import { applyProposals, proposeExact } from "./proposeExact";

it("binds all 40 gaps of the pixel heart to one parameter, gap = 2", () => {
  const svg = readFileSync(
    new URL("../../../../test/marks/pixel-heart.svg", import.meta.url),
    "utf8",
  );
  const imported = importSupportedSvg(svg);
  if (!imported.ok) throw new Error(imported.losses[0]?.detail);
  const document = createShapeDocument(imported.sketch, {}, "pixel-heart");
  const proposals = proposeExact(document);
  const gap = proposals
    .filter((proposal) => proposal.kind === "gap")
    .map((proposal) => proposal.id);
  const result = applyProposals(document, proposals, gap);
  if (result.status !== "committed") throw new Error("Expected confident proposals to commit");
  expect(result.skipped).toEqual([]);
  expect(result.after.sketch.parameters).toContainEqual({ name: "gap", expression: "2" });
  const gaps = result.after.sketch.dimensions.filter((dimension) =>
    dimension.id.startsWith("gap-"),
  );
  expect(gaps).toHaveLength(40);
  for (const gap of gaps) {
    expect(gap.expression).toBe("gap");
    expect(dimensionValue(result.after.sketch, gap)).toBeCloseTo(2, 9);
  }
});
