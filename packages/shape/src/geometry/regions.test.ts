import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { executeCommand } from "../commands/executeCommand";
import { makeIdSequencer } from "../commands/idSequencer";
import { applyCreateRegion, applySetRegionIntent } from "../commands/handlers/regionHandlers";
import { splitSquareFixture } from "../test/splitSquareFixture";
import { buildExportScene } from "../export/exportScene";
import { parseSupportedSvgPath, svgIdentityMatrix } from "../export/svgPathData";
import { exportSketchSvg } from "../export/svgExport";
import { unsafeBrandEntityId, unsafeBrandPointId, unsafeBrandRegionId } from "../model/ids";
import { resolveEntities } from "../model/resolveEntity";
import { createShapeDocument } from "../model/shapeDocument";
import type { SketchState } from "../model/sketch";
import type { MutableSketchState } from "../model/mutableSketch";
import { ShapeDocumentSchema } from "../schema/shapeDocument";
import { importSupportedSvg } from "../export/svgImport";
import ribbonSvg from "../test/fixtures/logos/lupinum-ribbon.svg?raw";
import {
  classifyPointInRegion,
  evaluateRegionIntent,
  projectValidatedRegions,
  rebuildRegions,
} from "./regions";
import { rebuildClosedContours } from "./connectivity";

