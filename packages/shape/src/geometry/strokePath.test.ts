import { describe, expect, it } from "@effect/vitest";
import { strokePath } from "./strokePath";
import { exportSketchSvg } from "../export/svgExport";
import { sketchFixture, type FixtureResolvedSketchEntity } from "../test/sketchFixture";
import {
  unsafeBrandEntityId as eid,
  unsafeBrandStrokeId as sid,
  unsafeBrandRegionId as rid,
} from "../model/ids";
import type { SketchStroke } from "../model/stroke";
import type { SketchState } from "../model/sketch";

const stroke: SketchStroke = {
  id: sid("stroke"),
  seedEntityId: eid("b"),
  width: 4,
  cap: "round",
  join: "round",
  paint: "currentColor",
};
const line = (
  id: string,
  start: readonly [number, number],
  end: readonly [number, number],
): FixtureResolvedSketchEntity => ({
  id: eid(id),
  kind: "line",
  construction: false,
  start: { x: start[0], y: start[1] },
  end: { x: end[0], y: end[1] },
});
function sketch(entities: readonly FixtureResolvedSketchEntity[]): SketchState {
  return {
    ...sketchFixture({ constraints: [], dimensions: [], entities, weldByCoordinate: true }),
    strokes: [stroke],
  };
}

describe("derived stroke paths", () => {
  it.each([
    {
      name: "open chain walked both ways with a reversed edge",
      entities: [
        line("a", [0, 0], [10, 0]),
        line("b", [10, 10], [10, 0]),
        line("c", [10, 10], [20, 10]),
      ],
      ids: ["c", "b", "a"],
      directions: ["reverse", "forward", "reverse"],
      d: "M 20 10 L 10 10 L 10 0 L 0 0",
      closed: false,
    },
    {
      name: "branch stops continuation",
      entities: [
        line("a", [0, 0], [10, 0]),
        line("b", [10, 0], [20, 0]),
        line("c", [10, 0], [10, 10]),
        line("d", [20, 0], [30, 0]),
      ],
      ids: ["b", "d"],
      directions: ["forward", "forward"],
      d: "M 10 0 L 20 0 L 30 0",
      closed: false,
    },
    {
      name: "closed loop",
      entities: [
        line("a", [0, 0], [10, 0]),
        line("b", [10, 0], [10, 10]),
        line("c", [10, 10], [0, 0]),
      ],
      ids: ["b", "c", "a"],
      directions: ["forward", "forward", "forward"],
      d: "M 10 0 L 10 10 L 0 0 Z",
      closed: true,
    },
    {
      name: "self-crossing open bezier stays one path",
      entities: [
        {
          id: eid("b"),
          kind: "bezier" as const,
          construction: false,
          start: { x: 0, y: 0 },
          control1: { x: 40, y: 40 },
          control2: { x: -30, y: 40 },
          end: { x: 10, y: 0 },
        },
      ],
      ids: ["b"],
      directions: ["forward"],
      d: "M 0 0 C 40 40 -30 40 10 0",
      closed: false,
    },
    {
      name: "line traversed backwards and arc share a chain",
      entities: [
        line("a", [-10, 0], [10 * Math.cos(-Math.PI / 2), 0]),
        {
          id: eid("b"),
          kind: "arc" as const,
          construction: false,
          center: { x: 0, y: 10 },
          radius: 10,
          startAngle: 0,
          endAngle: -Math.PI / 2,
        },
      ],
      ids: ["b", "a"],
      directions: ["forward", "reverse"],
      d: "M 10 10 A 10 10 0 0 0 0 0 L -10 0",
      closed: false,
    },
  ])("$name", ({ entities, ids, directions, d, closed }) => {
    // Catches missing backwards traversal, branch overrun, spurious closure and crossing splits.
    const result = strokePath(sketch(entities), stroke, (number) =>
      String(Math.round(number * 1e6) / 1e6),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.path?.entityIds).toEqual(ids);
    expect(result.path?.edges.map((edge) => edge.direction)).toEqual(directions);
    expect(result.path?.closed).toBe(closed);
    expect(result.path?.d).toBe(d);
  });

  it("walks all four bezier quarters of a welded figure-eight from every seed", () => {
    // Catches stopping or closing early at the crossing, and seed-dependent pairing.
    const state = sketch([
      {
        id: eid("a"),
        kind: "bezier",
        construction: false,
        start: { x: 0, y: 0 },
        control1: { x: 3, y: 3 },
        control2: { x: 10, y: 5 },
        end: { x: 10, y: 0 },
      },
      {
        id: eid("b"),
        kind: "bezier",
        construction: false,
        start: { x: 10, y: 0 },
        control1: { x: 10, y: -5 },
        control2: { x: 3, y: -3 },
        end: { x: 0, y: 0 },
      },
      {
        id: eid("c"),
        kind: "bezier",
        construction: false,
        start: { x: 0, y: 0 },
        control1: { x: -3, y: 3 },
        control2: { x: -10, y: 5 },
        end: { x: -10, y: 0 },
      },
      {
        id: eid("d"),
        kind: "bezier",
        construction: false,
        start: { x: -10, y: 0 },
        control1: { x: -10, y: -5 },
        control2: { x: -3, y: -3 },
        end: { x: 0, y: 0 },
      },
    ]);
    for (const seedEntityId of ["a", "b", "c", "d"]) {
      const result = strokePath(state, { ...stroke, seedEntityId: eid(seedEntityId) });
      expect(result.diagnostics).toEqual([]);
      expect(result.path?.entityIds).toEqual(
        seedEntityId === "a"
          ? ["a", "b", "c", "d"]
          : seedEntityId === "b"
            ? ["b", "c", "d", "a"]
            : seedEntityId === "c"
              ? ["c", "d", "a", "b"]
              : ["d", "a", "b", "c"],
      );
      expect(result.path?.closed).toBe(true);
      expect(result.path?.d.endsWith("Z")).toBe(true);
    }
  });

  it("keeps the two straight paths of a welded cross separate from every seed", () => {
    // Catches turning onto the other axis or reusing edges at a four-way junction.
    const state = sketch([
      line("a", [-10, 0], [0, 0]),
      line("b", [0, 0], [10, 0]),
      line("c", [0, -10], [0, 0]),
      line("d", [0, 10], [0, 0]),
    ]);
    for (const seedEntityId of ["a", "b", "c", "d"]) {
      const path = strokePath(state, { ...stroke, seedEntityId: eid(seedEntityId) }).path;
      expect(path?.entityIds.slice().sort()).toEqual(
        ["a", "b"].includes(seedEntityId) ? ["a", "b"] : ["c", "d"],
      );
      expect(path?.closed).toBe(false);
    }
  });

  it.each(["positive", "negative"] as const)(
    "uses the circle tangent at an arc crossing (%s sweep)",
    (sweepDirection) => {
      // A chord would choose the diagonal line instead of the straight arc tangent.
      const state = sketch([
        line("a", [-10, 0], [0, 0]),
        line("b", [0, 0], [20, 20]),
        line("c", [0, 0], [-20, -20]),
        {
          id: eid("d"),
          kind: "arc",
          construction: false,
          center: { x: 0, y: sweepDirection === "positive" ? 10 : -10 },
          radius: 10,
          startAngle: sweepDirection === "positive" ? -Math.PI / 2 : Math.PI / 2,
          endAngle: 0,
        },
      ]);
      // The fixture calculates arc endpoints trigonometrically; weld its near-zero x.
      const arc = state.entities.find((entity) => entity.id === "d");
      const origin = state.entities.find((entity) => entity.id === "b");
      if (!arc || !("startPointId" in arc) || !origin || !("startPointId" in origin)) {
        throw new Error("Missing crossing fixture endpoints");
      }
      const welded = {
        ...state,
        entities: state.entities.map((entity) =>
          entity.id === arc.id ? { ...arc, startPointId: origin.startPointId } : entity,
        ),
      };
      for (const seedEntityId of ["a", "d"]) {
        const path = strokePath(welded, { ...stroke, seedEntityId: eid(seedEntityId) }).path;
        expect(path?.entityIds.slice().sort()).toEqual(["a", "d"]);
        expect(path?.closed).toBe(false);
      }
    },
  );

  it("breaks tangent ties within 1e-6 radians by id, independent of entity order", () => {
    // Catches unstable choices between nearly overlapping outgoing tangents.
    const entities = [
      line("incoming", [-10, 0], [0, 0]),
      line("z", [0, 0], [10, 0]),
      line("a", [0, 0], [10, 0.000005]),
      line("other", [0, 0], [0, 10]),
    ];
    for (const ordered of [entities, entities.slice().reverse()]) {
      const state = sketch(ordered);
      for (const seedEntityId of ["incoming", "a"]) {
        const path = strokePath(state, { ...stroke, seedEntityId: eid(seedEntityId) }).path;
        expect(path?.entityIds.slice().sort()).toEqual(["a", "incoming"]);
        expect(path?.closed).toBe(false);
      }
    }
  });

  it.each(["circle", "ellipse"] as const)(
    "exports %s seeds as closed single-entity paths",
    (kind) => {
      const entity: FixtureResolvedSketchEntity =
        kind === "circle"
          ? { id: eid("b"), kind, construction: false, center: { x: 5, y: 5 }, radius: 5 }
          : {
              id: eid("b"),
              kind,
              construction: false,
              center: { x: 5, y: 5 },
              radiusX: 5,
              radiusY: 3,
            };
      const state = sketch([entity]);
      expect(strokePath(state, stroke).path).toMatchObject({ entityIds: ["b"], closed: true });
      const exported = exportSketchSvg(state);
      expect(exported.svg.match(/\bd="([^"]+)"/)?.[1]).toMatch(/Z$/);
      expect(exported.svg).not.toMatch(/<(circle|ellipse) /);
      expect(exported.svgObjectCount).toBe(1);
    },
  );

  it.each([false, true])("rounds stored corners on open/closed paths (closed=%s)", (closed) => {
    const state = sketch([
      line("a", [0, 0], [10, 0]),
      line("b", [10, 0], [10, 10]),
      ...(closed ? [line("c", [10, 10], [0, 10]), line("d", [0, 10], [0, 0])] : []),
    ]);
    const rounded = {
      ...state,
      points: state.points.map((point) =>
        point.x === 10 && point.y === 0 ? { ...point, corner: { radius: 2 } } : point,
      ),
    };
    const path = strokePath(rounded, stroke).path;
    expect(path?.d).toContain("A 2 2 0 0 1 10 2");
    expect(path?.d.endsWith("Z")).toBe(closed);
    expect(state.entities).toEqual(rounded.entities);
  });

  it.each(["round", "bevel", "miter"] as const)(
    "exports %s joins with paint and expanded bounds, without duplicate lines",
    (join) => {
      const state = sketch([line("b", [0, 0], [10, 0])]);
      const exported = exportSketchSvg({
        ...state,
        strokes: [{ ...stroke, cap: "square", join, paint: "#ff0000" }],
      });
      expect(exported.svg).toContain(
        'fill="none" stroke="#ff0000" stroke-width="4" stroke-linecap="square"',
      );
      expect(exported.svg.match(/stroke-linejoin="([^"]+)"/)?.[1] ?? "miter").toBe(join);
      expect(exported.svg).not.toContain("<line ");
      expect(exported.svgObjectCount).toBe(1);
      expect(exported.viewBox).toBe(join === "miter" ? "-8 -8 26 16" : "-2 -2 14 4");
    },
  );

  it("skips a vanished seed with an export diagnostic", () => {
    const state = sketch([line("a", [0, 0], [10, 0])]);
    expect(strokePath(state, stroke)).toEqual({
      path: null,
      diagnostics: [{ strokeId: "stroke", message: "Stroke stroke: seed b not found" }],
    });
    expect(exportSketchSvg(state).warnings).toContain("Stroke stroke: seed b not found");
    expect(exportSketchSvg(state).svg).toContain("<line");
  });

  it("ignores construction branches but respects hidden and partial export selections", () => {
    const state = sketch([
      line("a", [0, 0], [10, 0]),
      line("b", [10, 0], [20, 0]),
      { ...line("helper", [10, 0], [10, 10]), construction: true },
    ]);
    expect(strokePath(state, stroke).path?.entityIds).toEqual(["a", "b"]);
    expect(exportSketchSvg(state, { entityIds: [eid("b")] }).svg).not.toContain('stroke-width="4"');
    expect(exportSketchSvg(state, { entityIds: [eid("b")] }).svg).toContain(
      '<line x1="10" y1="0" x2="20" y2="0"',
    );
    const hidden = {
      ...state,
      entities: state.entities.map((entity) =>
        entity.id === "a" ? { ...entity, hidden: true } : entity,
      ),
    };
    expect(exportSketchSvg(hidden).svg).not.toContain('stroke-width="4"');
    expect(exportSketchSvg(hidden).svg).toContain('<line x1="10" y1="0" x2="20" y2="0"');
    expect(exportSketchSvg(hidden, { includeHidden: true }).svg).toContain('stroke-width="4"');
    expect(exportSketchSvg(hidden, { includeHidden: true }).svg).toContain('d="M0 0L10 0L20 0"');
  });

  it("defines separate fill and stroke gradients in drawing order", () => {
    const state = sketch([
      line("a", [0, 0], [10, 0]),
      line("b", [10, 0], [10, 10]),
      line("c", [10, 10], [0, 0]),
    ]);
    const paint = {
      type: "linear" as const,
      angle: 90,
      stops: [
        { offset: 0, color: "#ff0000" },
        { offset: 1, color: "#0000ff" },
      ],
    };
    const exported = exportSketchSvg({
      ...state,
      strokes: [{ ...stroke, paint }],
      regions: [
        {
          id: rid("region"),
          outerSeedEntityId: eid("b"),
          holeSeedEntityIds: [],
          fillRule: "evenodd",
          fill: paint,
        },
      ],
    });
    expect(exported.svg).toContain('<linearGradient id="fill-1"');
    expect(exported.svg).toContain('fill="none" stroke="url(#fill-2)"');
    expect(exported.svg).not.toContain("<line ");
  });
  it.each([false, true])(
    "gives a straight gradient stroke a nonzero user-space paint box (vertical=%s)",
    (vertical) => {
      // SVG objectBoundingBox gradients otherwise disappear on zero-width/height paths.
      const state = sketch([line("b", [0, 0], vertical ? [0, 10] : [10, 0])]);
      const exported = exportSketchSvg({
        ...state,
        strokes: [
          {
            ...stroke,
            paint: {
              type: "linear",
              angle: vertical ? 180 : 90,
              stops: [
                { offset: 0, color: "#ff0000" },
                { offset: 1, color: "#0000ff" },
              ],
            },
          },
        ],
      });
      expect(exported.svg).toContain('gradientUnits="userSpaceOnUse"');
      expect(exported.svg).toContain(
        vertical ? 'x1="0" y1="-2" x2="0" y2="12"' : 'x1="-2" y1="0" x2="12" y2="0"',
      );
      expect(exported.svg).toContain('stroke="url(#fill-1)"');
    },
  );
});
