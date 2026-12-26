import { describe, expect, it } from "vitest";
import { Schema } from "effect";
import {
  createShapeDocument,
  cloneShapeDocument,
  serializeShapeDocument,
} from "../model/shapeDocument";
import { sketchFixture, type FixtureResolvedSketchEntity } from "../test/sketchFixture";
import {
  entityId,
  regionId,
  dimensionId,
  dimensionalConstraintId,
  pointId,
} from "../test/idHelpers";
import { unsafeBrandStrokeId as strokeId } from "../model/ids";
import { exportPresentationSvg } from "./presentationExport";
import { resolvePresentationStyle } from "./presentationStyle";
import { executeCommand } from "../commands/executeCommand";
import { applyCoreTransaction } from "../transactions/transactionApplier";
import {
  PresentationSchema,
  DimensionSheetSchema,
  type Presentation,
} from "../schema/shapeDocument";
import type { DimensionalSketchConstraint, PointConstraintTarget } from "../model/constraint";
import type { SketchDimension } from "../model/dimension";
import type { CoreCommand } from "../commands/commandHandler";

function square(size = 22) {
  return createShapeDocument(
    sketchFixture({
      constraints: [],
      dimensions: [],
      weldByCoordinate: true,
      entities: [
        {
          id: entityId("e1"),
          kind: "line",
          construction: false,
          start: { x: 0, y: 0 },
          end: { x: size, y: 0 },
        },
        {
          id: entityId("e2"),
          kind: "line",
          construction: false,
          start: { x: size, y: 0 },
          end: { x: size, y: size },
        },
        {
          id: entityId("e3"),
          kind: "line",
          construction: false,
          start: { x: size, y: size },
          end: { x: 0, y: size },
        },
        {
          id: entityId("e4"),
          kind: "line",
          construction: false,
          start: { x: 0, y: size },
          end: { x: 0, y: 0 },
        },
        {
          id: entityId("helper"),
          kind: "circle",
          construction: true,
          center: { x: size / 2, y: size / 2 },
          radius: size / 4,
        },
      ],
      regions: [
        {
          id: regionId("r1"),
          outerSeedEntityId: entityId("e1"),
          holeSeedEntityIds: [],
          fill: "#123456",
          fillRule: "evenodd",
        },
      ],
    }),
    {},
    "Square",
  );
}