describe("durable Region rebuild", () => {
  it("fills and exports both neighbouring faces of a split square", () => {
    const state = splitSquareFixture();
    state.regions.push(
      {
        ...region("left", unsafeBrandEntityId("middle")),
        outerSeedDirection: "reverse",
        fill: "#ff0000",
      },
      {
        ...region("right", unsafeBrandEntityId("middle")),
        outerSeedDirection: "forward",
        fill: "#0000ff",
      },
    );
    const result = rebuildRegions(state);
    expect(result.diagnostics).toEqual([]);
    expect(result.regions.map(({ id, fill, entityIds }) => ({ id, fill, entityIds }))).toEqual([
      { id: "left", fill: "#ff0000", entityIds: ["bottom-left", "left", "middle", "top-left"] },
      { id: "right", fill: "#0000ff", entityIds: ["bottom-right", "middle", "right", "top-right"] },
    ]);
    const entities = resolveEntities(state);
    expect(
      projectValidatedRegions(state.regions, entities, rebuildClosedContours(entities).contours),
    ).toEqual(result.regions);
    const svg = exportSketchSvg(state).svg;
    expect(svg.match(/<path/g)).toHaveLength(2);
    expect(svg).toContain('fill="#ff0000"');
    expect(svg).toContain('fill="#0000ff"');
    expect(
      classifyPointInRegion(state, unsafeBrandRegionId("left"), { x: 2, y: 5 }).membership,
    ).toBe("inside");
    expect(
      classifyPointInRegion(state, unsafeBrandRegionId("right"), { x: 2, y: 5 }).membership,
    ).toBe("outside");
    expect(
      Schema.decodeUnknownSync(ShapeDocumentSchema)(createShapeDocument(state)).sketch.regions,
    ).toEqual(state.regions);
  });

  it("rejects an ambiguous shared seed and selects its face by direction on creation and edit", () => {
    const state = splitSquareFixture();
    const intent = {
      fillRule: "evenodd" as const,
      holeSeedEntityIds: [],
      outerSeedEntityId: unsafeBrandEntityId("middle"),
    };
    state.regions.push(region("ambiguous", intent.outerSeedEntityId));
    const ambiguous = rebuildRegions(state);
    expect(ambiguous.regions).toEqual([]);
    expect(ambiguous.diagnostics.map(({ message }) => message)).toEqual([
      "This edge borders two faces; say which side to fill",
    ]);
    const entities = resolveEntities(state);
    expect(
      projectValidatedRegions(state.regions, entities, rebuildClosedContours(entities).contours),
    ).toEqual([]);
    state.regions = [];
    const before = createShapeDocument(state);
    expect(applyCreateRegion(before, intent, makeIdSequencer(1))).toMatchObject({
      ok: false,
      message: "This edge borders two faces; say which side to fill",
      patches: [],
    });
    expect(evaluateRegionIntent(state, { ...intent, outerSeedDirection: "reverse" })).toEqual({
      diagnostics: [],
      valid: true,
    });
    const created = applyCreateRegion(
      before,
      { ...intent, outerSeedDirection: "reverse" },
      makeIdSequencer(1),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error(created.message);
    expect(created.nextDocument.sketch.regions[0]?.outerSeedDirection).toBe("reverse");
    expect(rebuildRegions(created.nextDocument.sketch).regions[0]?.entityIds).toEqual([
      "bottom-left",
      "left",
      "middle",
      "top-left",
    ]);
    const changed = applySetRegionIntent(created.nextDocument, {
      ...intent,
      outerSeedDirection: "forward",
      regionId: unsafeBrandRegionId("r1"),
    });
    expect(changed.ok).toBe(true);
    if (!changed.ok) throw new Error(changed.message);
    expect(changed.nextDocument.sketch.regions[0]?.outerSeedDirection).toBe("forward");
    expect(rebuildRegions(changed.nextDocument.sketch).regions[0]?.entityIds).toEqual([
      "bottom-right",
      "middle",
      "right",
      "top-right",
    ]);
  });

  it("rebuilds canonical outer/hole intent and exports one explicit compound path", () => {
    const state = emptySketch();
    const outer = polygon(state, "outer", [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    const hole = polygon(state, "hole", [
      [2, 2],
      [8, 2],
      [8, 8],
      [2, 8],
    ]);
    state.regions.push(region("region", outer, [hole], "nonzero"));

    const rebuilt = rebuildRegions(state);
    expect(rebuilt).toEqual({
      diagnostics: [],
      regions: [
        {
          d: "M 0 0 L 10 0 L 10 10 L 0 10 Z M 2 2 L 2 8 L 8 8 L 8 2 Z",
          entityIds: [
            "outer-1",
            "outer-2",
            "outer-3",
            "outer-4",
            "hole-1",
            "hole-2",
            "hole-3",
            "hole-4",
          ],
          fill: "currentColor",
          fillRule: "nonzero",
          holeContourIds: ["contour-hole-1-hole-2-hole-3-hole-4"],
          id: unsafeBrandRegionId("region"),
          outerContourId: "contour-outer-1-outer-2-outer-3-outer-4",
        },
      ],
    });
    const entities = resolveEntities(state);
    expect(
      projectValidatedRegions(state.regions, entities, rebuildClosedContours(entities).contours),
    ).toEqual(rebuilt.regions);
    const svg = exportSketchSvg(state).svg;
    expect(svg.match(/fill-rule="([^"]+)"/)?.[1] ?? "nonzero").toBe("nonzero");
    expect(svg).toContain('fill="currentColor"');
    expect(svg).not.toContain("stroke=");
    const exportedPath = svg.match(/<path[^>]*\bd="([^"]+)"/)?.[1];
    expect(exportedPath).toBeDefined();
    expect(parseSupportedSvgPath(exportedPath!, svgIdentityMatrix)).toEqual(
      parseSupportedSvgPath(rebuilt.regions[0]!.d, svgIdentityMatrix),
    );
    expect(svg.match(/<path/g)).toHaveLength(1);
  });

  it("classifies inside, outside, hole, boundary, and invalid Region points", () => {
    const state = emptySketch();
    const outer = polygon(state, "membership-outer", [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    const hole = polygon(state, "membership-hole", [
      [2, 2],
      [8, 2],
      [8, 8],
      [2, 8],
    ]);
    const regionId = unsafeBrandRegionId("membership-region");
    state.regions.push(region(regionId, outer, [hole], "evenodd"));

    expect(classifyPointInRegion(state, regionId, { x: 1, y: 1 })).toMatchObject({
      diagnostics: [],
      membership: "inside",
      regionId,
    });
    expect(classifyPointInRegion(state, regionId, { x: 5, y: 5 })).toMatchObject({
      diagnostics: [],
      membership: "outside",
      regionId,
    });
    expect(classifyPointInRegion(state, regionId, { x: 12, y: 5 })).toMatchObject({
      diagnostics: [],
      membership: "outside",
      regionId,
    });
    expect(classifyPointInRegion(state, regionId, { x: 0, y: 5 })).toMatchObject({
      diagnostics: [],
      membership: "boundary",
      regionId,
    });

    const invalid = emptySketch();
    const invalidSeed = openChain(invalid, "membership-invalid");
    const invalidRegionId = unsafeBrandRegionId("membership-invalid-region");
    invalid.regions.push(region(invalidRegionId, invalidSeed));
    expect(classifyPointInRegion(invalid, invalidRegionId, { x: 1, y: 1 })).toMatchObject({
      diagnostics: [{ code: "region.open-contour", regionId: invalidRegionId }],
      membership: "indeterminate",
      regionId: invalidRegionId,
    });
  });

  it("supports disjoint Regions and an island explicitly inside a hole", () => {
    const state = emptySketch();
    const outer = polygon(state, "outer", [
      [0, 0],
      [12, 0],
      [12, 12],
      [0, 12],
    ]);
    const hole = polygon(state, "hole", [
      [2, 2],
      [10, 2],
      [10, 10],
      [2, 10],
    ]);
    const island = polygon(state, "island", [
      [4, 4],
      [8, 4],
      [8, 8],
      [4, 8],
    ]);
    const disjoint = polygon(state, "disjoint", [
      [20, 0],
      [24, 0],
      [22, 4],
    ]);
    state.regions.push(
      region("outer-region", outer, [hole], "evenodd"),
      region("island-region", island, [], "evenodd"),
      region("disjoint-region", disjoint, [], "nonzero"),
    );
    const result = rebuildRegions(state);
    expect(result.diagnostics).toEqual([]);
    expect(result.regions.map((item) => item.id)).toEqual([
      unsafeBrandRegionId("disjoint-region"),
      unsafeBrandRegionId("island-region"),
      unsafeBrandRegionId("outer-region"),
    ]);
  });

  it.each([
    ["open", (state: MutableSketchState) => openChain(state, "open")],
    [
      "zero-area",
      (state: MutableSketchState) =>
        polygon(state, "zero", [
          [0, 0],
          [2, 0],
          [4, 0],
        ]),
    ],
    [
      "self-intersection",
      (state: MutableSketchState) =>
        polygon(state, "bow", [
          [0, 0],
          [4, 4],
          [0, 4],
          [4, 0],
        ]),
    ],
    ["shared-edge", (state: MutableSketchState) => duplicateEdgeContour(state)],
  ])("diagnoses retained invalid %s contours and exports no Region path", (_name, build) => {
    const state = emptySketch();
    const seed = build(state);
    state.regions.push(region("invalid", seed, [], "evenodd"));
    const result = rebuildRegions(state);
    expect(result.diagnostics).not.toEqual([]);
    expect(result.regions).toEqual([]);
    expect(
      buildExportScene(state).objects.some((object) => object.kind === "path" && object.regionId),
    ).toBe(false);
  });

  it("diagnoses a hole outside its outer and intersecting distinct Region outers", () => {
    const outside = emptySketch();
    const outer = polygon(outside, "outer", [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    const hole = polygon(outside, "hole", [
      [20, 0],
      [24, 0],
      [24, 4],
      [20, 4],
    ]);
    outside.regions.push(region("outside", outer, [hole], "evenodd"));
    expect(rebuildRegions(outside).diagnostics.map((item) => item.code)).toContain(
      "region.hole-outside-outer",
    );

    const overlap = emptySketch();
    const first = polygon(overlap, "first", [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    const second = polygon(overlap, "second", [
      [5, 5],
      [15, 5],
      [15, 15],
      [5, 15],
    ]);
    overlap.regions.push(region("first-region", first), region("second-region", second));
    const result = rebuildRegions(overlap);
    expect(result.regions).toEqual([]);
    expect(result.diagnostics.map((item) => item.regionId)).toEqual([
      unsafeBrandRegionId("first-region"),
      unsafeBrandRegionId("second-region"),
    ]);
  });

  it("accepts separate Region boundaries inside the conservative broad phase", () => {
    const state = emptySketch();
    const first = polygon(state, "near-first", [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    const second = polygon(state, "near-second", [
      [10.0005, 0],
      [20.0005, 0],
      [20.0005, 10],
      [10.0005, 10],
    ]);
    state.regions.push(region("near-first-region", first), region("near-second-region", second));

    expect(rebuildRegions(state).diagnostics).toEqual([]);
    expect(rebuildRegions(state).regions).toHaveLength(2);
  });

  it("rebuilds and exports an exact mixed Line/Bezier/Arc Region boundary", () => {
    const loaded = importSupportedSvg(ribbonSvg);
    if (!loaded.ok) throw new Error("Expected authored ribbon fixture");
    const sketch = {
      ...loaded.sketch,
      regions: [region("mixed", loaded.sketch.entities[0]!.id)],
    };
    const rebuilt = rebuildRegions(sketch);
    expect(rebuilt.diagnostics).toEqual([]);
    expect(rebuilt.regions).toHaveLength(1);
    expect(rebuilt.regions[0]?.d).toBe(
      "M 8 32 L 20 12 C 34 2 50 2 62 16 A 16 16 0 0 1 62 48 C 48 62 30 58 20 48 Z",
    );
    const svg = exportSketchSvg(sketch).svg;
    const exportedPath = svg.match(/<path[^>]*\bd="([^"]+)"/)?.[1];
    expect(exportedPath).toBeDefined();
    expect(parseSupportedSvgPath(exportedPath!, svgIdentityMatrix)).toEqual(
      parseSupportedSvgPath(rebuilt.regions[0]!.d, svgIdentityMatrix),
    );
    expect(svg.match(/<path/g)).toHaveLength(1);
  });

  it.each(["evenodd", "nonzero"] as const)(
    "combines a mixed curved outer with an intrinsic Circle hole using %s fill",
    (fillRule) => {
      const loaded = importSupportedSvg(ribbonSvg);
      if (!loaded.ok) throw new Error("Expected authored ribbon fixture");
      const centerPointId = unsafeBrandPointId("mixed-hole-center");
      const holeEntityId = unsafeBrandEntityId("mixed-hole");
      const sketch: SketchState = {
        ...loaded.sketch,
        entities: [
          ...loaded.sketch.entities,
          {
            centerPointId,
            construction: false,
            id: holeEntityId,
            kind: "circle",
            radius: 5,
          },
        ],
        points: [...loaded.sketch.points, { id: centerPointId, x: 38, y: 32 }],
        regions: [
          region("mixed-with-hole", loaded.sketch.entities[0]!.id, [holeEntityId], fillRule),
        ],
      };

      const rebuilt = rebuildRegions(sketch);

      expect(rebuilt.diagnostics).toEqual([]);
      expect(rebuilt.regions).toHaveLength(1);
      expect(rebuilt.regions[0]).toMatchObject({
        fillRule,
        holeContourIds: ["contour-mixed-hole"],
      });
      expect(rebuilt.regions[0]?.d).toContain("C 34 2 50 2 62 16");
      expect(rebuilt.regions[0]?.d).toContain("A 5 5 0 0 0");
      expect(exportSketchSvg(sketch).svg.match(/<path/g)).toHaveLength(1);
    },
  );

  it("is independent of appearance and point/entity/Region/hole-seed array order", () => {
    const state = emptySketch();
    const outer = polygon(state, "outer", [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    const holeA = polygon(state, "hole-a", [
      [1, 1],
      [3, 1],
      [3, 3],
      [1, 3],
    ]);
    const holeB = polygon(state, "hole-b", [
      [7, 7],
      [9, 7],
      [9, 9],
      [7, 9],
    ]);
    const other = polygon(state, "other", [
      [20, 0],
      [24, 0],
      [22, 4],
    ]);
    state.regions.push(region("z", outer, [holeB, holeA]), region("a", other));
    const baseline = rebuildRegions(state);
    const permuted: SketchState = {
      ...state,
      entities: [...state.entities].reverse().map((entity) => ({
        ...entity,
        appearance: { stroke: "currentColor", strokeWidth: 9 },
      })),
      points: [...state.points].reverse(),
      regions: [...state.regions].reverse().map((item) => ({
        ...item,
        holeSeedEntityIds: [...item.holeSeedEntityIds].reverse(),
      })),
    };
    expect(rebuildRegions(permuted)).toEqual(baseline);
  });

  it("round-trips v5 Region intent through the strict project schema", () => {
    const state = emptySketch();
    const seed = polygon(state, "outer", [
      [0, 0],
      [10, 0],
      [5, 8],
    ]);
    state.regions.push(region("project", seed));
    const document = createShapeDocument(state);
    expect(
      Schema.decodeUnknownSync(ShapeDocumentSchema)(JSON.parse(JSON.stringify(document))),
    ).toEqual(document);
  });
});

describe("Region intent evaluation", () => {
  it("accepts a mixed curved outer with a Circle hole without mutating the sketch", () => {
    const loaded = importSupportedSvg(ribbonSvg);
    if (!loaded.ok) throw new Error("Expected authored ribbon fixture");
    const centerPointId = unsafeBrandPointId("intent-hole-center");
    const holeEntityId = unsafeBrandEntityId("intent-hole");
    const sketch: SketchState = {
      ...loaded.sketch,
      entities: [
        ...loaded.sketch.entities,
        {
          centerPointId,
          construction: false,
          id: holeEntityId,
          kind: "circle",
          radius: 5,
        },
      ],
      points: [...loaded.sketch.points, { id: centerPointId, x: 38, y: 32 }],
      regions: [],
    };
    const before = JSON.stringify(sketch);

    expect(
      evaluateRegionIntent(sketch, {
        fillRule: "evenodd",
        holeSeedEntityIds: [holeEntityId],
        outerSeedEntityId: loaded.sketch.entities[0]!.id,
      }),
    ).toEqual({ diagnostics: [], valid: true });
    expect(JSON.stringify(sketch)).toBe(before);
  });

  it("returns canonical duplicate-boundary and outside-hole diagnostics", () => {
    const state = emptySketch();
    const outer = polygon(state, "intent-outer", [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    const inside = polygon(state, "intent-inside", [
      [2, 2],
      [4, 2],
      [4, 4],
      [2, 4],
    ]);
    const outside = polygon(state, "intent-outside", [
      [20, 20],
      [22, 20],
      [22, 22],
      [20, 22],
    ]);

    expect(
      evaluateRegionIntent(state, {
        fillRule: "nonzero",
        holeSeedEntityIds: [inside, inside],
        outerSeedEntityId: outer,
      }),
    ).toMatchObject({
      diagnostics: [
        { code: "region.duplicate-boundary-role" },
        { code: "region.duplicate-boundary-role" },
      ],
      valid: false,
    });
    expect(
      evaluateRegionIntent(state, {
        fillRule: "evenodd",
        holeSeedEntityIds: [outside],
        outerSeedEntityId: outer,
      }),
    ).toMatchObject({
      diagnostics: [{ code: "region.hole-outside-outer" }],
      valid: false,
    });
  });

  it("returns the canonical rejection diagnostic for an open outer seed", () => {
    const state = emptySketch();
    const seed = openChain(state, "intent-open");

    expect(
      evaluateRegionIntent(state, {
        fillRule: "evenodd",
        holeSeedEntityIds: [],
        outerSeedEntityId: seed,
      }),
    ).toMatchObject({
      diagnostics: [{ code: "region.open-contour" }],
      valid: false,
    });
  });

  it("evaluates an edit against the document with the replaced Region removed", () => {
    const state = emptySketch();
    const outer = polygon(state, "editable", [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    const existing = region("existing", outer, [], "nonzero");
    state.regions.push(existing);

    expect(
      evaluateRegionIntent(state, {
        fillRule: "evenodd",
        holeSeedEntityIds: [],
        outerSeedEntityId: outer,
        replacingRegionId: existing.id,
      }),
    ).toEqual({ diagnostics: [], valid: true });
    expect(state.regions).toEqual([existing]);
  });
});

describe("Region command atomicity", () => {
  it("rejects invalid createRegion before allocating an id", () => {
    const state = emptySketch();
    const seed = openChain(state, "open");
    const sequencer = makeIdSequencer(10);
    const result = applyCreateRegion(
      createShapeDocument(state),
      {
        fillRule: "evenodd",
        holeSeedEntityIds: [],
        outerSeedEntityId: seed,
      },
      sequencer,
    );
    expect(result).toMatchObject({ ok: false, patches: [] });
    expect(sequencer.snapshot()).toEqual({ next: 10 });
  });

  it("rejects a point move that makes a valid hole invalid with no transaction", () => {
    const state = emptySketch();
    const outer = polygon(state, "outer", [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    const hole = polygon(state, "hole", [
      [2, 2],
      [4, 2],
      [4, 4],
      [2, 4],
    ]);
    state.regions.push(region("region", outer, [hole]));
    const before = createShapeDocument(state);
    const result = executeCommand(
      before,
      {
        type: "moveSelection",
        payload: {
          basePoint: { x: 0, y: 0 },
          selection: [{ entityId: hole, kind: "entity" }],
          targetPoint: { x: 20, y: 0 },
        },
      },
      { commandId: "move-hole-outside", idSerialInitial: 20 },
    );
    expect(result.status).toBe("rejected");
    expect(result.after).toEqual(before);
    expect(result.transaction).toBeNull();
    expect(result.diagnostics[0]).toMatchObject({
      code: "invalid-region",
      regionId: unsafeBrandRegionId("region"),
    });
  });

  it("rejects a point move that makes a valid outer self-intersect with no transaction", () => {
    const state = emptySketch();
    const outer = polygon(state, "outer", [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    state.regions.push(region("region", outer));
    const before = createShapeDocument(state);
    const result = executeCommand(
      before,
      {
        type: "moveSelection",
        payload: {
          basePoint: { x: 0, y: 0 },
          selection: [{ kind: "point", pointId: unsafeBrandPointId("outer-p2") }],
          targetPoint: { x: -12, y: 8 },
        },
      },
      { commandId: "move-outer-bowtie", idSerialInitial: 20 },
    );
    expect(result.status).toBe("rejected");
    expect(result.after).toEqual(before);
    expect(result.transaction).toBeNull();
    expect(result.diagnostics[0]).toMatchObject({
      code: "invalid-region",
      regionId: unsafeBrandRegionId("region"),
    });
  });
});

function emptySketch(): MutableSketchState {
  return { constraints: [], dimensions: [], entities: [], points: [], regions: [] };
}

function polygon(
  state: MutableSketchState,
  prefix: string,
  coordinates: readonly (readonly [number, number])[],
) {
  const pointIds = coordinates.map(([x, y], index) => {
    const id = unsafeBrandPointId(`${prefix}-p${index + 1}`);
    state.points.push({ id, x, y });
    return id;
  });
  for (let index = 0; index < pointIds.length; index += 1) {
    state.entities.push({
      construction: false,
      endPointId: pointIds[(index + 1) % pointIds.length]!,
      id: unsafeBrandEntityId(`${prefix}-${index + 1}`),
      kind: "line",
      startPointId: pointIds[index]!,
    });
  }
  return state.entities[state.entities.length - pointIds.length]!.id;
}

function openChain(state: MutableSketchState, prefix: string) {
  const points = [
    [0, 0],
    [5, 0],
    [5, 5],
  ].map(([x, y], index) => {
    const id = unsafeBrandPointId(`${prefix}-p${index + 1}`);
    state.points.push({ id, x: x!, y: y! });
    return id;
  });
  state.entities.push(
    {
      construction: false,
      endPointId: points[1]!,
      id: unsafeBrandEntityId(`${prefix}-1`),
      kind: "line",
      startPointId: points[0]!,
    },
    {
      construction: false,
      endPointId: points[2]!,
      id: unsafeBrandEntityId(`${prefix}-2`),
      kind: "line",
      startPointId: points[1]!,
    },
  );
  return state.entities[state.entities.length - 2]!.id;
}

function duplicateEdgeContour(state: MutableSketchState) {
  const seed = polygon(state, "shared", [
    [0, 0],
    [5, 0],
    [2, 4],
  ]);
  const first = state.entities.find((entity) => entity.id === seed)!;
  if (first.kind !== "line") throw new Error("Expected Line");
  state.entities.push({ ...first, id: unsafeBrandEntityId("shared-duplicate") });
  return seed;
}

function region(
  id: string,
  outerSeedEntityId: ReturnType<typeof unsafeBrandEntityId>,
  holeSeedEntityIds: readonly ReturnType<typeof unsafeBrandEntityId>[] = [],
  fillRule: "evenodd" | "nonzero" = "evenodd",
) {
  return {
    fill: "currentColor" as const,
    fillRule,
    holeSeedEntityIds: [...holeSeedEntityIds],
    id: unsafeBrandRegionId(id),
    outerSeedEntityId,
  };
}
