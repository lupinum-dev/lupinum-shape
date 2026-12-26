import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { createShapeDocument } from "../model/shapeDocument";
import {
  unsafeBrandEntityId as eid,
  unsafeBrandPointId as pid,
  unsafeBrandStrokeId as sid,
  unsafeBrandDimensionId as did,
  unsafeBrandDimensionalConstraintId as cid,
} from "../model/ids";
import { PresentationSchema, type Presentation } from "../schema/shapeDocument";
import { exportPresentationSvg } from "./presentationExport";
import { resolvePresentationStyle } from "./presentationStyle";

function polyline() {
  return createShapeDocument({
    points: [
      { id: pid("a"), x: 0, y: 0 },
      { id: pid("b"), x: 30, y: 0 },
      { id: pid("c"), x: 30, y: 10 },
    ],
    entities: [
      {
        id: eid("ab"),
        kind: "line",
        construction: false,
        startPointId: pid("a"),
        endPointId: pid("b"),
      },
      {
        id: eid("bc"),
        kind: "line",
        construction: false,
        startPointId: pid("b"),
        endPointId: pid("c"),
      },
    ],
    constraints: [],
    dimensions: [],
    regions: [],
    strokes: [
      {
        id: sid("ink"),
        seedEntityId: eid("ab"),
        width: 2,
        expression: "10 / 5",
        cap: "round",
        join: "round",
        paint: "#123456",
      },
    ],
  });
}

const group = (svg: string, name: string) =>
  svg.match(new RegExp(`<g class="${name}"[^>]*>([\\s\\S]*?)</g>`))?.[1] ?? "";
const dimensionLine = (svg: string) => {
  const match = svg.match(
    /<line class="dimension-line" x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)"/,
  );
  expect(match).not.toBeNull();
  return {
    x1: Number(match?.[1]),
    y1: Number(match?.[2]),
    x2: Number(match?.[3]),
    y2: Number(match?.[4]),
  };
};

// Catches missing centerlines, ignoring false overrides, or drawing them below the mark.
it.each([true, false])("draws polyline centerlines only when enabled (%s)", (centerlines) => {
  const svg = exportPresentationSvg({
    ...polyline(),
    presentation: { preset: "construction", guides: { centerlines } },
  }).svg;
  const guides = group(svg, "guides");
  expect(guides.includes('class="stroke-centerline"')).toBe(centerlines);
  if (centerlines) {
    expect(guides).toContain('d="M 0 0 L 937.5 0 L 937.5 312.5"');
    expect(guides.match(/class="entity-outline"/g)).toHaveLength(2);
    expect(guides).toContain('data-entity-id="ab" d="M 0 0 L 937.5 0"');
    expect(guides).toContain('data-entity-id="bc" d="M 937.5 0 L 937.5 312.5"');
    expect(svg.indexOf('<g class="guides"')).toBeGreaterThan(svg.indexOf('<g class="mark"'));
  }
});