describe("presentation sheets", () => {
  it.each([
    [
      "construction",
      "#f3f0ec",
      80,
      "none",
      "solid",
      "#d7262e",
      1.2,
      "solid",
      0.08,
      true,
      16,
      "sans",
      "tick",
      8,
      4,
      1,
      "value",
      "none",
    ],
    [
      "technical",
      "#ffffff",
      100,
      "title",
      "ghost",
      "#111111",
      0.8,
      "dashed",
      0.05,
      true,
      14,
      "mono",
      "arrow",
      10,
      4,
      0,
      "nameValue",
      "radius",
    ],
    [
      "minimal",
      "#f6f6f6",
      90,
      "none",
      "solid",
      "#9a9a9a",
      1,
      "dashed",
      0.12,
      false,
      15,
      "sans",
      "tick",
      7,
      5,
      0,
      "value",
      "none",
    ],
    [
      "night",
      "#2b2b2d",
      90,
      "none",
      "solid",
      "#8d8d8f",
      1,
      "solid",
      0.1,
      false,
      15,
      "sans",
      "dot",
      5,
      4,
      0,
      "value",
      "ratio",
    ],
  ])("resolves %s without mixing preset defaults", (...expected) => {
    const preset = Schema.decodeUnknownSync(PresentationSchema)({ preset: expected[0] });
    const s = resolvePresentationStyle(preset);
    expect([
      s.preset,
      s.sheet.background,
      s.sheet.margin,
      s.sheet.frame.kind,
      s.mark.mode,
      s.guides.color,
      s.guides.width,
      s.guides.dash,
      s.guides.overshoot,
      s.guides.centers,
      s.dimensions.textSize,
      s.dimensions.font,
      s.dimensions.terminator,
      s.dimensions.terminatorSize,
      s.dimensions.extensionGap,
      s.dimensions.precision,
      s.dimensions.label,
      s.circleLabels,
    ]).toEqual(expected);
    expect(s.dimensions.extensionOvershoot).toBe(6);
    expect(s.dimensions.unit).toBe("");
  });

  it("leaves out a size that reads 0 at the sheet's precision", () => {
    const document = square(100);
    const constraintId = dimensionalConstraintId("tiny");
    const [first] = document.sketch.points;
    const svg = exportPresentationSvg({
      ...document,
      presentation: { preset: "construction" },
      sketch: {
        ...document.sketch,
        points: [
          ...document.sketch.points,
          { id: pointId("near"), x: first!.x + 0.0002, y: first!.y + 50 },
        ],
        constraints: [
          {
            id: constraintId,
            mode: "reference",
            targets: [
              { kind: "point", pointId: first!.id },
              { kind: "point", pointId: pointId("near") },
            ],
            type: "horizontalDistance",
          },
        ],
        dimensions: [{ id: dimensionId("tiny"), constraintId }],
      },
    }).svg;
    expect(svg).not.toContain('data-dimension-id="tiny"');
  });

  it("draws the guides over the mark, so the construction shows on a solid mark", () => {
    const svg = exportPresentationSvg(square()).svg;
    expect(svg.indexOf('<g class="guides"')).toBeGreaterThan(svg.indexOf('<g class="mark"'));
  });

  it("merges nested overrides, including zero and false", () => {
    expect(resolvePresentationStyle()).toEqual(
      resolvePresentationStyle({ preset: "construction" }),
    );
    const s = resolvePresentationStyle({
      preset: "technical",
      sheet: { margin: 0, frame: { kind: "border", title: "Test" } },
      mark: { ghostOpacity: 0 },
      guides: { centers: false },
      dimensions: { precision: 6, unit: "mm" },
      circleLabels: "none",
    });
    expect(s.sheet.frame).toEqual({
      kind: "border",
      title: "Test",
      subtitle: "",
      author: "",
      date: "",
    });
    expect(s.sheet.margin).toBe(0);
    expect(s.mark.ghostOpacity).toBe(0);
    expect(s.guides.centers).toBe(false);
    expect(s.dimensions.precision).toBe(6);
    expect(s.dimensions.unit).toBe("mm");
    expect(s.guides.color).toBe("#111111");
  });

  it.each([22, 900])("normalizes a %s-unit mark to 1000 sheet units deterministically", (size) => {
    const document = square(size);
    const before = serializeShapeDocument(document);
    const result = exportPresentationSvg(document);
    expect(result).toEqual(exportPresentationSvg(document));
    expect(result.svg).toContain('viewBox="-83.2 -83.2 1166.4 1166.4"');
    expect(result.svg).toContain("1000");
    expect(result.svg).toContain('class="guides"');
    expect(result.svg).toContain("M 750 500 A 250 250");
    expect(result.warnings).toEqual([]);
    expect(serializeShapeDocument(document)).toBe(before);
  });

  it.each([
    [true, '<line x1="-80" y1="500" x2="1080" y2="500" />'],
    [false, '<path d="M 227.273 500 L 272.727 500" />'],
  ])(
    "draws a short construction line with infinite=%s at its intended extent",
    (infinite, expected) => {
      const document = square();
      const helper = sketchFixture({
        constraints: [],
        dimensions: [],
        entities: [
          {
            id: entityId("guide"),
            kind: "line",
            ...(infinite ? { infinite: true as const } : {}),
            construction: true,
            start: { x: 5, y: 11 },
            end: { x: 6, y: 11 },
          },
        ],
      });
      const { svg } = exportPresentationSvg({
        ...document,
        sketch: {
          ...document.sketch,
          entities: [...document.sketch.entities, ...helper.entities],
          points: [...document.sketch.points, ...helper.points],
        },
      });
      expect(svg).toContain(expected);
    },
  );

  it.each(["ghost", "outline"] as const)("renders %s mark appearance", (mode) => {
    const document = {
      ...square(),
      presentation: { preset: "technical", mark: { mode } } satisfies Presentation,
    };
    const { svg } = exportPresentationSvg(document);
    expect(svg).toContain('stroke="#111111" stroke-width="1.5"');
    if (mode === "ghost") expect(svg).toContain('fill-opacity="0.18"');
    else {
      expect(svg).toContain('fill="none"');
      expect(svg).not.toContain('fill="#123456"');
    }
  });

  it("turns a gradient white at night, while preserving normal gradient rendering", () => {
    const before = square();
    const fill = {
      type: "linear" as const,
      angle: 90,
      stops: [
        { color: "#ff0000", offset: 0 },
        { color: "#0000ff", offset: 1 },
      ],
    };
    const document = {
      ...before,
      sketch: {
        ...before.sketch,
        regions: before.sketch.regions.map((region) => ({ ...region, fill })),
      },
    };
    expect(exportPresentationSvg(document).svg).toContain("<linearGradient");
    const { svg } = exportPresentationSvg({ ...document, presentation: { preset: "night" } });
    expect(svg).not.toContain("linearGradient");
    expect(svg).toContain('fill="#ffffff"');
  });

  it("skips hidden guides and warns once for unowned open edges", () => {
    const document = square();
    const { svg, warnings } = exportPresentationSvg({
      ...document,
      sketch: {
        ...document.sketch,
        regions: [],
        entities: document.sketch.entities.map((entity) =>
          entity.id === "helper" ? { ...entity, hidden: true } : entity,
        ),
      },
    });
    expect(svg).not.toContain("A 250 250");
    expect(warnings).toEqual(["4 open edges drawn as lines"]);
  });

  it("draws title metadata with XML escaping in the added 90-unit band", () => {
    const { svg } = exportPresentationSvg({
      ...square(),
      presentation: {
        preset: "technical",
        sheet: {
          frame: { kind: "title", title: "A&B", subtitle: "<test>", author: "Maker", date: "2026" },
        },
      },
    });
    expect(svg).toContain('viewBox="-104 -104 1261.4 1351.4"');
    expect(svg).toContain("A&amp;B");
    expect(svg).toContain("&lt;test&gt;");
    expect(svg).toContain('text-anchor="end"');
  });

  it.each([
    { preset: "construction", sheet: { margin: -1 } },
    { preset: "night", mark: { ghostOpacity: 1.1 } },
    { preset: "minimal", guides: { width: 0 } },
    { preset: "technical", dimensions: { precision: 7 } },
    { preset: "technical", dimensions: { unit: "123456789" } },
    { preset: "technical", sheet: { frame: { kind: "title", title: "x".repeat(81) } } },
    { preset: "night", sheet: { background: "red" } },
  ])("rejects invalid sheet style %j at the boundary", (input) => {
    expect(Schema.is(PresentationSchema)(input)).toBe(false);
  });
  it("rejects non-finite dimension offsets", () => {
    expect(Schema.is(DimensionSheetSchema)({ offset: Infinity })).toBe(false);
  });

  it("keeps sheet clipping distinct from a region named sheet-clip", () => {
    const document = square();
    const { svg } = exportPresentationSvg({
      ...document,
      sketch: {
        ...document.sketch,
        regions: document.sketch.regions.map((region) => ({
          ...region,
          id: regionId("sheet-clip"),
        })),
      },
    });
    expect(svg).toContain('<clipPath id="sheet-clip-clip">');
    expect(svg).toContain('clip-path="url(#sheet-clip-clip)"');
    expect(svg).toContain('<path id="sheet-clip"');
  });

  it("fits a rounded diamond to its rendered bounds instead of its removed sharp tips", () => {
    const base = square(20);
    const points = base.sketch.points.map((point) => ({
      ...point,
      x: (point.x - point.y) / 2,
      y: (point.x + point.y) / 2 - 10,
      corner: { radius: 2 },
    }));
    const { svg } = exportPresentationSvg({
      ...base,
      presentation: { preset: "construction", guides: { handles: false, outlines: false } },
      sketch: {
        ...base.sketch,
        points,
        entities: base.sketch.entities.filter((entity) => !entity.construction),
      },
    });
    expect(svg).toContain('viewBox="-580 -580 1160 1160"');
    expect(svg).toContain("A 109.033 109.033");
  });

  it("preserves region holes and fills independently of guide and open-edge bounds", () => {
    const initial = square();
    const hole = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          id: entityId("hole"),
          kind: "circle",
          construction: false,
          center: { x: 11, y: 11 },
          radius: 2,
        },
      ],
    });
    const document = {
      ...initial,
      sketch: {
        ...initial.sketch,
        entities: [...initial.sketch.entities, ...hole.entities],
        points: [...initial.sketch.points, ...hole.points],
        regions: initial.sketch.regions.map((region) => ({
          ...region,
          holeSeedEntityIds: [entityId("hole")],
        })),
      },
    };
    const { svg, warnings } = exportPresentationSvg(document);
    expect(svg).toContain('fill-rule="evenodd"');
    expect(svg).toContain("90.909 90.909");
    expect(svg).toContain('fill="#123456"');
    expect(warnings).toEqual([]);
  });

  it.each([
    ["solid", ""],
    ["dashed", 'stroke-dasharray="12 8"'],
    ["dotted", 'stroke-dasharray="0 6"'],
  ] as const)("draws %s guides with sheet-unit dash lengths", (dash, expected) => {
    const { svg } = exportPresentationSvg({
      ...square(),
      presentation: { preset: "construction", guides: { width: 2, dash, centers: false } },
    });
    const guides = svg.match(/<g class="guides"[\s\S]*?<\/g>/)?.[0];
    if (expected) expect(guides).toContain(expected);
    else expect(guides).not.toContain("stroke-dasharray");
    expect(guides).toContain('stroke-width="2"');
    expect(guides).not.toContain("M 497 500");
  });

  it("renders construction arcs, ellipses, and beziers in sheet units", () => {
    const document = square();
    const entities: FixtureResolvedSketchEntity[] = [
      {
        id: entityId("arc"),
        kind: "arc",
        construction: true,
        center: { x: 11, y: 11 },
        radius: 3,
        startAngle: 0,
        endAngle: Math.PI / 2,
      },
      {
        id: entityId("ellipse"),
        kind: "ellipse",
        construction: true,
        center: { x: 11, y: 11 },
        radiusX: 2,
        radiusY: 3,
      },
      {
        id: entityId("bezier"),
        kind: "bezier",
        construction: true,
        start: { x: 0, y: 0 },
        control1: { x: 0, y: 22 },
        control2: { x: 22, y: 22 },
        end: { x: 22, y: 0 },
      },
    ];
    const guides = sketchFixture({ constraints: [], dimensions: [], entities });
    const { svg } = exportPresentationSvg({
      ...document,
      sketch: {
        ...document.sketch,
        points: [...document.sketch.points, ...guides.points],
        entities: [...document.sketch.entities, ...guides.entities],
      },
    });
    expect(svg).toContain("M 636.364 500 A 136.364 136.364 0 0 1 500 636.364");
    expect(svg).toContain("M 590.909 500 A 90.909 136.364");
    expect(svg).toContain("M 0 0 C 0 1000 1000 1000 1000 0");
  });

  it("uses export precision for sheet coordinates and stroke sizes", () => {
    const document = square();
    const { svg } = exportPresentationSvg({
      ...document,
      exportSettings: { ...document.exportSettings, precision: 2 },
      presentation: { preset: "construction", guides: { width: 1.2345 } },
    });
    expect(svg).toContain('stroke-width="1.23"');
    expect(svg).not.toContain("1.2345");
  });

  it("undo restores optional presentation and dimension sheet fields exactly", () => {
    const initial = square();
    const constraintId = dimensionalConstraintId("radius");
    let document = createShapeDocument({
      ...initial.sketch,
      constraints: [
        {
          id: constraintId,
          type: "radius",
          mode: "reference",
          targets: [{ kind: "entity", entityId: entityId("helper") }],
        },
      ],
      dimensions: [{ id: dimensionId("d1"), constraintId }],
    });
    const commands: CoreCommand[] = [
      {
        type: "setPresentation",
        payload: { presentation: { preset: "technical", sheet: { margin: 50 } } },
      },
      { type: "setPresentation", payload: { presentation: { preset: "minimal" } } },
      { type: "setPresentation", payload: { presentation: null } },
      {
        type: "setDimensionSheet",
        payload: { dimensionId: dimensionId("d1"), offset: -25, hidden: true },
      },
      { type: "setDimensionSheet", payload: { dimensionId: dimensionId("d1"), offset: null } },
      { type: "setDimensionSheet", payload: { dimensionId: dimensionId("d1"), hidden: false } },
    ];
    for (const [i, command] of commands.entries()) {
      const before = serializeShapeDocument(document);
      const result = executeCommand(document, command, {
        commandId: `sheet-${i}`,
        idSerialInitial: 100,
      });
      expect(result.status).toBe("committed");
      if (result.status !== "committed") throw new Error(result.message);
      expect(
        serializeShapeDocument(applyCoreTransaction(result.after, result.transaction, "undo")),
      ).toBe(before);
      expect(cloneShapeDocument(result.after)).toEqual(result.after);
      document = result.after;
    }
    expect(document.sketch.dimensions[0].sheet).toEqual({ hidden: false });
    expect(document).not.toHaveProperty("presentation");
  });
});

