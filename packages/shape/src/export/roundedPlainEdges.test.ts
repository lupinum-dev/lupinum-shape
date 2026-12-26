import { describe, expect, it } from "vitest";
import { createShapeDocument } from "../model/shapeDocument";
import { unsafeBrandRegionId, unsafeBrandStrokeId } from "../model/ids";
import type { SketchState } from "../model/sketch";
import { sketchFixture } from "../test/sketchFixture";
import { entityId, pointId } from "../test/idHelpers";
import { exportSketchPathData, exportSketchSvg } from "./svgExport";
import { exportPresentationSvg } from "./presentationExport";

function roundedRectangle() {
  const state = sketchFixture({
    constraints: [],
    dimensions: [],
    weldByCoordinate: true,
    entities: [
      {
        id: entityId("a"),
        kind: "line",
        construction: false,
        start: { x: 0, y: 0 },
        end: { x: 100, y: 0 },
      },
      {
        id: entityId("b"),
        kind: "line",
        construction: false,
        start: { x: 100, y: 0 },
        end: { x: 100, y: 60 },
      },
      {
        id: entityId("c"),
        kind: "line",
        construction: false,
        start: { x: 100, y: 60 },
        end: { x: 0, y: 60 },
      },
      {
        id: entityId("d"),
        kind: "line",
        construction: false,
        start: { x: 0, y: 60 },
        end: { x: 0, y: 0 },
      },
    ],
  });
  state.points = state.points.map((point) => ({ ...point, corner: { radius: 12 } }));
  return state;
}

describe("rounded plain edge exports", () => {
  it("trims every rectangle edge and draws each radius-12 corner once without square vertices", () => {
    const state = roundedRectangle();
    const { svg } = exportSketchSvg(state, { clean: false });
    expect(svg.match(/A 12 12 /g)).toHaveLength(4);
    expect(svg).not.toContain("<line");
    expect(exportSketchPathData(state)).toBe(
      [
        "M 12 0 L 88 0 M 12 0 A 12 12 0 0 0 0 12 M 88 0 A 12 12 0 0 1 100 12",
        "M 100 12 L 100 48 M 100 48 A 12 12 0 0 1 88 60",
        "M 88 60 L 12 60 M 12 60 A 12 12 0 0 1 0 48",
        "M 0 48 L 0 12",
      ].join("\n"),
    );
  });

  it("keeps scaled corners in the presentation mark and its optional outlines", () => {
    const state = roundedRectangle();
    const document = createShapeDocument(state);
    const { svg, scale } = exportPresentationSvg({
      ...document,
      presentation: { preset: "construction", guides: { outlines: true, handles: false } },
    });
    const radius = 12 * scale;
    const mark = svg.match(/<g class="mark">([\s\S]*?)<\/g>/)?.[1];
    const guides = svg.match(/<g class="guides"[^>]*>([\s\S]*?)<\/g>/)?.[1];
    expect(mark?.match(new RegExp(`A ${radius} ${radius} `, "g"))).toHaveLength(4);
    expect(guides?.match(new RegExp(`A ${radius} ${radius} `, "g"))).toHaveLength(4);
    expect(mark).toContain(`M ${12 * scale} 0 L ${88 * scale} 0`);
    expect(mark).toContain(`M 0 ${48 * scale} L 0 ${12 * scale}`);
    for (const group of [mark, guides]) {
      for (const [x, y] of [
        [0, 0],
        [100, 0],
        [100, 60],
        [0, 60],
      ]) {
        expect(group).not.toMatch(new RegExp(`[ML] ${x * scale} ${y * scale}(?: |")`));
      }
    }
  });

  it("rounds only the requested middle corner of an open three-line polyline", () => {
    const state = sketchFixture({
      constraints: [],
      dimensions: [],
      weldByCoordinate: true,
      entities: [
        {
          id: entityId("a"),
          kind: "line",
          construction: false,
          start: { x: 0, y: 0 },
          end: { x: 40, y: 0 },
        },
        {
          id: entityId("b"),
          kind: "line",
          construction: false,
          start: { x: 40, y: 0 },
          end: { x: 40, y: 40 },
        },
        {
          id: entityId("c"),
          kind: "line",
          construction: false,
          start: { x: 40, y: 40 },
          end: { x: 80, y: 40 },
        },
      ],
    });
    state.points = state.points.map((point) =>
      point.x === 40 && point.y === 0 ? { ...point, corner: { radius: 8 } } : point,
    );
    const { svg } = exportSketchSvg(state, { clean: false });
    expect(svg.match(/A 8 8 /g)).toHaveLength(1);
    expect(exportSketchPathData(state)).toBe(
      "M 0 0 L 32 0 M 32 0 A 8 8 0 0 1 40 8\nM 40 8 L 40 40\nM 40 40 L 80 40",
    );
    expect(svg).toContain('<line x1="40" y1="40" x2="80" y2="40"');
  });

  it("trims a plain arc and rounds its line joins with the same tangencies as a region", () => {
    const state: SketchState = {
      constraints: [],
      dimensions: [],
      regions: [],
      points: [
        { id: pointId("origin"), x: 0, y: 0 },
        { id: pointId("right"), x: 20, y: 0, corner: { radius: 5 } },
        { id: pointId("bottom"), x: 0, y: 20, corner: { radius: 5 } },
      ],
      entities: [
        {
          id: entityId("a"),
          kind: "line",
          construction: false,
          startPointId: pointId("origin"),
          endPointId: pointId("right"),
        },
        {
          id: entityId("b"),
          kind: "arc",
          construction: false,
          startPointId: pointId("right"),
          endPointId: pointId("bottom"),
          centerPointId: pointId("origin"),
          sweepDirection: "positive",
        },
        {
          id: entityId("c"),
          kind: "line",
          construction: false,
          startPointId: pointId("bottom"),
          endPointId: pointId("origin"),
        },
      ],
    };
    expect(exportSketchPathData(state, { precision: 6 })).toBe(
      [
        "M 0 0 L 14.142136 0 M 14.142136 0 A 5 5 0 0 1 18.856181 6.666667",
        "M 18.856181 6.666667 A 20 20 0 0 1 6.666667 18.856181 M 6.666667 18.856181 A 5 5 0 0 1 0 14.142136",
        "M 0 14.142136 L 0 0",
      ].join("\n"),
    );
  });

  it.each(["region", "stroke"] as const)("does not duplicate corners owned by a %s", (owner) => {
    const state = roundedRectangle();
    const owned: SketchState =
      owner === "region"
        ? {
            ...state,
            regions: [
              {
                id: unsafeBrandRegionId("fill"),
                outerSeedEntityId: entityId("a"),
                holeSeedEntityIds: [],
                fill: "currentColor",
                fillRule: "nonzero",
              },
            ],
          }
        : {
            ...state,
            strokes: [
              {
                id: unsafeBrandStrokeId("stroke"),
                seedEntityId: entityId("a"),
                paint: "currentColor",
                width: 2,
                cap: "round",
                join: "round",
              },
            ],
          };
    const { svg, svgObjectCount } = exportSketchSvg(owned, { clean: false });
    expect(svg.match(/A 12 12 /g)).toHaveLength(4);
    expect(svgObjectCount).toBe(1);
  });
});
