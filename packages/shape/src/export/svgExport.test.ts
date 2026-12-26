import {
  entityId,
  constraintId,
  dimensionalConstraintId,
  dimensionId,
  pointId,
  regionId,
} from "../test/idHelpers";
import { describe, expect, it } from "vitest";
import type { MutableSketchState } from "../model/mutableSketch";
import type { SketchState } from "../model/sketch";
import { sketchFixture } from "../test/sketchFixture";
import { importSupportedSvg } from "./svgImport";
import { buildExportScene } from "./exportScene";
import {
  exportSketchPathData,
  exportSketchSvg,
  renderPathData,
  renderSvg,
  summarizeSketchExport,
} from "./svgExport";

function verboseSvg(state: SketchState, options: Parameters<typeof exportSketchSvg>[1] = {}) {
  return exportSketchSvg(state, { ...options, clean: false });
}

function exportState(): MutableSketchState {
  return sketchFixture({
    constraints: [
      {
        id: constraintId("c1"),
        type: "fixed",
        targets: [{ kind: "entity", entityId: entityId("line1") }],
      },
    ],
    dimensions: [{ id: dimensionId("d1"), constraintId: dimensionalConstraintId("c-dim") }],
    entities: [
      {
        id: entityId("line1"),
        kind: "line",
        start: { x: 0, y: 0 },
        end: { x: 10, y: 0 },
        construction: false,
      },
      {
        id: entityId("guide1"),
        kind: "line",
        start: { x: -100, y: -100 },
        end: { x: 100, y: 100 },
        construction: true,
      },
      {
        id: entityId("bezier1"),
        kind: "bezier",
        start: { x: 20, y: 0 },
        control1: { x: 20, y: 10 },
        control2: { x: 30, y: 10 },
        end: { x: 30, y: 0 },
        construction: false,
      },
      {
        id: entityId("hidden-circle"),
        kind: "circle",
        center: { x: 200, y: 200 },
        radius: 20,
        construction: false,
        hidden: true,
      },
    ],
  });
}

