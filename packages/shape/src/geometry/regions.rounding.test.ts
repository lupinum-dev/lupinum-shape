import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import markSource from "../../../../examples/studio/lupinum-mark.lshape.json?raw";
import { parseShapeDocumentEffect } from "../schema/parseShapeDocumentEffect";
import { exportSketchSvg } from "../export/svgExport";
import { parseSupportedSvgPath, svgIdentityMatrix } from "../export/svgPathData";
import type { SketchState } from "../model/sketch";
import type { SketchPoint } from "../model/point";
import { unsafeBrandEntityId, unsafeBrandPointId, unsafeBrandRegionId } from "../model/ids";
import { resolveEntities } from "../model/resolveEntity";
import { splitSquareFixture } from "../test/splitSquareFixture";
import { rebuildClosedContours } from "./connectivity";
import { planCornerRoundings } from "./cornerRounding";
import { classifyPointInRegion, projectValidatedRegions, rebuildRegions } from "./regions";
import { pointInLoops, pathLoops } from "./pathLoops";

function withAreaIntent(state: SketchState): SketchState {
  return {
    ...state,
    regions: state.regions.map((region) => ({
      ...region,
      area: {
        inside: [{ entityId: region.outerSeedEntityId, direction: region.outerSeedDirection }],
        outside: region.holeSeedEntityIds.map((entityId) => ({ entityId })),
      },
    })),
  };
}