// Catches using an entity midpoint, a parallel line, unscaled width, extensions, or the wrong label source.
it.each([
  ["value", "2.0"],
  ["name", "stroke"],
  ["nameValue", "stroke = 2.0"],
  ["formula", "10 / 5"],
] as const)("measures across the path-length midpoint with %s labels", (label, expected) => {
  const svg = exportPresentationSvg({
    ...polyline(),
    presentation: { preset: "construction", dimensions: { label } },
  }).svg;
  const width = group(svg, "stroke-width");
  expect(dimensionLine(width)).toEqual({ x1: 625, y1: -31.25, x2: 625, y2: 31.25 });
  expect(width).not.toContain("extension-line");
  expect(width.match(/class="terminator"/g)).toHaveLength(2);
  expect(width).toContain(`>${expected}</text>`);
  const textY = Number(width.match(/<text x="[^"]+" y="([^"]+)"/)?.[1]);
  expect(textY).toBeGreaterThan(31.25 + expected.length * 16 * 0.3);
  expect(
    exportPresentationSvg({
      ...polyline(),
      presentation: { preset: "construction", dimensions: { strokeWidths: false } },
    }).svg,
  ).not.toContain('class="stroke-width"');
});

// Catches measuring construction guides, omitting stroke half-width, reusing an occupied lane or cropping labels.
it.each([false, true])("places overall size beyond all bottom lanes (explicit=%s)", (explicit) => {
  const document = polyline();
  const specs = [
    { id: "wide", a: 0, b: 30, vertical: false },
    { id: "medium", a: 5, b: 25, vertical: false },
    { id: "short", a: 8, b: 20, vertical: false },
    { id: "right-long", a: 0, b: 10, vertical: true },
    { id: "right-medium", a: 2, b: 8, vertical: true },
    { id: "right-short", a: 3, b: 5, vertical: true },
  ];
  const svg = exportPresentationSvg({
    ...document,
    presentation: { preset: "construction", sheet: { margin: 0 }, dimensions: { overall: true } },
    sketch: {
      ...document.sketch,
      points: [
        ...document.sketch.points,
        { id: pid("guide"), x: 15, y: 5 },
        ...specs.flatMap(({ id, a, b, vertical }) => [
          { id: pid(`${id}-a`), x: vertical ? 30 : a, y: vertical ? a : 8 },
          { id: pid(`${id}-b`), x: vertical ? 30 : b, y: vertical ? b : 8 },
        ]),
      ],
      entities: [
        ...document.sketch.entities,
        {
          id: eid("guide"),
          kind: "circle",
          construction: true,
          centerPointId: pid("guide"),
          radius: 40,
        },
      ],
      constraints: specs.map(({ id, vertical }) => ({
        id: cid(id),
        type: vertical ? "verticalDistance" : "horizontalDistance",
        mode: "reference",
        targets: [
          { kind: "point", pointId: pid(`${id}-a`) },
          { kind: "point", pointId: pid(`${id}-b`) },
        ],
      })),
      dimensions: specs.map(({ id }) => ({
        id: did(id),
        constraintId: cid(id),
        ...(explicit && id === "wide" ? { sheet: { offset: -1000 } } : {}),
      })),
    },
  }).svg;
  const overall = dimensionLine(group(svg, "overall-width"));
  // Normalization uses the 80-unit guide bounds, but overall size measures the 32-unit mark.
  expect(overall.x2 - overall.x1).toBe(400);
  expect(group(svg, "overall-width")).toContain(">32.0</text>");
  expect(group(svg, "overall-height")).toContain(">12.0</text>");
  const lanes = [...svg.matchAll(/<g class="dimension"[^>]*>([\s\S]*?)<\/g>/g)].map((m) =>
    dimensionLine(m[1]),
  );
  expect(overall.y1).toBeCloseTo(
    Math.max(...lanes.filter((line) => line.y1 === line.y2).map((line) => line.y1)) + 35.2,
    3,
  );
  const viewBox =
    svg
      .match(/viewBox="([^"]+)"/)?.[1]
      .split(" ")
      .map(Number) ?? [];
  expect(viewBox[1] + viewBox[3]).toBeGreaterThanOrEqual(overall.y1 + 13.6 + 12);
  const height = dimensionLine(group(svg, "overall-height"));
  expect(height.x1).toBeCloseTo(
    Math.max(...lanes.filter((line) => line.x1 === line.x2).map((line) => line.x1)) + 35.2,
    3,
  );
});

