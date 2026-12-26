import { describe, expect, it } from "vitest";
import { exportSketchSvg } from "../export/svgExport";
import { unsafeBrandEntityId, unsafeBrandPointId, unsafeBrandRegionId } from "../model/ids";
import type { MutableSketchState } from "../model/mutableSketch";
import { resolveEntities } from "../model/resolveEntity";
import { rebuildClosedContours } from "./connectivity";
import { serializeContourPath } from "./contourPaths";
import { planCornerRoundings, trimmedArc, trimmedLine } from "./cornerRounding";
import { resolvedArcSpan } from "./arcSweep";
import { projectValidatedRegions, rebuildRegions } from "./regions";

const roundedSquarePath =
  "M 2 0 L 8 0 A 2 2 0 0 1 10 2 L 10 8 A 2 2 0 0 1 8 10 L 2 10 A 2 2 0 0 1 0 8 L 0 2 A 2 2 0 0 1 2 0 Z";

function polygon(
  coordinates: readonly (readonly [number, number])[],
  radii: readonly (number | undefined)[],
): MutableSketchState {
  const points = coordinates.map(([x, y], index) => ({
    id: unsafeBrandPointId(`p${index}`),
    x,
    y,
    ...(radii[index] === undefined ? {} : { corner: { radius: radii[index] } }),
  }));
  return {
    points,
    entities: points.map((point, index) => ({
      id: unsafeBrandEntityId(`line${index}`),
      kind: "line",
      construction: false,
      startPointId: point.id,
      endPointId: points[(index + 1) % points.length]!.id,
    })),
    constraints: [],
    dimensions: [],
    regions: [
      {
        id: unsafeBrandRegionId("region"),
        outerSeedEntityId: unsafeBrandEntityId("line0"),
        holeSeedEntityIds: [],
        fill: "currentColor",
        fillRule: "nonzero",
      },
    ],
  };
}

function square(radii: readonly (number | undefined)[]) {
  return polygon(
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ],
    radii,
  );
}

function quarterDisc(radii: readonly (number | undefined)[], radius = 20) {
  const state = polygon(
    [
      [0, 0],
      [radius, 0],
      [0, radius],
    ],
    [undefined, ...radii],
  );
  state.entities[1] = {
    id: unsafeBrandEntityId("arc"),
    kind: "arc",
    construction: false,
    centerPointId: unsafeBrandPointId("p0"),
    startPointId: unsafeBrandPointId("p1"),
    endPointId: unsafeBrandPointId("p2"),
    sweepDirection: "positive",
  };
  return state;
}

function lens(radius: number, secondSweep: "positive" | "negative" = "negative") {
  const tip = Math.sqrt(75);
  const state = polygon(
    [
      [0, tip],
      [0, -tip],
    ],
    [radius, radius],
  );
  state.points.push({ id: unsafeBrandPointId("left"), x: -5, y: 0 });
  state.points.push({ id: unsafeBrandPointId("right"), x: 5, y: 0 });
  state.entities = [
    {
      id: unsafeBrandEntityId("line0"),
      kind: "arc",
      construction: false,
      centerPointId: unsafeBrandPointId("left"),
      startPointId: unsafeBrandPointId("p0"),
      endPointId: unsafeBrandPointId("p1"),
      sweepDirection: "negative",
    },
    {
      id: unsafeBrandEntityId("line1"),
      kind: "arc",
      construction: false,
      centerPointId: unsafeBrandPointId("right"),
      startPointId: unsafeBrandPointId("p1"),
      endPointId: unsafeBrandPointId("p0"),
      sweepDirection: secondSweep,
    },
  ];
  return state;
}