// Approximate the rendered SVG, including fillets, rather than the sharp model.
function polygonArea(d: string): number {
  const parsed = parseSupportedSvgPath(d, svgIdentityMatrix);
  if (!parsed.ok) throw new Error(parsed.loss.detail);
  let area = 0;
  for (const subpath of parsed.subpaths) {
    expect(subpath.closed).toBe(true);
    const vertices: SketchPoint[] = [subpath.start];
    let start = subpath.start;
    for (const segment of subpath.segments) {
      if (segment.kind === "bezier") throw new Error("These fixtures have no cubic curves");
      if (segment.kind === "arc") {
        const radius = Math.hypot(start.x - segment.center.x, start.y - segment.center.y);
        const angle = Math.atan2(start.y - segment.center.y, start.x - segment.center.x);
        const endAngle = Math.atan2(
          segment.end.y - segment.center.y,
          segment.end.x - segment.center.x,
        );
        const sign = segment.sweepDirection === "positive" ? 1 : -1;
        const sweep =
          sign * ((((sign * (endAngle - angle)) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI));
        const steps = Math.max(1, Math.ceil(Math.abs(sweep) * 2048));
        for (let step = 1; step < steps; step++) {
          const a = angle + (sweep * step) / steps;
          vertices.push({
            x: segment.center.x + radius * Math.cos(a),
            y: segment.center.y + radius * Math.sin(a),
          });
        }
      }
      vertices.push(segment.end);
      start = segment.end;
    }
    area += vertices.reduce((sum, point, index) => {
      const next = vertices[(index + 1) % vertices.length]!;
      return sum + (point.x * next.y - point.y * next.x) / 2;
    }, 0);
  }
  return Math.abs(area);
}

function roundedRectangle(): SketchState {
  const coordinates: readonly (readonly [number, number])[] = [
    [0, 0],
    [20, 0],
    [20, 10],
    [0, 10],
  ];
  const points = coordinates.map(([x, y], index) => ({
    id: unsafeBrandPointId(`p${index}`),
    x,
    y,
    corner: { radius: 2 },
  }));
  return {
    points,
    entities: points.map((point, index) => ({
      kind: "line",
      id: unsafeBrandEntityId(`e${index}`),
      construction: false,
      startPointId: point.id,
      endPointId: points[(index + 1) % points.length]!.id,
    })),
    constraints: [],
    dimensions: [],
    regions: [
      {
        id: unsafeBrandRegionId("rectangle"),
        outerSeedEntityId: unsafeBrandEntityId("e0"),
        holeSeedEntityIds: [],
        fill: "currentColor",
        fillRule: "nonzero",
      },
    ],
  };
}

describe("rounded area region rendering", () => {
  it("preserves every Lupinum classic fill's polygon area, including all 18 corners", () => {
    const state = Effect.runSync(parseShapeDocumentEffect(markSource)).sketch;
    const classic = rebuildRegions(state);
    const converted = withAreaIntent(state);
    const area = rebuildRegions(converted);
    expect(classic.diagnostics).toEqual([]);
    expect(area.diagnostics).toEqual([]);
    expect(area.regions).toHaveLength(classic.regions.length);
    const xs = state.points.map((point) => point.x);
    const ys = state.points.map((point) => point.y);
    const boundingArea = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
    expect(
      classic.regions.reduce((sum, region) => sum + (region.d.match(/A /g)?.length ?? 0), 0),
    ).toBe(18);
    for (const original of classic.regions) {
      const rendered = area.regions.find((region) => region.id === original.id)!;
      const classicArea = polygonArea(original.d);
      const areaIntentArea = polygonArea(rendered.d);
      const difference = Math.abs(classicArea - areaIntentArea);
      console.info(
        JSON.stringify({
          region: original.id,
          classicArea,
          areaIntentArea,
          difference,
          relativeDifference: difference / boundingArea,
          boundingArea,
        }),
      );
      expect(difference).toBeLessThan(1e-6 * boundingArea);
      expect(rendered.d.match(/A /g)?.length).toBe(original.d.match(/A /g)?.length);
      expect(rendered.fillRule).toBe(original.fillRule);
    }
    const entities = resolveEntities(converted);
    expect(
      projectValidatedRegions(
        converted.regions,
        entities,
        rebuildClosedContours(entities).contours,
        String,
        planCornerRoundings(converted.points, entities).roundings,
      ),
    ).toEqual(area.regions);
  });

  it("exports four fillet arcs for a rectangle filled through area intent", () => {
    const state = withAreaIntent(roundedRectangle());
    const rendered = rebuildRegions(state);
    expect(rendered.diagnostics).toEqual([]);
    expect(rendered.regions[0]?.fillRule).toBe("nonzero");
    const svg = exportSketchSvg(state).svg;
    const path = [...svg.matchAll(/<path[^>]* d="([^"]+)"/g)][0]?.[1];
    expect(path).toBeDefined();
    const parsed = parseSupportedSvgPath(path!, svgIdentityMatrix);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error("Expected a valid rounded rectangle path");
    expect(parsed.subpaths).toHaveLength(1);
    expect(parsed.subpaths[0]?.closed).toBe(true);
    const arcs = parsed.subpaths[0]!.segments.filter((segment) => segment.kind === "arc");
    expect(arcs).toHaveLength(4);
    for (const arc of arcs)
      expect(Math.hypot(arc.end.x - arc.center.x, arc.end.y - arc.center.y)).toBeCloseTo(2, 5);
    expect(polygonArea(rendered.regions[0]!.d)).toBeCloseTo(184 + 4 * Math.PI, 5);
  });

  it("rounds both neighbouring fills without separating their shared edge", () => {
    const state = splitSquareFixture();
    state.points = state.points.map((point) => ({ ...point, corner: { radius: 1 } }));
    state.regions = ["reverse", "forward"].map((direction, index) => ({
      id: unsafeBrandRegionId(`r${index}`),
      outerSeedEntityId: unsafeBrandEntityId("middle"),
      outerSeedDirection: direction === "reverse" ? "reverse" : "forward",
      holeSeedEntityIds: [],
      fill: "currentColor",
      fillRule: "nonzero",
    }));
    const classic = rebuildRegions(state);
    const converted = rebuildRegions(withAreaIntent(state));
    expect(converted.diagnostics).toEqual([]);
    expect(converted.regions).toHaveLength(2);
    for (const region of converted.regions) {
      expect(region.d.match(/A /g)).toHaveLength(2);
      expect(polygonArea(region.d)).toBeCloseTo(
        polygonArea(classic.regions.find((original) => original.id === region.id)!.d),
        8,
      );
      const parsed = parseSupportedSvgPath(region.d, svgIdentityMatrix);
      if (!parsed.ok) throw new Error(parsed.loss.detail);
      let start = parsed.subpaths[0]!.start;
      const shared: SketchPoint[] = [];
      for (const segment of parsed.subpaths[0]!.segments) {
        if (start.x === 4 && segment.end.x === 4) shared.push(start, segment.end);
        start = segment.end;
      }
      expect(shared.map(({ x, y }) => [x, y]).sort((a, b) => a[1]! - b[1]!)).toEqual([
        [4, 0],
        [4, 10],
      ]);
    }
  });

  it("trims rounded line–arc joins in both source sweep directions", () => {
    for (const reverse of [false, true]) {
      const state: SketchState = {
        ...roundedRectangle(),
        points: [
          { id: unsafeBrandPointId("p0"), x: 0, y: 0 },
          { id: unsafeBrandPointId("p1"), x: 20, y: 0, corner: { radius: 2 } },
          { id: unsafeBrandPointId("p2"), x: 0, y: 20, corner: { radius: 2 } },
        ],
        entities: [
          {
            kind: "line",
            id: unsafeBrandEntityId("e0"),
            startPointId: unsafeBrandPointId("p0"),
            endPointId: unsafeBrandPointId("p1"),
            construction: false,
          },
          {
            kind: "arc",
            id: unsafeBrandEntityId("e1"),
            centerPointId: unsafeBrandPointId("p0"),
            startPointId: unsafeBrandPointId(reverse ? "p2" : "p1"),
            endPointId: unsafeBrandPointId(reverse ? "p1" : "p2"),
            sweepDirection: reverse ? "negative" : "positive",
            construction: false,
          },
          {
            kind: "line",
            id: unsafeBrandEntityId("e2"),
            startPointId: unsafeBrandPointId("p2"),
            endPointId: unsafeBrandPointId("p0"),
            construction: false,
          },
        ],
      };
      const classic = rebuildRegions(state);
      const area = rebuildRegions(withAreaIntent(state));
      expect(classic.diagnostics).toEqual([]);
      expect(area.diagnostics).toEqual([]);
      expect(area.regions[0]!.d.match(/A /g)).toHaveLength(3);
      expect(polygonArea(area.regions[0]!.d)).toBeCloseTo(polygonArea(classic.regions[0]!.d), 8);
    }
  });

  it("rounds an original corner while keeping the intersection cuts on partial edges", () => {
    const rectangle = roundedRectangle();
    const state: SketchState = {
      ...rectangle,
      entities: [
        ...rectangle.entities,
        {
          kind: "circle",
          id: unsafeBrandEntityId("circle"),
          centerPointId: unsafeBrandPointId("p0"),
          radius: 8,
          construction: false,
        },
      ],
      regions: rectangle.regions.map((region) => ({
        ...region,
        area: {
          inside: [
            { entityId: region.outerSeedEntityId },
            { entityId: unsafeBrandEntityId("circle") },
          ],
          outside: [],
        },
      })),
    };
    const area = rebuildRegions(state);
    expect(area.diagnostics).toEqual([]);
    const path = area.regions[0]!.d;
    expect(path.match(/A /g)).toHaveLength(2);
    expect(polygonArea(path)).toBeCloseTo(17 * Math.PI - 4, 5);
  });

  it("keeps nested unexcluded loops filled and rounds an excluded hole in reverse", () => {
    const state = roundedRectangle();
    const hole = roundedRectangle();
    const island = roundedRectangle();
    const nested = [hole, island].map((loop, index) => {
      const scale = index === 0 ? 0.3 : 0.1;
      return {
        ...loop,
        points: loop.points.map((point) => ({
          ...point,
          id: unsafeBrandPointId(`nested${index}-${point.id}`),
          x: (index === 0 ? 5 : 7) + point.x * scale,
          y: (index === 0 ? 3 : 4) + point.y * scale,
          corner: { radius: 2 * scale },
        })),
        entities: loop.entities.map((entity) => {
          if (entity.kind !== "line") throw new Error("Expected rectangle lines");
          return {
            ...entity,
            id: unsafeBrandEntityId(`nested${index}-${entity.id}`),
            startPointId: unsafeBrandPointId(`nested${index}-${entity.startPointId}`),
            endPointId: unsafeBrandPointId(`nested${index}-${entity.endPointId}`),
          };
        }),
      };
    });
    const withLoops: SketchState = {
      ...state,
      points: [...state.points, ...nested.flatMap((loop) => loop.points)],
      entities: [...state.entities, ...nested.flatMap((loop) => loop.entities)],
    };
    for (const holeSeedEntityIds of [[], [unsafeBrandEntityId("nested0-e0")]]) {
      const classicState: SketchState = {
        ...withLoops,
        regions: withLoops.regions.map((region) => ({ ...region, holeSeedEntityIds })),
      };
      const classic = rebuildRegions(classicState);
      const area = rebuildRegions(withAreaIntent(classicState));
      expect(classic.diagnostics).toEqual([]);
      expect(area.diagnostics).toEqual([]);
      expect(area.regions[0]!.fillRule).toBe("nonzero");
      expect(polygonArea(area.regions[0]!.d)).toBeCloseTo(polygonArea(classic.regions[0]!.d), 8);
      expect(area.regions[0]!.d.match(/A /g)).toHaveLength(holeSeedEntityIds.length ? 8 : 4);
    }
  });
});

it.each([
  ["contour", roundedRectangle()],
  ["area", withAreaIntent(roundedRectangle())],
])("a point cut off by a rounded corner is outside the Region (%s intent)", (_, state) => {
  const regionId = state.regions[0]!.id;
  const at = (x: number, y: number) => classifyPointInRegion(state, regionId, { x, y }).membership;
  expect(at(0.2, 0.2)).toBe("outside");
  expect(at(2, 2)).toBe("inside");
  expect(at(10, 0)).toBe("boundary");
});

it("fills a figure eight by its winding, as a browser does", () => {
  const eight = pathLoops("M 0 0 L 10 10 L 10 0 L 0 10 Z")!.map((loop) => loop.pieces);
  expect(pointInLoops(eight, "nonzero", { x: 2, y: 5 })).toBe("inside");
  expect(pointInLoops(eight, "nonzero", { x: 8, y: 5 })).toBe("inside");
  expect(pointInLoops(eight, "nonzero", { x: 5, y: 2 })).toBe("outside");
});