function dimensionedSquare(
  options: {
    type?: "distance" | "horizontalDistance" | "verticalDistance";
    reference?: boolean;
    sheet?: SketchDimension["sheet"];
    name?: string;
    expression?: string;
  } = {},
) {
  const document = square(100);
  const edge = document.sketch.entities[0];
  if (edge.kind !== "line") throw new Error("Expected a line");
  const constraintId = dimensionalConstraintId("width-constraint");
  const targets: [PointConstraintTarget, PointConstraintTarget] = [
    { kind: "point", pointId: edge.startPointId },
    { kind: "point", pointId: edge.endPointId },
  ];
  const constraint: DimensionalSketchConstraint = options.reference
    ? { id: constraintId, type: options.type ?? "horizontalDistance", mode: "reference", targets }
    : {
        id: constraintId,
        type: options.type ?? "horizontalDistance",
        mode: "driving",
        targets,
        value: 123,
      };
  return {
    ...document,
    sketch: {
      ...document.sketch,
      constraints: [constraint],
      dimensions: [
        {
          id: dimensionId("width"),
          constraintId,
          ...(options.sheet !== undefined ? { sheet: options.sheet } : {}),
          ...(options.name !== undefined ? { name: options.name } : {}),
          ...(options.expression !== undefined ? { expression: options.expression } : {}),
        },
      ],
    },
  };
}