describe("SVG export", () => {
  it("renders SVG and path data from a prebuilt export scene", () => {
    const scene = buildExportScene(exportState(), { precision: 2 });

    expect(renderSvg(scene, "Scene render")).toContain("<title>Scene render</title>");
    expect(renderPathData(scene)).toContain("M 0 0 L 10 0");
  });

  it("exports clean SVG from visible non-construction geometry", () => {
    const result = verboseSvg(exportState(), {
      padding: 2,
      precision: 2,
      title: "Logo & mark",
    });

    expect(result.entityCount).toBe(2);
    expect(result.svg).toContain('viewBox="-2 -2 34 11.5"');
    expect(result.svg).toContain("<title>Logo &amp; mark</title>");
    expect(result.svg).toContain(
      '<line x1="0" y1="0" x2="10" y2="0" fill="none" stroke="currentColor"',
    );
    expect(result.svg).toContain('d="M 20 0 C 20 10 30 10 30 0"');
    expect(result.svg).not.toContain("-100");
    expect(result.svg).not.toContain('cx="200"');
    expect(result.svg).not.toContain('cy="200"');
    expect(result.svg).not.toContain("dimension");
    expect(result.svg).not.toContain("hit-target");
    expect(result.svg).not.toContain("constraint");
  });

  it("preserves an explicit artboard instead of tight-cropping logo placement", () => {
    const result = verboseSvg(exportState(), {
      artboard: { height: 512, width: 512, x: 0, y: 0 },
      precision: 3,
    });

    expect(result.viewBox).toBe("0 0 512 512");
    expect(result.svg).toContain('viewBox="0 0 512 512"');
    expect(result.bounds).toEqual({ maxX: 512, maxY: 512, minX: 0, minY: 0 });
  });

  it("can include construction geometry when explicitly requested", () => {
    const result = verboseSvg(exportState(), { includeConstruction: true });

    expect(result.entityCount).toBe(3);
    expect(result.svg).toContain('x1="-100"');
  });

  it("exports final artwork by default and includes source geometry only when requested", () => {
    const state: SketchState = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          id: entityId("source-line"),
          kind: "line",
          start: { x: -10, y: 0 },
          end: { x: -5, y: 0 },
          construction: false,
          exportRole: "source",
        },
        {
          id: entityId("final-line"),
          kind: "line",
          start: { x: 0, y: 0 },
          end: { x: 5, y: 0 },
          construction: false,
        },
      ],
    });

    const finalOnly = verboseSvg(state);
    expect(finalOnly.entityCount).toBe(1);
    expect(finalOnly.svg).not.toContain('x1="-10"');
    expect(finalOnly.svg).toContain('x2="5"');

    const withSource = verboseSvg(state, { includeSource: true });
    expect(withSource.entityCount).toBe(2);
    expect(withSource.svg).toContain('x1="-10"');
  });

  it("keeps entity export outline-only regardless of stroke appearance", () => {
    const state: SketchState = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          id: entityId("filled-circle"),
          kind: "circle",
          center: { x: 0, y: 0 },
          radius: 10,
          construction: false,
          appearance: { stroke: "none" },
        },
      ],
    });

    const result = verboseSvg(state);

    expect(result.svg).toContain(
      '<circle cx="0" cy="0" r="10" fill="none" stroke="none" stroke-width="1"',
    );
  });

  it("derives clean unique SVG ids from entity labels", () => {
    const state: SketchState = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: 10, y: 0 },
          id: entityId("line1"),
          kind: "line",
          label: "Primary Mark",
          start: { x: 0, y: 0 },
        },
        {
          center: { x: 20, y: 0 },
          construction: false,
          id: entityId("circle1"),
          kind: "circle",
          label: "Primary Mark",
          radius: 4,
        },
        {
          construction: false,
          control1: { x: 30, y: 10 },
          control2: { x: 40, y: 10 },
          end: { x: 40, y: 0 },
          id: entityId("bezier1"),
          kind: "bezier",
          start: { x: 30, y: 0 },
        },
      ],
    });

    const result = verboseSvg(state);

    expect(result.svg).toContain('<line id="primary-mark"');
    expect(result.svg).toContain('<circle id="primary-mark-2"');
    expect(result.svg).not.toContain('id="line1"');
    expect(result.svg).not.toContain('id="bezier1"');
  });

  it("normalizes Unicode labels, keeps duplicate ids unique, and ignores empty labels", () => {
    const state: SketchState = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: 10, y: 0 },
          id: entityId("line1"),
          kind: "line",
          label: " Élite № 1 ",
          start: { x: 0, y: 0 },
        },
        {
          center: { x: 20, y: 0 },
          construction: false,
          id: entityId("circle1"),
          kind: "circle",
          label: "Élite № 1",
          radius: 4,
        },
        {
          construction: false,
          end: { x: 40, y: 0 },
          id: entityId("line2"),
          kind: "line",
          label: "   ",
          start: { x: 30, y: 0 },
        },
      ],
    });

    const result = verboseSvg(state);

    expect(result.svg).toContain('<line id="elite-no-1"');
    expect(result.svg).toContain('<circle id="elite-no-1-2"');
    expect(result.svg).toContain('<line x1="30"');
    expect(result.svg).not.toContain('id=""');
    expect(result.svg).not.toContain('id="line2"');
  });

  it("does not infer durable Region intent from edge appearance", () => {
    const state: SketchState = sketchFixture({
      weldByCoordinate: true,
      constraints: [],
      dimensions: [],
      entities: [
        {
          id: entityId("l1"),
          kind: "line",
          label: "Outer Shape",
          start: { x: 0, y: 0 },
          end: { x: 40, y: 0 },
          construction: false,
          appearance: { stroke: "none" },
        },
        {
          id: entityId("l2"),
          kind: "line",
          start: { x: 40, y: 0 },
          end: { x: 30, y: 20 },
          construction: false,
          appearance: { stroke: "none" },
        },
        {
          id: entityId("l3"),
          kind: "line",
          start: { x: 30, y: 20 },
          end: { x: 0, y: 20 },
          construction: false,
          appearance: { stroke: "none" },
        },
        {
          id: entityId("l4"),
          kind: "line",
          start: { x: 0, y: 20 },
          end: { x: 0, y: 0 },
          construction: false,
          appearance: { stroke: "none" },
        },
      ],
    });

    const result = verboseSvg(state);

    expect(result.entityCount).toBe(4);
    expect(result.svg).not.toContain("<path");
    expect(result.svg.match(/<line/g)).toHaveLength(4);
    expect(exportSketchPathData(state)).toContain("M 0 0 L 40 0");
  });

  it("summarizes export readiness from canonical geometry", () => {
    const state = exportState();
    state.entities[0] = { ...state.entities[0], exportRole: "source" };

    const summary = summarizeSketchExport(state);

    expect(summary.entityCount).toBe(1);
    expect(summary.svgObjectCount).toBe(1);
    expect(summary.pathCount).toBe(1);
    expect(summary.roleCounts).toEqual({
      construction: 1,
      final: 1,
      hidden: 1,
      source: 1,
    });
    expect(summary.viewBox).toBe("20 0 10 7.5");
  });

  it("warns about geometry excluded from the requested export scope", () => {
    const state = exportState();
    state.entities[0] = { ...state.entities[0], exportRole: "source" };

    const finalOnly = summarizeSketchExport(state);
    expect(finalOnly.warnings).toEqual([
      "1 source geometry excluded.",
      "1 construction object excluded.",
      "1 hidden object excluded.",
    ]);

    const selectedOnly = summarizeSketchExport(state, { entityIds: [entityId("bezier1")] });
    expect(selectedOnly.warnings).toEqual([]);

    const withAllRoles = summarizeSketchExport(state, {
      includeConstruction: true,
      includeHidden: true,
      includeSource: true,
    });
    expect(withAllRoles.warnings).toEqual([]);
  });

  it("reports appearance-only closed loops as no painted SVG objects", () => {
    const state: SketchState = sketchFixture({
      weldByCoordinate: true,
      constraints: [],
      dimensions: [],
      entities: [
        {
          appearance: { stroke: "none" },
          construction: false,
          end: { x: 40, y: 0 },
          id: entityId("l1"),
          kind: "line",
          start: { x: 0, y: 0 },
        },
        {
          appearance: { stroke: "none" },
          construction: false,
          end: { x: 40, y: 20 },
          id: entityId("l2"),
          kind: "line",
          start: { x: 40, y: 0 },
        },
        {
          appearance: { stroke: "none" },
          construction: false,
          end: { x: 0, y: 20 },
          id: entityId("l3"),
          kind: "line",
          start: { x: 40, y: 20 },
        },
        {
          appearance: { stroke: "none" },
          construction: false,
          end: { x: 0, y: 0 },
          id: entityId("l4"),
          kind: "line",
          start: { x: 0, y: 20 },
        },
      ],
    });

    const summary = summarizeSketchExport(state);

    expect(summary.entityCount).toBe(4);
    expect(summary.svgObjectCount).toBe(0);
    expect(summary.pathCount).toBe(0);
  });

  it("exports circles, ellipses, and arcs as clean SVG primitives/path data", () => {
    const state: SketchState = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          id: entityId("circle1"),
          kind: "circle",
          center: { x: 5, y: 5 },
          radius: 3,
          construction: false,
        },
        {
          id: entityId("ellipse1"),
          kind: "ellipse",
          center: { x: -4, y: 8 },
          radiusX: 6,
          radiusY: 2,
          construction: false,
        },
        {
          id: entityId("arc1"),
          kind: "arc",
          center: { x: 10, y: 10 },
          radius: 4,
          startAngle: 0,
          endAngle: Math.PI / 2,
          construction: false,
        },
        {
          id: entityId("major-arc"),
          kind: "arc",
          center: { x: 0, y: 0 },
          radius: 5,
          startAngle: 0,
          endAngle: (Math.PI * 3) / 2,
          construction: false,
        },
      ],
    });
    const result = verboseSvg(state, { precision: 3 });

    expect(result.svg).toContain('<circle cx="5" cy="5" r="3"');
    expect(result.svg).toContain('<ellipse cx="-4" cy="8" rx="6" ry="2"');
    expect(result.svg).toContain('d="M 14 10 A 4 4 0 0 1 10 14"');
    expect(result.svg).toContain('d="M 5 0 A 5 5 0 1 1 0 -5"');

    const pathData = exportSketchPathData(state, { precision: 3 });
    expect(pathData).toContain("M 2 8 A 6 2 0 1 0 -10 8 A 6 2 0 1 0 2 8 Z");
  });

  it.each(["negative", "positive"] as const)(
    "exports %s Arc joins from canonical welded endpoints at rounding boundaries",
    (sweepDirection) => {
      const lineStart = pointId(`${sweepDirection}-line-start`);
      const firstJoint = pointId(`${sweepDirection}-first-joint`);
      const center = pointId(`${sweepDirection}-center`);
      const secondJoint = pointId(`${sweepDirection}-second-joint`);
      const control1 = pointId(`${sweepDirection}-control-1`);
      const control2 = pointId(`${sweepDirection}-control-2`);
      const bezierEnd = pointId(`${sweepDirection}-bezier-end`);
      const state: SketchState = {
        constraints: [],
        dimensions: [],
        entities: [
          {
            construction: false,
            endPointId: firstJoint,
            id: entityId(`${sweepDirection}-line`),
            kind: "line",
            startPointId: lineStart,
          },
          {
            centerPointId: center,
            construction: false,
            endPointId: secondJoint,
            id: entityId(`${sweepDirection}-arc`),
            kind: "arc",
            startPointId: firstJoint,
            sweepDirection,
          },
          {
            construction: false,
            control1PointId: control1,
            control2PointId: control2,
            endPointId: bezierEnd,
            id: entityId(`${sweepDirection}-bezier`),
            kind: "bezier",
            startPointId: secondJoint,
          },
        ],
        points: [
          { id: lineStart, x: -14, y: 0 },
          { id: firstJoint, x: -9.9995, y: 0 },
          { id: center, x: 0, y: 0 },
          { id: secondJoint, x: 0, y: sweepDirection === "positive" ? 9.9995 : -9.9995 },
          { id: control1, x: 1, y: sweepDirection === "positive" ? 9 : -9 },
          { id: control2, x: 2, y: sweepDirection === "positive" ? 8 : -8 },
          { id: bezierEnd, x: 3, y: sweepDirection === "positive" ? 7 : -7 },
        ],
        regions: [],
      };

      const paths = exportSketchPathData(state, { precision: 3 });
      const [linePath, arcPath, bezierPath] = paths.split("\n");
      expect(linePath?.split(" ").slice(-2)).toEqual(arcPath?.split(" ").slice(1, 3));
      expect(arcPath?.split(" ").slice(-2)).toEqual(bezierPath?.split(" ").slice(1, 3));
    },
  );

  it("exports clean path data using the same final-geometry filter", () => {
    const pathData = exportSketchPathData(exportState(), { precision: 2 });

    expect(pathData).toContain("M 0 0 L 10 0");
    expect(pathData).toContain("M 20 0 C 20 10 30 10 30 0");
    expect(pathData).not.toContain("-100");
    expect(pathData).not.toContain("200");
    expect(pathData).not.toContain("<svg");
  });

  it("can export only explicitly selected entity ids", () => {
    const svg = verboseSvg(exportState(), {
      entityIds: [entityId("bezier1")],
      precision: 2,
    });

    expect(svg.entityCount).toBe(1);
    expect(svg.svg).toContain('d="M 20 0 C 20 10 30 10 30 0"');
    expect(svg.svg).not.toContain("<line");
  });

  it("reports empty exports clearly", () => {
    const result = verboseSvg(sketchFixture({ constraints: [], dimensions: [], entities: [] }));

    expect(result.entityCount).toBe(0);
    expect(result.warnings).toEqual(["No exportable geometry."]);
    expect(result.svg).toContain('viewBox="0 0 1 1"');
  });

  it("excludes invalid geometry before SVG or path rendering", () => {
    const state: SketchState = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: Number.NaN, y: 10 },
          id: entityId("bad-line"),
          kind: "line",
          start: { x: 0, y: 0 },
        },
        {
          center: { x: 20, y: 0 },
          construction: false,
          id: entityId("bad-circle"),
          kind: "circle",
          radius: Number.POSITIVE_INFINITY,
        },
        {
          construction: false,
          end: { x: 40, y: 0 },
          id: entityId("good-line"),
          kind: "line",
          start: { x: 30, y: 0 },
        },
      ],
    });

    const result = verboseSvg(state);

    expect(result.entityCount).toBe(1);
    expect(result.warnings).toEqual(["2 invalid objects excluded."]);
    expect(result.svg).toContain('x1="30"');
    expect(result.svg).not.toMatch(/NaN|Infinity/);
    expect(exportSketchPathData(state)).not.toMatch(/NaN|Infinity/);
  });

  it("keeps zero and integer coordinates valid at low precision", () => {
    const result = verboseSvg(exportState(), { precision: 0 });

    expect(result.svg).toContain('viewBox="0 0 30 8"');
    expect(result.svg).toContain('x2="10"');
    expect(result.svg).toContain('d="M 20 0 C 20 10 30 10 30 0"');
  });
});

