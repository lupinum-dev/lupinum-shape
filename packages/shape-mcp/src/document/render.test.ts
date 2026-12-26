import { Buffer } from "node:buffer";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { createShapeDocument, type ExportSettings, type ShapeDocument } from "@lupinum/shape/model";
import { SelectionRefSchema, SketchStateSchema, strictDecodeOptions } from "@lupinum/shape/schema";
import { deriveAgentChangeSet } from "./changeSet";
import { renderDocument } from "./render";

describe("agent inspection render", () => {
  it.effect("renders byte-deterministic SVG and PNG without system-font text", () =>
    Effect.gen(function* () {
      const document = roleAndRegionDocument();
      const first = yield* renderDocument(document, { width: 512 });
      const second = yield* renderDocument(document, { width: 512 });

      assert.strictEqual(first.svg, second.svg);
      assert.strictEqual(first.pngBase64, second.pngBase64);
      assert.notInclude(first.svg, "<text");
      assert.include(first.svg, 'data-layer="entity-id-labels"');
      assert.include(first.svg, 'data-vector-label="entity-id"');
      assert.include(first.svg, 'data-label-value="final-top"');
      assert.isAbove(first.pngBase64.length, 100);
    }),
  );

  it.effect("ignores document export precision and padding in the inspection projection", () =>
    Effect.gen(function* () {
      const sketch = roleAndRegionDocument().sketch;
      const coarse = createShapeDocument(
        sketch,
        {
          includeConstruction: false,
          includeSource: false,
          padding: 0,
          precision: 0,
        },
        "Precision invariant",
      );
      const precise = createShapeDocument(
        sketch,
        {
          includeConstruction: true,
          includeSource: true,
          padding: 999,
          precision: 6,
        },
        "Precision invariant",
      );

      const first = yield* renderDocument(coarse, { width: 640 });
      const second = yield* renderDocument(precise, { width: 640 });
      assert.strictEqual(first.svg, second.svg);
      assert.strictEqual(first.pngBase64, second.pngBase64);
      assert.include(first.svg, 'data-model-view-box="-8 -18 116 96"');
    }),
  );

  it.effect("uses canonical Region colors and normalized source and construction patterns", () =>
    Effect.gen(function* () {
      const rendered = yield* renderDocument(roleAndRegionDocument(), { width: 640 });

      assert.include(rendered.svg, 'data-layer="regions-final"');
      assert.include(rendered.svg, 'data-region-id="region-main"');
      assert.include(rendered.svg, 'fill="#89e5d2"');
      assert.include(rendered.svg, 'id="source-region-pattern"');
      assert.include(rendered.svg, 'id="construction-region-pattern"');
      assert.include(rendered.svg, 'data-layer="source"');
      assert.include(rendered.svg, 'data-role="source"');
      assert.include(rendered.svg, 'data-layer="construction"');
      assert.include(rendered.svg, 'data-role="construction"');
      assert.match(rendered.svg, /stroke-dasharray="[0-9.]+ [0-9.]+"/);
    }),
  );

  it.effect(
    "frames the union of preview before and after and exposes entity and region diffs",
    () =>
      Effect.gen(function* () {
        const before = translatedRegionDocument(-120);
        const after = translatedRegionDocument(120);
        const rendered = yield* renderDocument(after, {
          preview: {
            before,
            changes: deriveAgentChangeSet(before, after),
          },
          width: 800,
        });

        assert.isBelow(rendered.bounds.minX, -120);
        assert.isAbove(rendered.bounds.maxX, 170);
        assert.include(rendered.svg, 'data-layer="preview-before"');
        assert.include(rendered.svg, 'data-layer="preview-after"');
        assert.include(rendered.svg, 'data-layer="preview-before-regions"');
        assert.include(rendered.svg, 'data-layer="preview-after-regions"');
        assert.deepStrictEqual(rendered.preview?.changedEntityIds.map(String), [
          "edge-bottom",
          "edge-left",
          "edge-right",
          "edge-top",
        ]);
        assert.deepStrictEqual(rendered.preview?.changedRegionIds.map(String), [
          "translated-region",
        ]);
        assert.deepStrictEqual(rendered.preview?.deletedEntityIds, []);
        assert.deepStrictEqual(rendered.preview?.deletedRegionIds, []);
      }),
  );

  it.effect("keeps normalized outline weight stable across model scales", () =>
    Effect.gen(function* () {
      const small = yield* renderDocument(lineDocument(1), { width: 500 });
      const large = yield* renderDocument(lineDocument(1_000_000), { width: 500 });
      const smallStroke = layerStrokeWidth(small.svg, "final");
      const largeStroke = layerStrokeWidth(large.svg, "final");
      const smallPixels = (smallStroke / (small.bounds.maxX - small.bounds.minX)) * small.width;
      const largePixels = (largeStroke / (large.bounds.maxX - large.bounds.minX)) * large.width;

      assert.approximately(smallPixels, 2, 0.0001);
      assert.approximately(largePixels, 2, 0.0001);
    }),
  );

  it.effect(
    "renders entity, point, handle, constraint, dimension, and solver-conflict evidence",
    () =>
      Effect.gen(function* () {
        const document = conflictAndDimensionDocument();
        const conflictConstraint = document.sketch.constraints.find(
          (constraint) => constraint.id === "line-horizontal",
        );
        if (!conflictConstraint) return assert.fail("Missing conflict fixture constraint");
        const rendered = yield* renderDocument(document, {
          selection: selectionFromUnknown([
            { entityId: "axis-line", kind: "entity" },
            { kind: "point", pointId: "axis-start" },
            { entityId: "axis-line", handle: "midpoint", kind: "handle" },
            { constraintId: "line-horizontal", kind: "constraint" },
            { dimensionId: "radius-dimension", kind: "dimension" },
          ]),
          solverConflictConstraintIds: [conflictConstraint.id],
          width: 640,
        });

        assert.include(rendered.svg, 'data-solver-status="conflicting"');
        assert.include(rendered.svg, 'data-layer="solver-conflict-entities"');
        assert.include(rendered.svg, 'data-layer="solver-conflict-constraints"');
        assert.include(rendered.svg, 'data-selection-id="line-horizontal"');
        assert.include(rendered.svg, 'data-layer="selection"');
        assert.include(rendered.svg, 'data-layer="selection-points"');
        assert.include(rendered.svg, 'data-layer="selection-handles"');
        assert.include(rendered.svg, 'data-layer="selection-constraints"');
        assert.include(rendered.svg, 'data-layer="selection-dimensions"');
        assert.include(rendered.svg, 'data-selection-id="radius-dimension"');
        assert.deepStrictEqual(rendered.selectedEntityIds, ["axis-line"]);
        assert.notInclude(rendered.svg, "<text");
      }),
  );

  it.effect("caps tall-aspect rasters by dimensions, area, and encoded PNG size", () =>
    Effect.gen(function* () {
      const rendered = yield* renderDocument(verticalLineDocument(1_000_000_000), {
        width: 2_000,
      });
      const pngBytes = Buffer.from(rendered.pngBase64, "base64").byteLength;

      assert.isAtMost(rendered.width, 2_000);
      assert.isAtMost(rendered.height, 2_000);
      assert.isAtMost(rendered.width * rendered.height, 4_000_000);
      assert.isAtMost(pngBytes, 16 * 1_024 * 1_024);
      assert.isBelow(rendered.bounds.minX, 0);
      assert.isAbove(rendered.bounds.maxX, 0);
      assert.isBelow(rendered.bounds.minY, 0);
      assert.isAbove(rendered.bounds.maxY, 1_000_000_000);
    }),
  );

  it.effect("maps synchronous scene and raster validation failures to AgentRenderError", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(renderDocument(lineDocument(10), { width: 0 }));
      assert.strictEqual(error._tag, "AgentRenderError");
      assert.include(error.message, "positive finite");
    }),
  );
});