const dimensionGroup = (svg: string) => svg.match(/<g class="dimension"[\s\S]*?<\/g>/)?.[0] ?? "";

describe("presentation dimensions and circle labels", () => {
  // Wrong behavior: scaling the placement offset, reversing its side, or drawing extensions into the points.
  it.each([
    [undefined, -40, -4, -46],
    [-40, 40, 4, 46],
  ])(
    "places horizontal dimensions with offset %s in sheet units",
    (offset, lineY, gapY, overshootY) => {
      const document = dimensionedSquare({ sheet: offset === undefined ? undefined : { offset } });
      const group = dimensionGroup(exportPresentationSvg(document).svg);
      expect(group).toContain(
        `<line class="dimension-line" x1="0" y1="${lineY}" x2="1000" y2="${lineY}" />`,
      );
      expect(group).toContain(
        `<line class="extension-line" x1="0" y1="${gapY}" x2="0" y2="${overshootY}" />`,
      );
      expect(group).toContain(
        `<line class="extension-line" x1="1000" y1="${gapY}" x2="1000" y2="${overshootY}" />`,
      );
    },
  );

  // Wrong behavior: drawing every style as an arrow or filling an open arrow.
  it.each([
    ["arrow", '<path class="terminator"', 'Z" fill="#d7262e" stroke="none"'],
    ["openArrow", '<path class="terminator"', 'L 8 -37.2" />'],
    ["tick", '<line class="terminator"', 'x1="3.394" y1="-36.606"'],
    ["dot", '<circle class="terminator"', 'r="4" fill="#d7262e"'],
    ["none", "", ""],
  ] as const)("draws %s terminators", (terminator, element, detail) => {
    const group = dimensionGroup(
      exportPresentationSvg({
        ...dimensionedSquare({ sheet: { offset: 40 } }),
        presentation: { preset: "construction", dimensions: { terminator } },
      }).svg,
    );
    if (terminator === "none") expect(group).not.toContain('class="terminator"');
    else {
      expect(group.split(element)).toHaveLength(3);
      expect(group).toContain(detail);
    }
  });

  // Wrong behavior: ignoring the selected label source, or losing unit/precision formatting.
  it.each([
    ["value", "width", "2 * base", "123.00 mm"],
    ["name", "width", "2 * base", "width"],
    ["nameValue", "width", "2 * base", "width = 123.00 mm"],
    ["formula", "width", "2 * base", "2 * base"],
    ["name", undefined, undefined, "123.00 mm"],
    ["nameValue", undefined, undefined, "123.00 mm"],
    ["formula", undefined, undefined, "123.00 mm"],
  ] as const)("uses %s label with name %s", (label, name, expression, expected) => {
    const group = dimensionGroup(
      exportPresentationSvg({
        ...dimensionedSquare({ name, expression }),
        presentation: { preset: "technical", dimensions: { label, precision: 2, unit: "mm" } },
      }).svg,
    );
    expect(group).toContain(`>${expected}</text>`);
    expect(group).toContain('font-family="ui-monospace, Menlo, monospace"');
  });

  it("omits sheet-hidden dimensions without mutating the source", () => {
    const document = dimensionedSquare({ reference: true, sheet: { hidden: true } });
    const before = serializeShapeDocument(document);
    expect(exportPresentationSvg(document).svg).not.toContain('data-dimension-id="width"');
    expect(serializeShapeDocument(document)).toBe(before);
  });

  it.each([
    [false, "123.0"],
    [true, "100.0"],
  ])("uses the correct value for reference=%s", (reference, value) => {
    expect(dimensionGroup(exportPresentationSvg(dimensionedSquare({ reference })).svg)).toContain(
      `>${value}</text>`,
    );
  });

  it("knocks out lines using the resolved sheet background", () => {
    const group = dimensionGroup(
      exportPresentationSvg({
        ...dimensionedSquare(),
        presentation: { preset: "construction", sheet: { background: "#abcdef" } },
      }).svg,
    );
    expect(group).toContain('paint-order="stroke" stroke="#abcdef" stroke-width="8"');
    // Centred text sits clear of the line: half its height plus a gap beyond it.
    expect(group).toContain('y="-53.6"');
    expect(group).toContain('dominant-baseline="central"');
    expect(group).toContain('font-family="Inter, Helvetica, Arial, sans-serif"');
  });

  it.each([
    ["ratio", ["1", "2", "3", "5", "8"]],
    ["radius", ["R 5", "R 10", "R 15", "R 25", "R 40"]],
    ["none", []],
  ] as const)("draws %s circle labels", (circleLabels, expected) => {
    const sketch = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [5, 10, 15, 25, 40].map((radius, i) => ({
        id: entityId(`circle-${i}`),
        kind: "circle",
        construction: true,
        center: { x: 0, y: 0 },
        radius,
      })),
    });
    const svg = exportPresentationSvg({
      ...createShapeDocument(sketch),
      presentation: { preset: "technical", circleLabels },
    }).svg;
    const labels = svg.match(/<g class="labels">([\s\S]*?)<\/g>/)?.[1] ?? "";
    expect([...labels.matchAll(/>([^<]+)<\/text>/g)].map((match) => match[1])).toEqual(expected);
  });

  it("makes room for nearby circle and arc labels while keeping the largest at its centre", () => {
    const document = createShapeDocument(
      sketchFixture({
        constraints: [],
        dimensions: [],
        entities: [
          {
            id: entityId("small"),
            kind: "circle",
            construction: true,
            center: { x: 0.5, y: 0 },
            radius: 4,
          },
          {
            id: entityId("medium"),
            kind: "arc",
            construction: true,
            center: { x: 1, y: 0 },
            radius: 16,
            startAngle: 0,
            endAngle: Math.PI,
          },
          {
            id: entityId("large"),
            kind: "circle",
            construction: true,
            center: { x: 0, y: 0 },
            radius: 40,
          },
        ],
      }),
    );
    const svg = exportPresentationSvg({
      ...document,
      presentation: { preset: "technical", circleLabels: "radius" },
    }).svg;
    const labels = svg.match(/<g class="labels">([\s\S]*?)<\/g>/)?.[1] ?? "";
    const boxes = [
      ...labels.matchAll(
        /<text x="([^"]+)" y="([^"]+)"[^>]*font-size="([^"]+)"[^>]*>([^<]+)<\/text>/g,
      ),
    ].map((match) => ({
      x: Number(match[1]),
      y: Number(match[2]),
      size: Number(match[3]),
      value: match[4]!,
    }));
    expect(boxes).toHaveLength(3);
    expect(boxes.find((box) => box.value === "R 40")).toMatchObject({ x: 0, y: 0 });
    for (const [index, box] of boxes.entries()) {
      for (const other of boxes.slice(index + 1)) {
        const horizontalGap =
          Math.abs(box.x - other.x) -
          (box.value.length * 0.6 * box.size + other.value.length * 0.6 * other.size) / 2;
        const verticalGap = Math.abs(box.y - other.y) - (box.size + other.size) / 2;
        expect(Math.max(horizontalGap, verticalGap)).toBeGreaterThan(0.15 * box.size);
      }
    }
  });

  // Catches drawn circles losing labels, measuring normalized radii, or requiring a filled centre.
  it.each([
    ["ratio", ["1", "1"]],
    ["radius", ["R 60", "R 60"]],
  ] as const)("labels two drawn circles with %s", (circleLabels, expected) => {
    const document = createShapeDocument(
      sketchFixture({
        constraints: [],
        dimensions: [],
        entities: [0, 80].map((x, i) => ({
          id: entityId(`circle-${i}`),
          kind: "circle",
          construction: false,
          center: { x, y: 0 },
          radius: 60,
        })),
        regions: [],
      }),
    );
    const svg = exportPresentationSvg({
      ...document,
      presentation: { preset: "minimal", circleLabels },
    }).svg;
    const labels = svg.match(/<g class="labels">([\s\S]*?)<\/g>/)?.[1] ?? "";
    expect([...labels.matchAll(/>([^<]+)<\/text>/g)].map((match) => match[1])).toEqual(expected);
    expect([...labels.matchAll(/<text x="([^"]+)" y="([^"]+)"/g)].map((m) => [m[1], m[2]])).toEqual(
      [
        ["0", "0"],
        ["400", "0"],
      ],
    );
    expect(labels).toContain('paint-order="stroke" stroke="#f6f6f6"');
    if (circleLabels === "radius") expect(svg).toContain('viewBox="-390 -390 1180 780"');
  });

  // Catches treating a full-circle arc as open, omitting partial arc labels, or repeating radius labels.
  it("labels drawn full-circle arcs and keeps radius dimension suppression", () => {
    const document = createShapeDocument(
      sketchFixture({
        constraints: [],
        dimensions: [],
        regions: [],
        entities: [
          {
            id: entityId("full"),
            kind: "arc",
            construction: false,
            center: { x: 0, y: 0 },
            radius: 60,
            startAngle: 0,
            endAngle: Math.PI * 2,
          },
          {
            id: entityId("partial"),
            kind: "arc",
            construction: false,
            center: { x: 0, y: 0 },
            radius: 30,
            startAngle: 0,
            endAngle: Math.PI,
          },
        ],
      }),
    );
    const outlined = exportPresentationSvg({
      ...document,
      presentation: { preset: "minimal", sheet: { margin: 0 }, guides: { outlines: true } },
    }).svg;
    expect(outlined).toContain(
      'data-entity-id="full" d="M 666.667 0 A 666.667 666.667 0 1 0 -666.667 0 A 666.667 666.667 0 1 0 666.667 0 Z"',
    );
    expect(outlined).toContain('viewBox="-667.167 -667.167 1334.333 1334.333"');
    // Catches a full-turn arc drawn as one arc back to its own start, which draws nothing,
    // and plain outlines left out of the sheet's scale.
    expect(outlined).toContain(
      '<g class="mark"><path d="M 666.667 0 A 666.667 666.667 0 0 1 -666.667 0 A 666.667 666.667 0 0 1 666.667 0"',
    );
    const constraintId = dimensionalConstraintId("full-radius");
    const named = {
      ...document,
      sketch: {
        ...document.sketch,
        constraints: [
          {
            id: constraintId,
            type: "radius",
            mode: "reference",
            targets: [{ kind: "entity", entityId: entityId("full") }],
          },
        ],
        dimensions: [{ id: dimensionId("full-radius"), constraintId, name: "outer" }],
      },
    } satisfies ReturnType<typeof createShapeDocument>;
    const labels = (svg: string) => svg.match(/<g class="labels">([\s\S]*?)<\/g>/)?.[1] ?? "";
    expect(
      labels(
        exportPresentationSvg({
          ...document,
          presentation: { preset: "minimal", circleLabels: "radius" },
        }).svg,
      ),
    ).toContain(">R 60</text>");
    expect(
      labels(
        exportPresentationSvg({
          ...document,
          presentation: { preset: "minimal", circleLabels: "radius" },
        }).svg,
      ),
    ).toContain(">R 30</text>");
    expect(
      labels(
        exportPresentationSvg({
          ...named,
          presentation: { preset: "minimal", circleLabels: "name" },
        }).svg,
      ),
    ).toContain(">outer</text>");
    expect(
      labels(
        exportPresentationSvg({
          ...named,
          presentation: { preset: "minimal", circleLabels: "radius" },
        }).svg,
      ),
    ).toContain(">R 30</text>");
    expect(
      labels(
        exportPresentationSvg({
          ...named,
          presentation: { preset: "minimal", circleLabels: "radius" },
        }).svg,
      ),
    ).not.toContain(">R 60</text>");
  });

  // Catches missing crossing outlines, filling them, ignoring false, or clipping guide weight.
  it.each([true, false])(
    "draws both circle outlines above the mark only when enabled (%s)",
    (outlines) => {
      const document = createShapeDocument(
        sketchFixture({
          constraints: [],
          dimensions: [],
          entities: [0, 80].map((x, i) => ({
            id: entityId(`circle-${i}`),
            kind: "circle",
            construction: false,
            center: { x, y: 0 },
            radius: 60,
          })),
          regions: [
            {
              id: regionId("ink"),
              outerSeedEntityId: entityId("circle-0"),
              holeSeedEntityIds: [],
              fill: "#123456",
              fillRule: "evenodd",
            },
          ],
        }),
      );
      const svg = exportPresentationSvg({
        ...document,
        presentation: {
          preset: "minimal",
          sheet: { margin: 0 },
          guides: { outlines, width: 20, color: "#abcdef", dash: "dashed" },
        },
      }).svg;
      const guides = svg.match(/<g class="guides"[^>]*>([\s\S]*?)<\/g>/)?.[1] ?? "";
      expect(guides.match(/class="entity-outline"/g) ?? []).toHaveLength(outlines ? 2 : 0);
      if (outlines) {
        expect(guides).toContain('data-entity-id="circle-0"');
        expect(guides).toContain('data-entity-id="circle-1"');
        expect(svg).toContain(
          'fill="none" stroke="#abcdef" stroke-width="20" stroke-linecap="round" stroke-dasharray="120 80"',
        );
        expect(svg.indexOf('<g class="guides"')).toBeGreaterThan(svg.indexOf('<g class="mark"'));
        expect(svg).toContain('viewBox="-310 -310 1020 620"');
      }
    },
  );

  it("names circular guides from radial dimensions and skips small and hidden circles", () => {
    const document = square(100);
    const sketch = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          id: entityId("tiny"),
          kind: "circle",
          construction: true,
          center: { x: 50, y: 50 },
          radius: 1,
        },
        {
          id: entityId("hidden"),
          kind: "circle",
          construction: true,
          hidden: true,
          center: { x: 50, y: 50 },
          radius: 20,
        },
      ],
    });
    const constraintId = dimensionalConstraintId("radius-constraint");
    const result = exportPresentationSvg({
      ...document,
      presentation: { preset: "technical", circleLabels: "name" },
      sketch: {
        ...document.sketch,
        points: [...document.sketch.points, ...sketch.points],
        entities: [...document.sketch.entities, ...sketch.entities],
        constraints: [
          {
            id: constraintId,
            type: "diameter",
            mode: "reference",
            targets: [{ kind: "entity", entityId: entityId("helper") }],
          },
        ],
        dimensions: [{ id: dimensionId("radius"), constraintId, name: "helperSize" }],
      },
    });
    const labels = result.svg.match(/<g class="labels">([\s\S]*?)<\/g>/)?.[1] ?? "";
    expect([...labels.matchAll(/>([^<]+)<\/text>/g)].map((match) => match[1])).toEqual([
      "helperSize",
    ]);
    const radiusSvg = exportPresentationSvg({
      ...document,
      presentation: { preset: "technical", circleLabels: "radius" },
      sketch: {
        ...document.sketch,
        points: [...document.sketch.points, ...sketch.points],
        entities: [...document.sketch.entities, ...sketch.entities],
      },
    }).svg;
    expect(radiusSvg).not.toContain(">R 1</text>");
    expect(radiusSvg).not.toContain(">R 20</text>");
  });

  it.each([
    ["radius", "R 25.0", 1],
    ["diameter", "⌀ 50.0", 2],
  ] as const)(
    "draws a %s leader on a circle, and no second radius label",
    (type, expected, count) => {
      const document = square(100);
      const constraintId = dimensionalConstraintId("radial");
      const svg = exportPresentationSvg({
        ...document,
        presentation: { preset: "construction", circleLabels: "radius" },
        sketch: {
          ...document.sketch,
          constraints: [
            {
              id: constraintId,
              type,
              mode: "reference",
              targets: [{ kind: "entity", entityId: entityId("helper") }],
            },
          ],
          dimensions: [{ id: dimensionId("radial"), constraintId }],
        },
      }).svg;
      const group = dimensionGroup(svg);
      expect(svg.match(/<g class="labels">([\s\S]*?)<\/g>/)?.[1]).toBe("");
      expect(group).toContain(`>${expected}</text>`);
      expect(group).toContain('x2="676.777" y2="323.223"');
      expect(group.match(/class="terminator"/g)).toHaveLength(count);
    },
  );

  it.each([
    [false, "A 60 60 0 0 1 0 60", []],
    [true, "", ["Dimension angle: parallel lines have no angle intersection"]],
  ])("draws an angle arc or warns for parallel=%s", (parallel, arc, warnings) => {
    const sketch = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          id: entityId("a"),
          kind: "line",
          construction: true,
          start: { x: 0, y: 0 },
          end: { x: 100, y: 0 },
        },
        {
          id: entityId("b"),
          kind: "line",
          construction: true,
          start: { x: 0, y: parallel ? 20 : 0 },
          end: { x: parallel ? 100 : 0, y: 100 },
        },
      ],
    });
    // Make the second line actually parallel in the parallel scenario.
    if (parallel) sketch.points = sketch.points.map((p) => (p.y === 100 ? { ...p, y: 20 } : p));
    const constraintId = dimensionalConstraintId("angle");
    const result = exportPresentationSvg(
      createShapeDocument({
        ...sketch,
        constraints: [
          {
            id: constraintId,
            type: "angle",
            mode: "reference",
            targets: [
              { kind: "entity", entityId: entityId("a") },
              { kind: "entity", entityId: entityId("b") },
            ],
          },
        ],
        dimensions: [{ id: dimensionId("angle"), constraintId }],
      }),
    );
    expect(result.warnings).toEqual(warnings);
    if (parallel) expect(result.svg).not.toContain('data-dimension-id="angle"');
    else expect(result.svg).toContain(arc);
  });

  it.each([
    ["#aabbcc", "#aabbcc"],
    [null, "#123456"],
  ] as const)("overrides or clears the night mark colour with %s", (color, expected) => {
    const document = square();
    const presentation: Presentation = { preset: "night", mark: { color } };
    expect(Schema.is(PresentationSchema)(presentation)).toBe(true);
    const svg = exportPresentationSvg({ ...document, presentation }).svg;
    expect(svg).toContain(`fill="${expected}"`);
    expect(
      exportPresentationSvg({
        ...document,
        presentation,
        sketch: { ...document.sketch, regions: [] },
      }).svg,
    ).toContain(`stroke="${color ?? "#ffffff"}"`);
  });

  it("draws centre crosses with six-unit half-lengths", () => {
    expect(exportPresentationSvg(square()).svg).toContain(
      "M 494 500 L 506 500 M 500 494 L 500 506",
    );
  });
});

