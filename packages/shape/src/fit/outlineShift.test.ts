import { expect, it } from "vitest";
import { importSupportedSvg } from "../export/svgImport";
import { createShapeDocument } from "../model/shapeDocument";
import { outlineOf, outlineShift } from "./outlineShift";

function ring(inner: number) {
  const imported = importSupportedSvg(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><path fill-rule="evenodd" d="M10 60a50 50 0 1 0 100 0a50 50 0 1 0-100 0z M${60 - inner} 60a${inner} ${inner} 0 1 0 ${2 * inner} 0a${inner} ${inner} 0 1 0-${2 * inner} 0z"/></svg>`,
  );
  if (!imported.ok) throw new Error(imported.losses[0]?.detail);
  return outlineOf(createShapeDocument(imported.sketch, {}, "ring"));
}

it("measures how far the edge moved, not how much area a thin ring lost", () => {
  // The inner edge moves 0.05: 2.5 % of a 2-unit ring's area, and invisible.
  const shift = outlineShift(ring(48), ring(48.05), 1);
  expect(shift).toBeCloseTo(0.05, 3);
});

it("reports at least the limit when the edge moved beyond it", () => {
  expect(outlineShift(ring(48), ring(46), 0.5)).toBeGreaterThanOrEqual(2 - 1e-3);
});
