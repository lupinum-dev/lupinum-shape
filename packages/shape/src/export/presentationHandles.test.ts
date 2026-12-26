import { expect, it } from "@effect/vitest";
import { createShapeDocument } from "../model/shapeDocument";
import { unsafeBrandEntityId as eid, unsafeBrandPointId as pid } from "../model/ids";
import { exportPresentationSvg } from "./presentationExport";

function curve() {
  return createShapeDocument({
    points: [
      { id: pid("a"), x: 0, y: 0 },
      { id: pid("b"), x: 20, y: 0 },
      { id: pid("c1"), x: 0, y: 10 },
      { id: pid("c2"), x: 20, y: 10 },
    ],
    entities: [
      {
        id: eid("curve"),
        kind: "bezier",
        construction: false,
        startPointId: pid("a"),
        endPointId: pid("b"),
        control1PointId: pid("c1"),
        control2PointId: pid("c2"),
      },
      {
        id: eid("guide"),
        kind: "line",
        construction: true,
        startPointId: pid("a"),
        endPointId: pid("b"),
      },
    ],
    constraints: [],
    dimensions: [],
    regions: [],
    strokes: [],
  });
}

// Catches missing markers, dashed handles, wrong marker sizes/fills, or clipping controls outside the curve.
it("draws two solid handles, hollow controls and filled anchors above the mark within sheet bounds", () => {
  const svg = exportPresentationSvg({
    ...curve(),
    presentation: {
      preset: "minimal",
      sheet: { margin: 0, background: "#abcdef" },
      guides: { handles: true, color: "#123456", width: 2, dash: "dashed" },
      dimensions: { terminatorSize: 10 },
    },
  }).svg;
  const guides = svg.match(/<g class="guides"[^>]*>([\s\S]*?)<\/g>/)?.[1] ?? "";
  expect(guides.match(/<line class="bezier-handle"/g)).toHaveLength(2);
  expect(guides).toContain('x1="0" y1="0" x2="0" y2="500" stroke-dasharray="none"');
  expect(guides).toContain('x1="1000" y1="0" x2="1000" y2="500" stroke-dasharray="none"');
  expect(guides.match(/<circle class="bezier-control"/g)).toHaveLength(2);
  expect(guides).toContain('r="4.5" fill="#abcdef" stroke-dasharray="none"');
  expect(guides.match(/<rect class="entity-anchor"/g)).toHaveLength(2);
  expect(guides).toContain('width="8" height="8" fill="#123456" stroke="none"');
  expect(svg).toContain('stroke="#123456" stroke-width="2"');
  expect(svg).toContain('viewBox="-5.5 -4 1011 509.5"');
  expect(svg.indexOf('<g class="guides"')).toBeGreaterThan(svg.indexOf('<g class="mark"'));
});

// Catches duplicate junction markers and omitting line or arc anchors.
it("draws a shared anchor once across drawn lines, arcs and beziers", () => {
  const document = curve();
  const svg = exportPresentationSvg({
    ...document,
    sketch: {
      ...document.sketch,
      points: [...document.sketch.points, { id: pid("center"), x: 20, y: 5 }],
      entities: [
        ...document.sketch.entities,
        {
          id: eid("line"),
          kind: "line",
          construction: false,
          startPointId: pid("b"),
          endPointId: pid("c2"),
        },
        {
          id: eid("arc"),
          kind: "arc",
          construction: false,
          startPointId: pid("c2"),
          endPointId: pid("b"),
          centerPointId: pid("center"),
          sweepDirection: "positive",
        },
      ],
    },
  }).svg;
  expect(svg.match(/class="entity-anchor"/g)).toHaveLength(3);
});

// Catches degenerate handle lines while preserving markers at control points coincident with anchors.
it("skips zero-length handle lines", () => {
  const document = curve();
  const svg = exportPresentationSvg({
    ...document,
    sketch: {
      ...document.sketch,
      points: document.sketch.points.map((point) => ({ ...point, y: 0 })),
    },
  }).svg;
  expect(svg).not.toContain('class="bezier-handle"');
  expect(svg.match(/class="bezier-control"/g)).toHaveLength(2);
  expect(svg.match(/class="entity-anchor"/g)).toHaveLength(2);
});

// Catches false overrides being ignored and hidden/construction entities contributing markers.
it.each(["disabled", "hidden", "construction"] as const)(
  "omits handles and anchors when %s",
  (mode) => {
    const document = curve();
    const svg = exportPresentationSvg({
      ...document,
      presentation: { preset: "technical", guides: { handles: mode !== "disabled" } },
      sketch: {
        ...document.sketch,
        entities: document.sketch.entities.map((entity) =>
          entity.id === eid("curve")
            ? { ...entity, hidden: mode === "hidden", construction: mode === "construction" }
            : entity,
        ),
      },
    }).svg;
    expect(svg).not.toMatch(/class="(?:bezier-handle|bezier-control|entity-anchor)"/);
  },
);