// Wrong behavior: default offsets inside a large mark, colliding lanes, or cropped annotations.
describe("automatic sheet dimension lanes", () => {
  function layout(
    specs: {
      id: string;
      a: { x: number; y: number };
      b: { x: number; y: number };
      type?: "horizontalDistance" | "verticalDistance" | "distance";
      offset?: number;
      name?: string;
    }[],
  ) {
    const document = square(1000);
    return {
      ...document,
      sketch: {
        ...document.sketch,
        points: [
          ...document.sketch.points,
          ...specs.flatMap(({ id, a, b }) => [
            { id: pointId(`${id}-a`), ...a },
            { id: pointId(`${id}-b`), ...b },
          ]),
        ],
        constraints: specs.map(({ id, type }) => ({
          id: dimensionalConstraintId(id),
          type: type ?? "horizontalDistance",
          mode: "reference" as const,
          targets: [
            { kind: "point" as const, pointId: pointId(`${id}-a`) },
            { kind: "point" as const, pointId: pointId(`${id}-b`) },
          ] as [PointConstraintTarget, PointConstraintTarget],
        })),
        dimensions: specs.map(({ id, offset, name }) => ({
          id: dimensionId(id),
          constraintId: dimensionalConstraintId(id),
          ...(offset === undefined ? {} : { sheet: { offset } }),
          ...(name === undefined ? {} : { name }),
        })),
      },
    };
  }
  const lines = (svg: string) =>
    [
      ...svg.matchAll(
        /<g class="dimension" data-dimension-id="([^"]+)"[^>]*><line class="dimension-line" x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)"/g,
      ),
    ].map((m) => ({
      id: m[1],
      x1: Number(m[2]),
      y1: Number(m[3]),
      x2: Number(m[4]),
      y2: Number(m[5]),
    }));

  it("shares a lane for adjacent bottom widths and puts their overall width further out", () => {
    const document = layout([
      { id: "overall", a: { x: 0, y: 800 }, b: { x: 900, y: 800 } },
      ...[0, 300, 600].map((x, i) => ({
        id: `width-${i}`,
        a: { x, y: 800 },
        b: { x: x + 300, y: 800 },
      })),
    ]);
    const result = exportPresentationSvg(document);
    expect(lines(result.svg).map(({ id, y1, y2 }) => [id, y1, y2])).toEqual([
      ["overall", 1075.2, 1075.2],
      ["width-0", 1040, 1040],
      ["width-1", 1040, 1040],
      ["width-2", 1040, 1040],
    ]);
    expect(result).toEqual(exportPresentationSvg(document));
    // Text includes its background stroke: outer lane + 13.6 + 8 + 4 + 80 margin.
    expect(result.svg).toContain('viewBox="-83.894 -83.2 1167.094 1264"');
    const titled = exportPresentationSvg({
      ...document,
      presentation: {
        preset: "construction" as const,
        sheet: { frame: { kind: "title" as const } },
      },
    }).svg;
    expect(titled).toContain('viewBox="-83.894 -83.2 1167.094 1354"');
    expect(titled).toContain("M -83.894 1180.8 H 1083.2");
  });

  it("places top and bottom halves outside the content, including level distances within tolerance", () => {
    const svg = exportPresentationSvg(
      layout([
        { id: "top", a: { x: 100, y: 250 }, b: { x: 400, y: 250 } },
        { id: "bottom", a: { x: 100, y: 750 }, b: { x: 400, y: 750 }, type: "distance" },
        { id: "nearly-level", a: { x: 500, y: 750 }, b: { x: 800, y: 750.0005 }, type: "distance" },
      ]),
    ).svg;
    expect(lines(svg).map(({ id, y1, y2 }) => [id, y1, y2])).toEqual([
      ["top", -40, -40],
      ["bottom", 1040, 1040],
      ["nearly-level", 1040, 1040],
    ]);
  });

  it("assigns overlapping and padded nearby spans to separate lanes, shortest first", () => {
    const svg = exportPresentationSvg(
      layout([
        { id: "long", a: { x: 100, y: 700 }, b: { x: 600, y: 700 } },
        { id: "short", a: { x: 200, y: 700 }, b: { x: 400, y: 700 } },
        { id: "nearby", a: { x: 410, y: 700 }, b: { x: 510, y: 700 } },
      ]),
    ).svg;
    expect(lines(svg).map(({ id, y1 }) => [id, y1])).toEqual([
      ["long", 1110.4],
      ["short", 1075.2],
      ["nearby", 1040],
    ]);
  });

  it("uses outside left and right lanes for vertical and vertical-looking distances", () => {
    const svg = exportPresentationSvg(
      layout([
        { id: "left", a: { x: 250, y: 100 }, b: { x: 250, y: 400 }, type: "verticalDistance" },
        { id: "right", a: { x: 750, y: 100 }, b: { x: 750, y: 400 }, type: "distance" },
        { id: "right-overall", a: { x: 750, y: 100 }, b: { x: 750, y: 900 }, type: "distance" },
      ]),
    ).svg;
    expect(lines(svg).map(({ id, x1, x2 }) => [id, x1, x2])).toEqual([
      ["left", -40, -40],
      ["right", 1040, 1040],
      ["right-overall", 1075.2, 1075.2],
    ]);
  });

  it("honours explicit positive, negative and zero offsets without reserving automatic lanes", () => {
    const svg = exportPresentationSvg(
      layout([
        { id: "positive", a: { x: 100, y: 750 }, b: { x: 500, y: 750 }, offset: 25 },
        { id: "negative", a: { x: 100, y: 750 }, b: { x: 500, y: 750 }, offset: -25 },
        { id: "zero", a: { x: 100, y: 750 }, b: { x: 500, y: 750 }, offset: 0 },
        { id: "auto", a: { x: 100, y: 750 }, b: { x: 500, y: 750 } },
      ]),
    ).svg;
    expect(lines(svg).map(({ id, y1 }) => [id, y1])).toEqual([
      ["positive", 725],
      ["negative", 775],
      ["zero", 750],
      ["auto", 1040],
    ]);
  });

  it("includes long rotated text, terminators and extensions in the sheet extent", () => {
    const document = layout([
      {
        id: "left",
        a: { x: 250, y: 0 },
        b: { x: 250, y: 100 },
        type: "verticalDistance",
        name: "a".repeat(300),
      },
    ]);
    const svg = exportPresentationSvg({
      ...document,
      presentation: {
        preset: "construction" as const,
        dimensions: {
          label: "name" as const,
          terminator: "dot" as const,
          terminatorSize: 200,
          extensionOvershoot: 300,
        },
      },
    }).svg;
    expect(svg).toContain('viewBox="-420.5 -1474 1580.5 3048"');
  });
});