describe("delivered SVG cleanup", () => {
  function exported(body: string, side = 24) {
    const imported = importSupportedSvg(`<svg viewBox="0 0 ${side} ${side}">${body}</svg>`);
    if (!imported.ok) throw new Error(JSON.stringify(imported.losses));
    return exportSketchSvg(imported.sketch, {
      artboard: { x: 0, y: 0, width: side, height: side },
    });
  }

  it.each(['<path d="M0 0L10 10" fill="none" stroke="none"/>'])(
    "omits geometry that paints nothing: %s",
    (body) => {
      expect(exported(body).svg).not.toMatch(/<(?:path|line|circle)\b/);
    },
  );

  it("omits a region collapsed to zero area after an edit", () => {
    const state = sketchFixture({
      weldByCoordinate: true,
      entities: [
        {
          id: entityId("a"),
          kind: "line",
          construction: false,
          appearance: { stroke: "none" },
          start: { x: 0, y: 0 },
          end: { x: 10, y: 0 },
        },
        {
          id: entityId("b"),
          kind: "line",
          construction: false,
          appearance: { stroke: "none" },
          start: { x: 10, y: 0 },
          end: { x: 20, y: 0 },
        },
        {
          id: entityId("c"),
          kind: "line",
          construction: false,
          appearance: { stroke: "none" },
          start: { x: 20, y: 0 },
          end: { x: 0, y: 0 },
        },
      ],
      regions: [
        {
          id: regionId("collapsed"),
          fill: "#ff0000",
          fillRule: "evenodd",
          outerSeedEntityId: entityId("a"),
          holeSeedEntityIds: [],
        },
      ],
      constraints: [],
      dimensions: [],
    });
    expect(exportSketchSvg(state).svgObjectCount).toBe(0);
  });

  it.each(["none", "zero stroke width"])("omits an invisible entity with %s", (paint) => {
    const state = exportState();
    state.entities = [
      {
        ...state.entities[0]!,
        appearance: paint === "none" ? { stroke: "none" } : { strokeWidth: 0 },
      },
    ];
    expect(exportSketchSvg(state).svgObjectCount).toBe(0);
  });

  it.each([
    ["M0 0H20V20H0Z", false],
    ["M0 0H20V20H0Z M5 5H15V15H5Z", true],
  ])("keeps evenodd only for multiple contours: %s", (d, ring) => {
    const svg = exported(`<path d="${d}" fill="#000" fill-rule="evenodd"/>`).svg;
    expect(svg.includes('fill-rule="evenodd"')).toBe(ring);
    expect(svg).toContain('fill="#000000"');
    expect(svg).not.toMatch(/stroke|aria-hidden| id=/);
  });

  it.each([
    [["red", "red"], 1],
    [["red", "blue", "red"], 3],
  ] as const)("merges consecutive disjoint regions: %s", (paints, count) => {
    const svg = exported(
      paints
        .map((fill, i) => `<rect x="${i * 7}" y="0" width="5" height="5" fill="${fill}"/>`)
        .join(""),
    );
    expect(svg.svg.match(/<path\b/g)).toHaveLength(count);
    expect(svg.svgObjectCount).toBe(count);
  });

  it.each([
    '<circle cx="12" cy="12" r="5" fill="red"/>',
    '<path d="M17 12A5 5 0 0 1 7 12A5 5 0 0 1 17 12Z" fill="red"/>',
  ])("writes a full circle boundary as a circle: %s", (body) => {
    expect(exported(body).svg).toContain('<circle cx="12" cy="12" r="5" fill="#ff0000" />');
    expect(exported(body).pathCount).toBe(0);
  });

  it.each([
    [24, "M0.1235 0.1235"],
    [1000, "M0.12 0.12"],
  ])("scales precision to a %s-unit viewBox", (side, expected) => {
    expect(
      exported('<path d="M0.123456 0.123456L10 0L0 10Z" fill="red"/>', Number(side)).svg,
    ).toContain(expected);
  });

  it("writes only the requested root metadata and retains stroke rendering", () => {
    const imported = importSupportedSvg(
      '<svg><path d="M0 0L10 0" fill="none" stroke="red" stroke-width="1" stroke-linecap="butt" stroke-linejoin="miter"/></svg>',
    );
    if (!imported.ok) throw new Error(JSON.stringify(imported.losses));
    const svg = exportSketchSvg(imported.sketch, {
      title: "Mark & name",
      width: 24,
      height: 24,
    }).svg;
    expect(svg).toContain('width="24" height="24" role="img"');
    expect(svg).toContain("<title>Mark &amp; name</title>");
    expect(svg).toContain('fill="none" stroke="#ff0000"');
    expect(svg).not.toMatch(/stroke-width|stroke-linecap|stroke-linejoin|aria-/);
  });
});
