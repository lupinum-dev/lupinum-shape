import { readFileSync } from "node:fs";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { createShapeDocument } from "../../model/shapeDocument";
import { parseShapeDocumentEffect } from "../../schema/parseShapeDocumentEffect";
import { importSupportedSvg } from "../svgImport";
import { entityId } from "../../test/idHelpers";
import { sketchFixture } from "../../test/sketchFixture";
import { detectModuleGrid } from "./moduleGrid";

const root = new URL("../../../../../", import.meta.url);

describe("module grid detection", () => {
  // Wrong behaviour: module edges become a smaller plain grid, or curved marks get a spurious grid.
  it.each([
    [
      "pixel-heart",
      { x: { origin: 0, pitch: 12, cell: 10 }, y: { origin: 0, pitch: 12, cell: 10 } },
    ],
    [
      "orthogonal-steps",
      { x: { origin: 0, pitch: 50, cell: 40 }, y: { origin: 40, pitch: 40, cell: 0 } },
    ],
    [
      "multicolour-grid",
      { x: { origin: 0, pitch: 35, cell: 10 }, y: { origin: 0, pitch: 35, cell: 10 } },
    ],
    ["organic-leaf", null],
    ["radial-petals", null],
    ["circle-crescent", null],
    ["emblem-ring", null],
    ["wide-dash-dot", null],
  ])("finds the literal grid for %s", (name, expected) => {
    const imported = importSupportedSvg(
      readFileSync(new URL(`test/marks/${name}.svg`, root), "utf8"),
    );
    if (!imported.ok) throw new Error(`Cannot import ${name}`);
    expect(detectModuleGrid(createShapeDocument(imported.sketch, {}, String(name)))).toEqual(
      expected,
    );
  });

  it("rejects the Studio mark's irregular coordinates", () => {
    const document = Effect.runSync(
      parseShapeDocumentEffect(
        readFileSync(new URL("examples/studio/lupinum-mark.lshape.json", root), "utf8"),
      ),
    );
    expect(detectModuleGrid(document)).toBeNull();
  });

  // Wrong behaviour: construction geometry invalidates a grid, noise splits a module edge,
  // a third residue is silently ignored, or a two-step pattern is called a grid.
  it.each([
    { values: [0, 10, 12, 22, 24, 34], expected: { origin: 0, pitch: 12, cell: 10 } },
    { values: [0, 0.000001, 10, 12, 22, 24, 34], expected: { origin: 0, pitch: 12, cell: 10 } },
    { values: [0, 10, 12, 22, 24, 34, 7.123456, 3.314159], expected: null },
    { values: [0, 10], expected: null },
    { values: [0, 10, 20], expected: null },
    { values: [0, 10, 20, 30], expected: { origin: 0, pitch: 10, cell: 0 } },
    { values: [0, 10, 20, 30, 7.123456], expected: null },
    { values: [0, 7, 17, 27], expected: null },
    { values: Array.from({ length: 401 }, (_, i) => i), expected: null },
  ])("checks every coordinate and the step/value limits: $values", ({ values, expected }) => {
    const entities = values.map((value, i) => ({
      id: entityId(`line-${i}`),
      kind: "line" as const,
      start: { x: value, y: value },
      end: { x: value === 0 ? values.at(-1)! : 0, y: value === 0 ? values.at(-1)! : 0 },
      construction: false,
    }));
    const sketch = sketchFixture({
      entities: [
        ...entities,
        {
          id: entityId("guide"),
          kind: "line",
          start: { x: -123.456, y: -123.456 },
          end: { x: 999, y: 999 },
          construction: true,
        },
      ],
      constraints: [],
      dimensions: [],
      regions: [],
    });
    expect(detectModuleGrid(createShapeDocument(sketch))).toEqual(
      expected ? { x: expected, y: expected } : null,
    );
  });

  // Wrong behaviour: large circles/arcs pass because their endpoints fit by coincidence,
  // or corner arcs at the inclusive radius limit are rejected.
  it.each([
    {
      kind: "circle" as const,
      radius: 20,
      yScale: 1,
      expected: { x: { origin: -5, pitch: 10, cell: 5 }, y: { origin: -5, pitch: 10, cell: 5 } },
    },
    { kind: "circle" as const, radius: 30, yScale: 1, expected: null },
    {
      kind: "arc" as const,
      radius: 20,
      yScale: 1,
      expected: { x: { origin: -5, pitch: 10, cell: 5 }, y: { origin: 0, pitch: 10, cell: 5 } },
    },
    { kind: "arc" as const, radius: 30, yScale: 1, expected: null },
    {
      kind: "circle" as const,
      radius: 30,
      yScale: 2,
      expected: { x: { origin: -15, pitch: 10, cell: 5 }, y: { origin: 0, pitch: 20, cell: 0 } },
    },
  ])("checks $kind radius $radius with y scale $yScale", ({ kind, radius, yScale, expected }) => {
    const curve =
      kind === "circle"
        ? {
            id: entityId("curve"),
            kind,
            center: { x: 15, y: 15 * yScale },
            radius,
            construction: false,
          }
        : {
            id: entityId("curve"),
            kind,
            center: { x: 15, y: 15 * yScale },
            start: { x: 15 - radius, y: 15 * yScale },
            end: { x: 15, y: 15 * yScale + radius },
            radius,
            startAngle: Math.PI,
            endAngle: Math.PI / 2,
            sweepDirection: "negative" as const,
            construction: false,
          };
    const sketch = sketchFixture({
      entities: [
        ...[0, 10, 20, 30].map((value, i) => ({
          id: entityId(`line-${i}`),
          kind: "line" as const,
          start: { x: value, y: value * yScale },
          end: { x: 30 - value, y: (30 - value) * yScale },
          construction: false,
        })),
        curve,
      ],
      constraints: [],
      dimensions: [],
      regions: [],
    });
    expect(detectModuleGrid(createShapeDocument(sketch))).toEqual(expected);
  });
});
