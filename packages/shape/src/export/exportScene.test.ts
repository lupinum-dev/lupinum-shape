import { sketchFixture } from "../test/sketchFixture";
import { entityId } from "../test/idHelpers";
import { describe, expect, it } from "vitest";
import { cloneSketchState, type SketchState } from "../model/sketch";
import { unsafeBrandRegionId } from "../model/ids";
import { buildExportScene } from "./exportScene";
import { exportSketchSvg } from "./svgExport";

describe("export scene", () => {
  it("frames painted fill fragments and strokes without invisible source extents", () => {
    const base = squareRegionFixture();
    const state = {
      ...base,
      entities: [...base.entities],
      points: [...base.points],
      regions: [...base.regions],
    };
    state.entities.push(
      {
        id: entityId("circle"),
        kind: "circle",
        centerPointId: state.points[0]!.id,
        radius: 5,
        construction: false,
        appearance: { stroke: "none" },
      },
      {
        id: entityId("unused"),
        kind: "circle",
        centerPointId: state.points[0]!.id,
        radius: 100,
        construction: false,
        appearance: { stroke: "none" },
      },
    );
    state.regions = [
      {
        ...state.regions[0]!,
        area: {
          inside: [{ entityId: entityId("circle") }, { entityId: entityId("a") }],
          outside: [],
        },
      },
    ];
    state.entities = state.entities.map((entity) => ({
      ...entity,
      appearance: { stroke: "none" },
    }));
    const stroke = sketchFixture({
      constraints: [],
      dimensions: [],
      regions: [],
      entities: [
        {
          id: entityId("stroke"),
          kind: "line",
          start: { x: 8, y: 1 },
          end: { x: 9, y: 1 },
          construction: false,
        },
      ],
    });
    state.entities.push(...stroke.entities);
    state.points.push(...stroke.points);

    expect(exportSketchSvg(state).viewBox).toBe("0 0 9 5");
    expect(exportSketchSvg(state, { clean: false }).viewBox).toBe("0 0 9 5");
  });
  it("derives the exportable scene without mutating canonical sketch state", () => {
    const state: SketchState = sketchFixture({
      weldByCoordinate: true,
      constraints: [],
      dimensions: [],
      regions: [
        {
          fill: "currentColor",
          fillRule: "evenodd",
          holeSeedEntityIds: [],
          id: unsafeBrandRegionId("filled-loop"),
          outerSeedEntityId: entityId("a"),
        },
      ],
      entities: [
        {
          appearance: { stroke: "none" },
          construction: false,
          end: { x: 10, y: 0 },
          id: entityId("a"),
          kind: "line",
          label: "Filled Loop",
          start: { x: 0, y: 0 },
        },
        {
          appearance: { stroke: "none" },
          construction: false,
          end: { x: 10, y: 10 },
          id: entityId("b"),
          kind: "line",
          start: { x: 10, y: 0 },
        },
        {
          appearance: { stroke: "none" },
          construction: false,
          end: { x: 0, y: 10 },
          id: entityId("c"),
          kind: "line",
          start: { x: 10, y: 10 },
        },
        {
          appearance: { stroke: "none" },
          construction: false,
          end: { x: 0, y: 0 },
          id: entityId("d"),
          kind: "line",
          start: { x: 0, y: 10 },
        },
        {
          construction: true,
          end: { x: 50, y: 50 },
          id: entityId("guide"),
          kind: "line",
          start: { x: -50, y: -50 },
        },
        {
          center: { x: 100, y: 100 },
          construction: false,
          hidden: true,
          id: entityId("hidden"),
          kind: "circle",
          radius: 12,
        },
      ],
    });
    const before = cloneSketchState(state);

    const scene = buildExportScene(state, { padding: 2, precision: 2 });

    expect(state).toEqual(before);
    expect(scene.objects).toContainEqual({
      appearance: { fill: "currentColor", stroke: "none", strokeWidth: 1 },
      d: "M 10 0 L 10 10 L 0 10 L 0 0 Z",
      entityIds: ["a", "b", "c", "d"],
      exportId: "filled-loop",
      fillRule: "evenodd",
      kind: "path",
      regionId: "filled-loop",
      validatedRegion: true,
    });
    expect(scene.summary).toMatchObject({
      entityCount: 4,
      pathCount: 1,
      roleCounts: {
        construction: 1,
        final: 4,
        hidden: 1,
        source: 0,
      },
      svgObjectCount: 1,
      viewBox: "-2 -2 14 14",
      warnings: ["1 construction object excluded.", "1 hidden object excluded."],
    });
  });

  it("exports a region only when every boundary entity is inside the requested selection", () => {
    const state = squareRegionFixture();

    const partial = buildExportScene(state, {
      entityIds: [entityId("a"), entityId("b"), entityId("c")],
    });
    const complete = buildExportScene(state, {
      entityIds: [entityId("a"), entityId("b"), entityId("c"), entityId("d")],
    });

    expect(partial.objects).toHaveLength(3);
    expect(partial.summary.pathCount).toBe(0);
    expect(complete.objects).toHaveLength(1);
    expect(complete.summary.pathCount).toBe(1);
  });

  it("uses excluded boundary geometry for durable region bounds", () => {
    const base = squareRegionFixture();
    const state: SketchState = {
      ...base,
      entities: base.entities.map((entity) => ({ ...entity, exportRole: "source" })),
    };

    const scene = buildExportScene(state);

    expect(scene.objects).toHaveLength(1);
    expect(scene.summary).toMatchObject({
      entityCount: 0,
      pathCount: 1,
      viewBox: "0 0 10 10",
      warnings: ["4 source geometries excluded."],
    });
  });

  it("exports valid regions independently when another region is invalid", () => {
    const base = squareRegionFixture();
    const state: SketchState = {
      ...base,
      regions: [
        ...base.regions,
        {
          fill: "currentColor",
          fillRule: "nonzero",
          holeSeedEntityIds: [],
          id: unsafeBrandRegionId("invalid-region"),
          outerSeedEntityId: entityId("missing"),
        },
      ],
    };

    const scene = buildExportScene(state);

    expect(scene.summary.pathCount).toBe(1);
    expect(scene.objects).toContainEqual(expect.objectContaining({ regionId: "region" }));
    expect(scene.summary.warnings).toContain(
      "Region seed missing does not resolve to a closed contour",
    );
  });
});

function squareRegionFixture(): SketchState {
  return sketchFixture({
    weldByCoordinate: true,
    constraints: [],
    dimensions: [],
    regions: [
      {
        fill: "currentColor",
        fillRule: "nonzero",
        holeSeedEntityIds: [],
        id: unsafeBrandRegionId("region"),
        outerSeedEntityId: entityId("a"),
      },
    ],
    entities: [
      {
        construction: false,
        end: { x: 10, y: 0 },
        id: entityId("a"),
        kind: "line",
        start: { x: 0, y: 0 },
      },
      {
        construction: false,
        end: { x: 10, y: 10 },
        id: entityId("b"),
        kind: "line",
        start: { x: 10, y: 0 },
      },
      {
        construction: false,
        end: { x: 0, y: 10 },
        id: entityId("c"),
        kind: "line",
        start: { x: 10, y: 10 },
      },
      {
        construction: false,
        end: { x: 0, y: 0 },
        id: entityId("d"),
        kind: "line",
        start: { x: 0, y: 10 },
      },
    ],
  });
}