describe("derived corner roundings", () => {
  // These cases catch fillets tangent to the carrier circle but outside the
  // actual arc, overlapping trims on a shared arc, and the wrong offset side.
  it.each([
    { name: "quarter disc", state: () => quarterDisc([5, 5]), radius: 5, clamped: false, count: 2 },
    {
      name: "quarter disc with oversized corners",
      state: () => quarterDisc([50, 50]),
      radius: 20 / (1 + Math.sqrt(2)),
      clamped: true,
      count: 2,
    },
    {
      name: "quarter disc with one oversized corner",
      state: () => quarterDisc([50]),
      radius: 10,
      clamped: true,
      count: 1,
    },
    { name: "lens", state: () => lens(2), radius: 2, clamped: false, count: 2 },
    {
      name: "crescent with mixed offset sides",
      state: () => lens(2, "positive"),
      radius: 2,
      clamped: false,
      count: 2,
    },
    {
      name: "lens with oversized corners",
      state: () => lens(20),
      radius: 5,
      clamped: true,
      count: 2,
    },
  ])("rounds $name with bounded tangent arcs", ({ state: makeState, radius, clamped, count }) => {
    const state = makeState();
    const entities = resolveEntities(state);
    const { roundings, skipped } = planCornerRoundings(state.points, entities);
    expect(skipped).toEqual([]);
    expect(roundings.size).toBe(count);
    for (const rounding of roundings.values()) {
      expect(rounding.radius).toBeCloseTo(radius, 7);
      expect(rounding.clamped).toBe(clamped);
      for (const [id, tangent] of rounding.tangents) {
        const edge = entities.find((entity) => entity.id === id)!;
        expect(
          Math.hypot(tangent.x - rounding.center.x, tangent.y - rounding.center.y),
        ).toBeCloseTo(radius, 7);
        if (edge.kind === "line") {
          const dx = edge.end.x - edge.start.x;
          const dy = edge.end.y - edge.start.y;
          const distance =
            Math.abs(
              dx * (rounding.center.y - edge.start.y) - dy * (rounding.center.x - edge.start.x),
            ) / Math.hypot(dx, dy);
          expect(distance).toBeCloseTo(radius, 7);
          const travel =
            ((tangent.x - edge.start.x) * dx + (tangent.y - edge.start.y) * dy) /
            (dx * dx + dy * dy);
          expect(travel).toBeGreaterThanOrEqual(-1e-9);
          expect(travel).toBeLessThanOrEqual(1 + 1e-9);
        } else if (edge.kind === "arc") {
          expect(
            Math.abs(
              Math.hypot(rounding.center.x - edge.center.x, rounding.center.y - edge.center.y) -
                edge.radius,
            ),
          ).toBeCloseTo(radius, 7);
          expect(Math.hypot(tangent.x - edge.center.x, tangent.y - edge.center.y)).toBeCloseTo(
            edge.radius,
            7,
          );
          const trimmed = trimmedArc(edge, roundings);
          expect(resolvedArcSpan(trimmed)).toBeLessThanOrEqual(resolvedArcSpan(edge) + 1e-9);
          const sign = edge.sweepDirection === "positive" ? 1 : -1;
          expect((trimmed.endAngle - trimmed.startAngle) * sign).toBeGreaterThanOrEqual(-1e-9);
          const retainedAngle =
            rounding.pointId === edge.startPointId ? trimmed.startAngle : trimmed.endAngle;
          expect(tangent.x).toBeCloseTo(edge.center.x + Math.cos(retainedAngle) * edge.radius, 7);
          expect(tangent.y).toBeCloseTo(edge.center.y + Math.sin(retainedAngle) * edge.radius, 7);
        } else throw new Error("Expected a line or arc");
      }
    }
    const contour = rebuildClosedContours(entities).contours[0]!;
    expect(contour).toBeDefined();
    for (const reverse of [false, true]) {
      const path = serializeContourPath(
        contour,
        entities,
        (value) => value.toFixed(6),
        reverse,
        roundings,
      )!;
      expect(path.endsWith(" Z")).toBe(true);
      expect(path.match(/ A /g)).toHaveLength(
        count + entities.filter((entity) => entity.kind === "arc").length,
      );
      expect(path).not.toMatch(/NaN|Infinity| C /);
    }
    expect(rebuildRegions(state).diagnostics).toEqual([]);
  });

  it.each([
    {
      reverse: false,
      path: "M 18.856181 6.666667 A 20 20 0 0 1 6.666667 18.856181 A 5 5 0 0 1 0 14.142136 L 0 0 L 14.142136 0 A 5 5 0 0 1 18.856181 6.666667 Z",
    },
    {
      reverse: true,
      path: "M 14.142136 0 L 0 0 L 0 14.142136 A 5 5 0 0 0 6.666667 18.856181 A 20 20 0 0 0 18.856181 6.666667 A 5 5 0 0 0 14.142136 0 Z",
    },
  ])(
    "serializes a closed quarter disc with exact L/A segments (reverse=$reverse)",
    ({ reverse, path }) => {
      const state = quarterDisc([5, 5]);
      const entities = resolveEntities(state);
      const { roundings } = planCornerRoundings(state.points, entities);
      const contour = rebuildClosedContours(entities).contours[0]!;
      const format = (value: number) => String(Number(value.toFixed(6)));
      expect(serializeContourPath(contour, entities, format, reverse, roundings)).toBe(path);
      expect(exportSketchSvg(state).svg).toContain("A20 20 0 0 1");
    },
  );

  it("shares a short arc proportionally by requested arc travel, not chord distance", () => {
    const state = quarterDisc([9, 8]);
    const entities = resolveEntities(state);
    const arc = entities.find((entity) => entity.kind === "arc")!;
    const { roundings } = planCornerRoundings(state.points, entities);
    const trimmed = trimmedArc(arc, roundings);
    // For this disc, the requested tangent angle is asin(r / (20 - r)).
    const firstTravel = Math.asin(9 / 11);
    const secondTravel = Math.asin(8 / 12);
    const shared = ((Math.PI / 2) * firstTravel) / (firstTravel + secondTravel);
    expect(trimmed.startAngle).toBeCloseTo(shared, 8);
    expect(trimmed.endAngle).toBeCloseTo(shared, 8);
    expect([...roundings.values()].map((rounding) => rounding.clamped)).toEqual([true, true]);
    expect(roundings.get(unsafeBrandPointId("p1"))?.radius).toBeGreaterThan(
      roundings.get(unsafeBrandPointId("p2"))!.radius,
    );
  });

  it.each([
    { radius: 2, largeArc: true },
    { radius: 4, largeArc: false },
  ])(
    "updates the large-arc flag after trimming a crescent with radius $radius",
    ({ radius, largeArc }) => {
      const state = lens(radius, "positive");
      const entities = resolveEntities(state);
      const arc = entities.find((entity) => entity.id === "line1");
      if (arc?.kind !== "arc") throw new Error("Expected an arc");
      const { roundings, skipped } = planCornerRoundings(state.points, entities);
      expect(skipped).toEqual([]);
      expect(roundings.size).toBe(2);
      expect(resolvedArcSpan(arc)).toBeGreaterThan(Math.PI);
      expect(resolvedArcSpan(trimmedArc(arc, roundings)) > Math.PI).toBe(largeArc);
      const contour = rebuildClosedContours(entities).contours[0]!;
      for (const reverse of [false, true]) {
        const path = serializeContourPath(contour, entities, String, reverse, roundings)!;
        expect(path.includes("A 10 10 0 1")).toBe(largeArc);
      }
    },
  );

  it("reports too-large when no fillet above the geometry tolerance fits", () => {
    const state = quarterDisc([5], 1e-6);
    expect(planCornerRoundings(state.points, resolveEntities(state))).toEqual({
      roundings: new Map(),
      skipped: [{ pointId: unsafeBrandPointId("p1"), reason: "too-large" }],
    });
  });

  it("keeps valid small fillets when shared arc clamping approaches the geometry tolerance", () => {
    const state = quarterDisc([5, 5], 3e-6);
    const { roundings, skipped } = planCornerRoundings(state.points, resolveEntities(state));
    expect(skipped).toEqual([]);
    expect(roundings.size).toBe(2);
    for (const rounding of roundings.values()) {
      expect(rounding.radius).toBeCloseTo(3e-6 / (1 + Math.sqrt(2)), 10);
      expect(rounding.clamped).toBe(true);
    }
  });

  it("rounds a concave line–arc join using the external circle offset", () => {
    const state = polygon(
      [
        [0, 0],
        [20, 0],
        [30, 10],
      ],
      [undefined, 5],
    );
    state.points.push({ id: unsafeBrandPointId("center"), x: 30, y: 0 });
    state.entities[1] = {
      id: unsafeBrandEntityId("arc"),
      kind: "arc",
      construction: false,
      centerPointId: unsafeBrandPointId("center"),
      startPointId: unsafeBrandPointId("p1"),
      endPointId: unsafeBrandPointId("p2"),
      sweepDirection: "negative",
    };
    const entities = resolveEntities(state);
    const { roundings, skipped } = planCornerRoundings(state.points, entities);
    const rounding = roundings.get(unsafeBrandPointId("p1"))!;
    expect(skipped).toEqual([]);
    expect(rounding.radius).toBe(5);
    expect(rounding.center.x).toBeCloseTo(30 - Math.sqrt(200), 9);
    expect(rounding.center.y).toBe(5);
    expect(Math.hypot(rounding.center.x - 30, rounding.center.y)).toBeCloseTo(15, 9);
    const contour = {
      kind: "cycle" as const,
      entityIds: entities.slice(0, 2).map((entity) => entity.id),
      edges: entities
        .slice(0, 2)
        .map((entity) => ({ entityId: entity.id, direction: "forward" as const })),
    };
    const format = (value: number) => String(Number(value.toFixed(6)));
    expect(serializeContourPath(contour, entities, format, false, roundings, false)).toBe(
      "M 0 0 L 15.857864 0 A 5 5 0 0 1 20.57191 3.333333 A 10 10 0 0 0 30 10",
    );
  });

  it("rounds all four region corners while keeping source lines sharp", () => {
    const state = square([2, 2, 2, 2]);
    const entities = resolveEntities(state);
    const { roundings, skipped } = planCornerRoundings(state.points, entities);
    const rebuilt = rebuildRegions(state);
    expect(rebuilt.diagnostics).toEqual([]);
    expect(rebuilt.regions[0]?.d).toBe(roundedSquarePath);
    expect(rebuilt.regions[0]?.d.match(/A 2 2/g)).toHaveLength(4);
    expect(skipped).toEqual([]);
    expect(roundings.get(unsafeBrandPointId("p0"))?.center.x).toBeCloseTo(2, 9);
    expect(roundings.get(unsafeBrandPointId("p0"))?.center.y).toBeCloseTo(2, 9);
    const line = entities[0]!;
    if (line.kind !== "line") throw new Error("Expected a line");
    expect(trimmedLine(line, roundings)).toEqual({ start: { x: 2, y: 0 }, end: { x: 8, y: 0 } });
    expect(line.start).toEqual({ x: 0, y: 0 });
    expect(line.end).toEqual({ x: 10, y: 0 });
    const contours = rebuildClosedContours(entities).contours;
    expect(projectValidatedRegions(state.regions, entities, contours, String, roundings)).toEqual(
      rebuilt.regions,
    );
    expect(serializeContourPath(contours[0]!, entities)).toBe("M 0 0 L 10 0 L 10 10 L 0 10 Z");
  });

  it.each([
    { name: "both ends share each line", radii: [8, 8, 8, 8], radius: 5, clamped: true, count: 4 },
    { name: "one end can use the full line", radii: [8], radius: 8, clamped: false, count: 1 },
  ])("clamps when $name", ({ radii, radius, clamped, count }) => {
    const state = square(radii);
    const { roundings } = planCornerRoundings(state.points, resolveEntities(state));
    expect(roundings.size).toBe(count);
    for (const rounding of roundings.values()) {
      expect(rounding.radius).toBe(radius);
      expect(rounding.requestedRadius).toBe(8);
      expect(rounding.clamped).toBe(clamped);
    }
  });

  it("keeps a large corner whole when a small one shares its edge without overlap", () => {
    // A 66 × 82 block: the R42 shoulder and an R5 corner share the 66-long top edge.
    const state = polygon(
      [
        [0, 0],
        [66, 0],
        [66, 82],
        [0, 82],
      ],
      [5, 42, 5, 5],
    );
    const { roundings } = planCornerRoundings(state.points, resolveEntities(state));
    expect(roundings.get(unsafeBrandPointId("p1"))?.radius).toBe(42);
    expect(roundings.get(unsafeBrandPointId("p1"))?.clamped).toBe(false);
  });

  it("places a 60 degree corner tangent at sqrt(3) for radius 1", () => {
    const state = polygon(
      [
        [0, 0],
        [10, 0],
        [5, 5 * Math.sqrt(3)],
      ],
      [1],
    );
    const { roundings } = planCornerRoundings(state.points, resolveEntities(state));
    const corner = roundings.get(unsafeBrandPointId("p0"));
    expect(corner?.tangents.find(([id]) => id === "line0")?.[1].x).toBeCloseTo(Math.sqrt(3), 9);
    expect(corner?.radius).toBeCloseTo(1, 9);
    expect(corner?.clamped).toBe(false);
  });

  it.each([
    { kind: "bezier", reason: "curve-corner" },
    { kind: "third-line", reason: "not-two-lines" },
  ])("skips a corner incident to $kind with $reason", ({ kind, reason }) => {
    const state = square([2]);
    if (kind === "bezier") {
      state.points.push({ id: unsafeBrandPointId("control1"), x: -5, y: 10 });
      state.points.push({ id: unsafeBrandPointId("control2"), x: -5, y: 0 });
      state.entities[3] = {
        id: unsafeBrandEntityId("bezier"),
        kind: "bezier",
        construction: false,
        control1PointId: unsafeBrandPointId("control1"),
        control2PointId: unsafeBrandPointId("control2"),
        startPointId: unsafeBrandPointId("p3"),
        endPointId: unsafeBrandPointId("p0"),
      };
    } else {
      state.entities.push({
        id: unsafeBrandEntityId("extra"),
        kind: "line",
        construction: false,
        startPointId: unsafeBrandPointId("p0"),
        endPointId: unsafeBrandPointId("p2"),
      });
    }
    expect(planCornerRoundings(state.points, resolveEntities(state))).toEqual({
      roundings: new Map(),
      skipped: [{ pointId: unsafeBrandPointId("p0"), reason }],
    });
  });

  it.each([
    {
      name: "zero angle",
      coordinates: [
        [0, 0],
        [10, 0],
        [5, 0],
      ],
    },
    {
      name: "straight angle",
      coordinates: [
        [0, 0],
        [10, 0],
        [-10, 0],
      ],
    },
    {
      name: "zero length",
      coordinates: [
        [0, 0],
        [0, 0],
        [0, 10],
      ],
    },
  ])("skips $name", ({ coordinates }) => {
    const state = polygon(
      coordinates.map(([x, y]) => [x!, y!]),
      [2],
    );
    expect(planCornerRoundings(state.points, resolveEntities(state))).toEqual({
      roundings: new Map(),
      skipped: [{ pointId: unsafeBrandPointId("p0"), reason: "straight" }],
    });
  });

  it("ignores construction lines and trims only rounded ends", () => {
    const state = square([2]);
    state.entities.push({
      id: unsafeBrandEntityId("construction"),
      kind: "line",
      construction: true,
      startPointId: unsafeBrandPointId("p0"),
      endPointId: unsafeBrandPointId("p2"),
    });
    const entities = resolveEntities(state);
    const { roundings, skipped } = planCornerRoundings(state.points, entities);
    expect(skipped).toEqual([]);
    const line = entities[0]!;
    if (line.kind !== "line") throw new Error("Expected a line");
    expect(trimmedLine(line, roundings)).toEqual({ start: { x: 2, y: 0 }, end: { x: 10, y: 0 } });
  });

  it("reverses arc sweeps for clockwise traversal", () => {
    const state = square([2, 2, 2, 2]);
    const entities = resolveEntities(state);
    const contour = rebuildClosedContours(entities).contours[0]!;
    const { roundings } = planCornerRoundings(state.points, entities);
    expect(serializeContourPath(contour, entities, String, true, roundings)).toBe(
      "M 0 2 L 0 8 A 2 2 0 0 0 2 10 L 8 10 A 2 2 0 0 0 10 8 L 10 2 A 2 2 0 0 0 8 0 L 2 0 A 2 2 0 0 0 0 2 Z",
    );
  });

  it("exports a filled rounded square without changing SVG export", () => {
    expect(exportSketchSvg(square([2, 2, 2, 2])).svg).toContain(
      `d="${roundedSquarePath.replace(/([A-Z])\s+/g, "$1").replace(/\s+([A-Z])/g, "$1")}"`,
    );
  });

  it("exports a gradient fill as a linear gradient the shape points to", () => {
    const base = square([2, 2, 2, 2]);
    const state = {
      ...base,
      regions: base.regions.map((region) => ({
        ...region,
        fill: {
          angle: 180,
          stops: [
            { color: "#00b2ff", offset: 0 },
            { color: "#006aff", offset: 1 },
          ],
          type: "linear" as const,
        },
      })),
    };
    const svg = exportSketchSvg(state).svg;
    expect(svg).toContain(
      '<linearGradient id="fill-1" x1="0.5" y1="0" x2="0.5" y2="1"><stop offset="0" stop-color="#00b2ff" /><stop offset="1" stop-color="#006aff" /></linearGradient>',
    );
    expect(svg).toContain('fill="url(#fill-1)"');
  });
});