function roleAndRegionDocument() {
  return documentFromSketch({
    constraints: [],
    dimensions: [],
    entities: [
      line("final-top", "p1", "p2", false),
      line("final-right", "p2", "p3", false),
      line("final-bottom", "p3", "p4", false),
      line("final-left", "p4", "p1", false),
      {
        ...line("source-guide", "p5", "p6", false),
        exportRole: "source",
      },
      line("construction-guide", "p7", "p8", true),
    ],
    points: [
      point("p1", 0, 0),
      point("p2", 100, 0),
      point("p3", 100, 60),
      point("p4", 0, 60),
      point("p5", 0, 30),
      point("p6", 100, 30),
      point("p7", 50, -10),
      point("p8", 50, 70),
    ],
    regions: [
      {
        fill: "#89e5d2",
        fillRule: "evenodd",
        holeSeedEntityIds: [],
        id: "region-main",
        outerSeedEntityId: "final-top",
      },
    ],
  });
}

function translatedRegionDocument(offsetX: number) {
  return documentFromSketch({
    constraints: [],
    dimensions: [],
    entities: [
      line("edge-top", "p1", "p2", false),
      line("edge-right", "p2", "p3", false),
      line("edge-bottom", "p3", "p4", false),
      line("edge-left", "p4", "p1", false),
    ],
    points: [
      point("p1", offsetX, 0),
      point("p2", offsetX + 50, 0),
      point("p3", offsetX + 50, 30),
      point("p4", offsetX, 30),
    ],
    regions: [
      {
        fill: "currentColor",
        fillRule: "evenodd",
        holeSeedEntityIds: [],
        id: "translated-region",
        outerSeedEntityId: "edge-top",
      },
    ],
  });
}