// Catches losing radius labels or rendering the complementary 80° sweep, with reversed directions too.
it.each([
  ["positive", 100, "508.667"],
  ["negative", 100, "508.667"],
  ["positive", 0, "424.667"],
] as const)(
  "labels a stroked 280° arc in its %s direction with margin %s",
  (sweepDirection, margin, radius) => {
    const sign = sweepDirection === "positive" ? 1 : -1;
    const endAngle = (sign * 280 * Math.PI) / 180;
    const document = createShapeDocument({
      constraints: [],
      dimensions: [],
      regions: [],
      points: [
        { id: pointId("center"), x: 0, y: 0 },
        { id: pointId("start"), x: 70, y: 0 },
        { id: pointId("end"), x: 70 * Math.cos(endAngle), y: 70 * Math.sin(endAngle) },
      ],
      entities: [
        {
          id: entityId("ring"),
          kind: "arc",
          construction: false,
          centerPointId: pointId("center"),
          startPointId: pointId("start"),
          endPointId: pointId("end"),
          sweepDirection,
        },
      ],
      strokes: [
        {
          id: strokeId("ring-stroke"),
          seedEntityId: entityId("ring"),
          width: 10,
          cap: "round",
          join: "round",
          paint: "#123456",
        },
      ],
    });
    const svg = exportPresentationSvg({
      ...document,
      presentation: {
        preset: "technical",
        sheet: { margin },
        dimensions: { overall: false, strokeWidths: false },
      },
    }).svg;
    const labels = svg.match(/<g class="labels">([\s\S]*?)<\/g>/)?.[1] ?? "";
    expect(labels).toContain('<text x="0" y="0"');
    expect(labels).toContain('paint-order="stroke"');
    expect(labels).toContain(">R 70</text>");
    const angle = svg.match(/<g class="arc-angle"[^>]*>([\s\S]*?)<\/g>/)?.[1] ?? "";
    expect(angle).toContain(">280°</text>");
    expect(angle).toContain(`0 1 ${sign > 0 ? 1 : 0}`);
    expect(angle.match(/class="terminator"/g)).toHaveLength(2);
    // Three text sizes outside, or inside when the sheet has no margin.
    expect(angle).toContain(`A ${radius} ${radius}`);
    const viewBox =
      svg
        .match(/viewBox="([^"]+)"/)?.[1]
        .split(" ")
        .map(Number) ?? [];
    expect(viewBox[0]).toBeLessThan(-Number(radius));
    expect(viewBox[1]).toBeLessThan(-Number(radius));
  },
);

