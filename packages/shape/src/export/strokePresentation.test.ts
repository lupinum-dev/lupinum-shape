import { expect, it } from "@effect/vitest";
import { exportPresentationSvg } from "./presentationExport";
import { createShapeDocument } from "../model/shapeDocument";
import {
  unsafeBrandEntityId as eid,
  unsafeBrandPointId as pid,
  unsafeBrandStrokeId as sid,
  unsafeBrandRegionId as rid,
} from "../model/ids";

it.each([
  {
    mode: "solid" as const,
    preset: "technical" as const,
    color: "#ff0000",
    width: "166.667",
    opacity: false,
  },
  {
    mode: "ghost" as const,
    preset: "technical" as const,
    color: "#ff0000",
    width: "166.667",
    opacity: true,
  },
  {
    mode: "outline" as const,
    preset: "technical" as const,
    color: "#123456",
    width: "3",
    opacity: false,
  },
  {
    mode: "solid" as const,
    preset: "night" as const,
    color: "#ffffff",
    width: "166.667",
    opacity: false,
  },
])(
  "renders path strokes in the $preset $mode mark layer at sheet scale",
  ({ mode, preset, color, width, opacity }) => {
    // Catches strokes disappearing in solid mode, unscaled weight, incorrect sheet colour and ghost opacity.
    const document = createShapeDocument({
      constraints: [],
      dimensions: [],
      points: [
        { id: pid("p1"), x: 0, y: 0 },
        { id: pid("p2"), x: 10, y: 0 },
        { id: pid("p3"), x: 10, y: 10 },
      ],
      entities: [
        {
          id: eid("a"),
          kind: "line",
          construction: false,
          startPointId: pid("p1"),
          endPointId: pid("p2"),
        },
        {
          id: eid("b"),
          kind: "line",
          construction: false,
          startPointId: pid("p2"),
          endPointId: pid("p3"),
        },
        {
          id: eid("c"),
          kind: "line",
          construction: false,
          startPointId: pid("p3"),
          endPointId: pid("p1"),
        },
      ],
      regions: [
        {
          id: rid("region"),
          outerSeedEntityId: eid("a"),
          holeSeedEntityIds: [],
          fill: "#00ff00",
          fillRule: "evenodd",
        },
      ],
      strokes: [
        {
          id: sid("stroke"),
          seedEntityId: eid("b"),
          width: 2,
          cap: "butt",
          join: "bevel",
          paint: "#ff0000",
        },
      ],
    });
    const result = exportPresentationSvg({
      ...document,
      presentation: {
        preset,
        mark: { mode, ghostOpacity: 0.25, outlineColor: "#123456", outlineWidth: 3 },
      },
    });
    const mark = result.svg.match(/<g class="mark">([\s\S]*?)<\/g>/)?.[1];
    expect(mark).toContain('id="stroke"');
    const stroke = mark?.match(/<path id="stroke"[^>]+>/)?.[0];
    expect(stroke).toContain('stroke="' + color + '" stroke-width="' + width + '"');
    expect(stroke).toContain('stroke-linecap="butt" stroke-linejoin="bevel"');
    expect(stroke?.includes('stroke-opacity="0.25"')).toBe(opacity);
    expect(result.warnings).not.toContain("3 open edges drawn as lines");
  },
);

it.each([
  { mixed: false, viewBox: "8250 8250 1000 1000", width: "166.667" },
  { mixed: true, viewBox: "-82.645 -82.645 1000 1000", width: "16.529" },
])(
  "includes off-origin stroke extents in sheet content (mixed=$mixed)",
  ({ mixed, viewBox, width }) => {
    // Catches the default 1×1 normalization on stroke-only sheets and clipping beside a distant fill.
    const document = createShapeDocument({
      constraints: [],
      dimensions: [],
      points: [
        { id: pid("p1"), x: 100, y: 100 },
        { id: pid("p2"), x: 110, y: 100 },
        { id: pid("p3"), x: 110, y: 110 },
        { id: pid("center"), x: 0, y: 0 },
      ],
      entities: [
        {
          id: eid("a"),
          kind: "line",
          construction: false,
          startPointId: pid("p1"),
          endPointId: pid("p2"),
        },
        {
          id: eid("b"),
          kind: "line",
          construction: false,
          startPointId: pid("p2"),
          endPointId: pid("p3"),
        },
        ...(mixed
          ? [
              {
                id: eid("circle"),
                kind: "circle" as const,
                construction: false,
                centerPointId: pid("center"),
                radius: 10,
              },
            ]
          : []),
      ],
      regions: mixed
        ? [
            {
              id: rid("region"),
              outerSeedEntityId: eid("circle"),
              holeSeedEntityIds: [],
              fill: "#00ff00",
              fillRule: "evenodd",
            },
          ]
        : [],
      strokes: [
        {
          id: sid("stroke"),
          seedEntityId: eid("b"),
          width: 2,
          cap: "round",
          join: "round",
          paint: "#ff0000",
        },
      ],
    });
    const result = exportPresentationSvg({
      ...document,
      presentation: {
        preset: "minimal",
        sheet: { margin: 0, frame: { kind: "none" } },
      },
    });
    expect(result.svg).toContain('viewBox="' + viewBox + '"');
    const stroke = result.svg.match(/<path id="stroke"[^>]+>/)?.[0];
    expect(stroke).toContain('stroke-width="' + width + '"');
    expect(result.warnings).toEqual([]);
  },
);