// Catches defaults drifting or schema serialization silently dropping overrides.
it.each([
  ["construction", true, true, false],
  ["technical", true, true, true],
  ["minimal", false, false, false],
  ["night", false, false, false],
] as const)(
  "resolves %s mark annotation defaults and overrides",
  (preset, centerlines, strokeWidths, overall) => {
    const style = resolvePresentationStyle({ preset });
    expect([
      style.guides.centerlines,
      style.guides.handles,
      style.guides.outlines,
      style.dimensions.strokeWidths,
      style.dimensions.overall,
      style.dimensions.arcAngles,
    ]).toEqual([
      centerlines,
      centerlines,
      centerlines,
      strokeWidths,
      overall,
      preset === "technical",
    ]);
    const override: Presentation = {
      preset,
      guides: { centerlines: !centerlines, handles: !centerlines, outlines: !centerlines },
      dimensions: {
        strokeWidths: !strokeWidths,
        overall: !overall,
        arcAngles: preset !== "technical",
      },
    };
    const decoded = Schema.decodeUnknownSync(PresentationSchema)(override);
    const resolved = resolvePresentationStyle(decoded);
    expect([
      resolved.guides.centerlines,
      resolved.guides.handles,
      resolved.guides.outlines,
      resolved.dimensions.strokeWidths,
      resolved.dimensions.overall,
      resolved.dimensions.arcAngles,
    ]).toEqual([
      !centerlines,
      !centerlines,
      !centerlines,
      !strokeWidths,
      !overall,
      preset !== "technical",
    ]);
  },
);

// Catches using chord directions or parameter midpoints instead of the curved path's length and tangent.
it.each(["arc", "bezier", "ellipse"] as const)("measures the middle of a %s stroke", (kind) => {
  const document = polyline();
  const center = pid("center");
  const svg = exportPresentationSvg({
    ...document,
    sketch: {
      ...document.sketch,
      points: [
        { id: pid("a"), x: 0, y: 0 },
        { id: pid("b"), x: 20, y: 0 },
        { id: center, x: 10, y: 0 },
        { id: pid("control1"), x: 0, y: 10 },
        { id: pid("control2"), x: 20, y: 10 },
      ],
      entities: [
        kind === "arc"
          ? {
              id: eid("ab"),
              kind,
              construction: false,
              startPointId: pid("a"),
              endPointId: pid("b"),
              centerPointId: center,
              sweepDirection: "positive",
            }
          : kind === "bezier"
            ? {
                id: eid("ab"),
                kind,
                construction: false,
                startPointId: pid("a"),
                endPointId: pid("b"),
                control1PointId: pid("control1"),
                control2PointId: pid("control2"),
              }
            : {
                id: eid("ab"),
                kind,
                construction: false,
                centerPointId: center,
                radiusX: 10,
                radiusY: 5,
              },
      ],
    },
  }).svg;
  const outlines = group(svg, "guides");
  expect(outlines.match(/class="entity-outline"/g)).toHaveLength(1);
  expect(outlines).toContain('data-entity-id="ab"');
  expect(outlines).toContain(kind === "bezier" ? " C " : " A ");
  const line = dimensionLine(group(svg, "stroke-width"));
  const mid = { x: (line.x1 + line.x2) / 2, y: (line.y1 + line.y2) / 2 };
  expect(Math.hypot(line.x2 - line.x1, line.y2 - line.y1)).toBeCloseTo(90.909, 2);
  if (kind === "ellipse") {
    expect(line.y1).toBeCloseTo(line.y2, 3);
    expect(mid.x).toBeCloseTo(0, 3);
    expect(mid.y).toBeCloseTo(0, 3);
  } else {
    expect(line.x1).toBeCloseTo(line.x2, 3);
    expect(mid.x).toBeCloseTo(454.545, 3);
    expect(mid.y).toBeCloseTo(kind === "arc" ? -454.545 : 340.909, 3);
  }
});

// Catches clipping a guide wider than its stroke at a zero-margin sheet edge.
it("includes centerline guide weight in sheet bounds", () => {
  const svg = exportPresentationSvg({
    ...polyline(),
    presentation: {
      preset: "minimal",
      sheet: { margin: 0 },
      guides: { centerlines: true, width: 1000 },
    },
  }).svg;
  expect(svg).toContain('viewBox="-500 -500 1937.5 1312.5"');
});