// Catches omitting construction arc labels or adding a sweep to an unstroked construction guide.
it("labels the radius of a construction arc", () => {
  const document = createShapeDocument(
    sketchFixture({
      constraints: [],
      dimensions: [],
      regions: [],
      entities: [
        {
          id: entityId("guide"),
          kind: "arc",
          construction: true,
          center: { x: 0, y: 0 },
          radius: 70,
          startAngle: 0,
          endAngle: Math.PI,
        },
      ],
    }),
  );
  const svg = exportPresentationSvg({ ...document, presentation: { preset: "technical" } }).svg;
  expect(svg).toContain(">R 70</text>");
  expect(svg).not.toContain('class="arc-angle"');
});

// Catches repeating a full-height dimension, or suppressing a hidden / inset / wrong-value one.
it.each([
  [false, 0, 100, false],
  [true, 0, 100, true],
  [false, 1, 100, true],
  [false, 0, 99, true],
] as const)(
  "deduplicates overall height (hidden=%s, inset=%s, measured=%s)",
  (hidden, inset, measured, overallHeight) => {
    const document = square(100);
    const constraintId = dimensionalConstraintId("height");
    const svg = exportPresentationSvg({
      ...document,
      presentation: {
        preset: "technical",
        dimensions: { overall: true },
      },
      sketch: {
        ...document.sketch,
        points: [
          ...document.sketch.points,
          { id: pointId("height-a"), x: 20, y: inset },
          { id: pointId("height-b"), x: 20, y: 100 },
        ],
        constraints: [
          {
            id: constraintId,
            type: "verticalDistance",
            mode: "driving",
            value: measured,
            targets: [
              { kind: "point", pointId: pointId("height-a") },
              { kind: "point", pointId: pointId("height-b") },
            ],
          },
        ],
        dimensions: [{ id: dimensionId("height"), constraintId, sheet: { hidden } }],
      },
    }).svg;
    expect(svg.includes('class="overall-height"')).toBe(overallHeight);
    expect(svg).toContain('class="overall-width"');
  },
);