function conflictAndDimensionDocument() {
  return documentFromSketch({
    constraints: [
      {
        id: "line-horizontal",
        targets: [{ entityId: "axis-line", kind: "entity" }],
        type: "horizontal",
      },
      {
        id: "circle-radius",
        mode: "reference",
        targets: [{ entityId: "radius-circle", kind: "entity" }],
        type: "radius",
      },
    ],
    dimensions: [
      {
        constraintId: "circle-radius",
        id: "radius-dimension",
      },
    ],
    entities: [
      line("axis-line", "axis-start", "axis-end", false),
      {
        centerPointId: "circle-center",
        construction: false,
        id: "radius-circle",
        kind: "circle",
        radius: 5,
      },
    ],
    points: [point("axis-start", 0, 0), point("axis-end", 6, 0), point("circle-center", 20, 10)],
    regions: [],
  });
}

function lineDocument(length: number) {
  return documentFromSketch({
    constraints: [],
    dimensions: [],
    entities: [line("scale-line", "p1", "p2", false)],
    points: [point("p1", 0, 0), point("p2", length, 0)],
    regions: [],
  });
}

function verticalLineDocument(length: number) {
  return documentFromSketch({
    constraints: [],
    dimensions: [],
    entities: [line("tall-line", "p1", "p2", false)],
    points: [point("p1", 0, 0), point("p2", 0, length)],
    regions: [],
  });
}

function documentFromSketch(
  sketchInput: unknown,
  exportSettings: Partial<ExportSettings> = {},
  title = "Inspection fixture",
): ShapeDocument {
  const sketch = Schema.decodeUnknownSync(SketchStateSchema)(sketchInput, strictDecodeOptions);
  return createShapeDocument(sketch, exportSettings, title);
}

function line(id: string, startPointId: string, endPointId: string, construction: boolean) {
  return {
    construction,
    endPointId,
    id,
    kind: "line",
    startPointId,
  };
}

function point(id: string, x: number, y: number) {
  return { id, x, y };
}

function layerStrokeWidth(svg: string, layer: string) {
  const pattern = new RegExp(`<g data-layer="${layer}"[^>]*stroke-width="([0-9.]+)"`);
  const match = pattern.exec(svg);
  if (!match?.[1]) throw new Error(`Missing stroke width for ${layer}`);
  return Number(match[1]);
}

function selectionFromUnknown(input: unknown) {
  return Schema.decodeUnknownSync(Schema.Array(SelectionRefSchema))(input, strictDecodeOptions);
}
