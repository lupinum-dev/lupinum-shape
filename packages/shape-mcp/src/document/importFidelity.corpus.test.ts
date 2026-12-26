import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { exportSketchSvg, importSupportedSvg } from "@lupinum/shape/export";
import { compareSvg } from "../raster/compareSvg";

const marks = new URL("../../../../test/marks/", import.meta.url);
const files = readdirSync(marks)
  .filter((file) => file.endsWith(".svg"))
  .sort();

it.each(files)("imports %s with source colour fidelity", (file) => {
  const source = readFileSync(fileURLToPath(new URL(file, marks)), "utf8");
  const imported = importSupportedSvg(source);
  expect(imported.ok, JSON.stringify(imported)).toBe(true);
  if (!imported.ok) return;
  const svg = exportSketchSvg(imported.sketch, { precision: 8 }).svg;
  const score = compareSvg(source, svg);
  expect(score.colourIou).toBeGreaterThanOrEqual(0.995);
});

it.each([
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><ellipse cx="20" cy="10" rx="18" ry="8" fill="#123456"/></svg>',
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><ellipse cx="20" cy="10" rx="16" ry="6" fill="none" stroke="#14866d" stroke-width="2"/></svg>',
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 30"><ellipse cx="10" cy="5" rx="8" ry="4" transform="scale(2 3)" fill="#123456"/></svg>',
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 30"><circle cx="10" cy="5" r="4" transform="scale(2 3)" fill="#123456"/></svg>',
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><ellipse cx="20" cy="10" rx="8" ry="8" fill="#123456"/></svg>',
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><defs><linearGradient id="g" x1="25%" x2="75%"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs><rect width="40" height="20" fill="url(#g)"/></svg>',
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient><rect width="40" height="20" fill="url(#g)"/></svg>',
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><linearGradient id="base"><stop offset="0" stop-color="green"/><stop offset="1" stop-color="blue"/></linearGradient><linearGradient id="g" href="#base" gradientTransform="translate(1 0) rotate(90)"/><rect width="20" height="20" fill="url(#g)"/></svg>',
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 40"><linearGradient id="g" x1="0.25" y1="0.25" x2="0.75" y2="0.75"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient><rect x="5" y="5" width="20" height="20" transform="translate(20 0) rotate(15 15 15)" fill="url(#g)"/></svg>',
])("preserves SVG geometry and representable paint positions: %s", (source) => {
  const imported = importSupportedSvg(source);
  expect(imported.ok, JSON.stringify(imported)).toBe(true);
  if (!imported.ok) return;
  expect(
    compareSvg(source, exportSketchSvg(imported.sketch, { precision: 8 }).svg).colourIou,
  ).toBeGreaterThanOrEqual(0.995);
});

// These inputs catch lost lobes and incorrectly filled counters after point-contact splitting.
it.each([
  ["evenodd", "M0 0L-2 -2L-4 0L-2 2L0 0L2 -2L4 0L2 2Z", 2],
  ["nonzero", "M0 0L-2 -2L-4 0L-2 2L0 0L2 -2L4 0L2 2Z", 2],
  ["nonzero", "M0 0L-2 -2L-4 0L-2 2L0 0L2 2L4 0L2 -2Z", 2],
  ["evenodd", "M0 0H10V10H0Z M0 0L2 1L1 2Z", 1],
  ["evenodd", "M0 0H10V10H0L0 0L2 1L1 2Z", 1],
  ["nonzero", "M0 0H10V10H0L0 0L1 2L2 1Z", 1],
  ["nonzero", "M0 0C-2 -2 -4 -2 -4 0C-4 2 -2 2 0 0C2 -2 4 -2 4 0C4 2 2 2 0 0Z", 2],
  ["nonzero", "M0 0H10V10H0Z M0 0L1 2L2 1Z", 1],
])("preserves %s SVG fill at isolated contacts: %s", (fillRule, d, regions) => {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-5 -3 16 14"><path fill="#123456" fill-rule="${fillRule}" d="${d}"/></svg>`;
  const imported = importSupportedSvg(source);
  expect(imported.ok, JSON.stringify(imported)).toBe(true);
  if (!imported.ok) return;
  expect(imported.sketch.regions).toHaveLength(regions);
  const score = compareSvg(source, exportSketchSvg(imported.sketch).svg);
  expect(score.iou).toBeGreaterThanOrEqual(0.995);
  expect(score.colourIou).toBeGreaterThanOrEqual(0.995);
});
