import { describe, expect, it } from "vitest";
import { Schema } from "effect";
import { executeCommand } from "../commands/executeCommand";
import { buildExportScene } from "../export/exportScene";
import { parseSupportedSvgPath, svgIdentityMatrix } from "../export/svgPathData";
import { exportSketchSvg } from "../export/svgExport";
import { exportPresentationSvg } from "../export/presentationExport";
import { createShapeDocument } from "../model/shapeDocument";
import type { SketchRegion, RegionArea } from "../model/region";
import { unsafeBrandRegionId } from "../model/ids";
import { resolveEntities } from "../model/resolveEntity";
import { CoreCommandSchema } from "../schema/coreCommand";
import { strictDecodeOptions } from "../schema/decodeOptions";
import { SketchRegionSchema } from "../schema/shapeDocument";
import { entityId, pointId } from "../test/idHelpers";
import { sketchFixture } from "../test/sketchFixture";
import { regionPathArea } from "../test/regionPathArea";
import { applyCoreTransaction } from "../transactions/transactionApplier";
import { rebuildClosedContours } from "./connectivity";
import { splitSquareFixture } from "../test/splitSquareFixture";
import { classifyPointInRegion, projectValidatedRegions, rebuildRegions } from "./regions";

const area = (inside: readonly string[], outside: readonly string[] = []): RegionArea => ({
  inside: inside.map((id) => ({ entityId: entityId(id) })),
  outside: outside.map((id) => ({ entityId: entityId(id) })),
});
const region = (id: string, intent: RegionArea): SketchRegion => ({
  id: unsafeBrandRegionId(id),
  area: intent,
  fill: "#ff0000",
  fillRule: "nonzero",
  // Deliberately invalid classic fields prove they do not define area intent.
  outerSeedEntityId: entityId("ignored"),
  holeSeedEntityIds: [entityId("ignored")],
});
function circles(distance = 70, count = 2) {
  return sketchFixture({
    constraints: [],
    dimensions: [],
    entities: Array.from({ length: count }, (_, index) => ({
      id: entityId(["a", "b", "c"][index]!),
      kind: "circle",
      center: { x: index * distance, y: 0 },
      radius: 60,
      construction: false,
    })),
  });
}
const lensArea = (distance: number) =>
  7200 * Math.acos(distance / 120) - (distance / 2) * Math.sqrt(14400 - distance ** 2);

// Wrong behavior: filling whole loops or flattened curves loses the three Venn areas.
describe("live arrangement area regions", () => {
  // Wrong behavior: OR clauses leave lens seams or disconnect the middle circle.
  it.each([2, 3])("merges a union of %s crossing circles into one exact outline", (count) => {
    const state = circles(70, count);
    state.regions = [
      region("union", {
        ...area(["a"]),
        alternatives: [area(["b"]), ...(count === 3 ? [area(["c"])] : [])],
      }),
    ];
    const rebuilt = rebuildRegions(state);
    expect(rebuilt.diagnostics).toEqual([]);
    expect(rebuilt.regions).toHaveLength(1);
    const outline = rebuilt.regions[0]!;
    expect(outline.d.match(/\bM\b/g)).toHaveLength(1);
    expect(outline.d.match(/\bZ\b/g)).toHaveLength(1);
    expect(outline.d.match(/\bA\b/g)).toHaveLength(count === 2 ? 2 : 4);
    expect(outline.holeContourIds).toEqual([]);
    expect(regionPathArea(outline.d)).toBeCloseTo(
      count * 3600 * Math.PI - (count - 1) * lensArea(70),
      6,
    );
    for (const x of [-30, 35, 100, ...(count === 3 ? [170] : [])]) {
      expect(classifyPointInRegion(state, state.regions[0]!.id, { x, y: 0 }).membership).toBe(
        "inside",
      );
    }
    // The boundary of A inside B is an interior point of the union.
    expect(classifyPointInRegion(state, state.regions[0]!.id, { x: 60, y: 0 }).membership).toBe(
      "inside",
    );
  });

  // Wrong behavior: command decoding drops alternatives, or shared faces go undetected.
  it("creates and updates a union beside a disjoint fill, but rejects a lens fill", () => {
    const state = circles(70, 3);
    state.points = state.points.map((point) => (point.x === 140 ? { ...point, x: 300 } : point));
    const union = { ...area(["a"]), alternatives: [area(["b"])] };
    const created = executeCommand(
      createShapeDocument(state),
      {
        type: "createRegion",
        payload: { area: union },
      },
      { commandId: "create-union", idSerialInitial: 100 },
    );
    expect(created.status).toBe("committed");
    expect(created.after.sketch.regions[0]!.area).toEqual(union);
    const disjoint = executeCommand(
      created.after,
      {
        type: "createRegion",
        payload: { area: area(["c"]) },
      },
      { commandId: "disjoint-fill", idSerialInitial: 200 },
    );
    expect(disjoint.status).toBe("committed");
    expect(rebuildRegions(disjoint.after.sketch).diagnostics).toEqual([]);
    expect(rebuildRegions(disjoint.after.sketch).regions).toHaveLength(2);
    const lens = executeCommand(
      disjoint.after,
      {
        type: "createRegion",
        payload: { area: area(["a", "b"]) },
      },
      { commandId: "conflicting-lens", idSerialInitial: 300 },
    );
    expect(lens.status).toBe("rejected");
    expect(lens.after).toEqual(disjoint.after);
    expect(lens.diagnostics[0]!.message).toContain("These fills overlap");
    const updated = executeCommand(
      disjoint.after,
      {
        type: "setRegionIntent",
        payload: {
          regionId: disjoint.after.sketch.regions[0]!.id,
          area: { ...area(["b"]), alternatives: [area(["a"])] },
        },
      },
      { commandId: "update-union", idSerialInitial: 400 },
    );
    expect(updated.status).toBe("committed");
    expect(updated.after.sketch.regions[0]!.area!.alternatives).toEqual([area(["a"])]);
    expect(regionPathArea(rebuildRegions(updated.after.sketch).regions[0]!.d)).toBeCloseTo(
      7200 * Math.PI - lensArea(70),
      6,
    );
  });

  // Wrong behavior: an alternative ignores its exclusion and conflicts with the lens fill.
  it("keeps exclusions local to each union clause", () => {
    const state = circles();
    state.regions = [
      region("crescents", { ...area(["a"], ["b"]), alternatives: [area(["b"], ["a"])] }),
      region("lens", area(["a", "b"])),
    ];
    const rebuilt = rebuildRegions(state);
    expect(rebuilt.diagnostics).toEqual([]);
    expect(
      regionPathArea(rebuilt.regions.find((r) => r.id === unsafeBrandRegionId("crescents"))!.d),
    ).toBeCloseTo(7200 * Math.PI - 2 * lensArea(70), 6);
    expect(
      classifyPointInRegion(state, unsafeBrandRegionId("crescents"), { x: 35, y: 0 }).membership,
    ).toBe("outside");
    expect(
      classifyPointInRegion(state, unsafeBrandRegionId("crescents"), { x: 100, y: 0 }).membership,
    ).toBe("inside");
  });

  it("fills both crescents and the lens exactly, tiling the circle union", () => {
    const state = circles();
    state.regions = [
      region("left", area(["a"], ["b"])),
      region("lens", area(["a", "b"])),
      region("right", area(["b"], ["a"])),
    ];
    const rebuilt = rebuildRegions(state);
    expect(rebuilt.diagnostics).toEqual([]);
    expect(rebuilt.regions).toHaveLength(3);
    const measured = Object.fromEntries(rebuilt.regions.map((r) => [r.id, regionPathArea(r.d)]));
    expect(measured.lens).toBeCloseTo(lensArea(70), 6);
    expect(measured.left).toBeCloseTo(3600 * Math.PI - lensArea(70), 6);
    expect(measured.right).toBeCloseTo(measured.left!, 6);
    expect(Object.values(measured).reduce((sum, value) => sum + value, 0)).toBeCloseTo(
      7200 * Math.PI - lensArea(70),
      6,
    );
    expect(rebuilt.regions.every((r) => r.fillRule === "nonzero")).toBe(true);
    const entities = resolveEntities(state);
    expect(
      projectValidatedRegions(state.regions, entities, rebuildClosedContours(entities).contours),
    ).toEqual(rebuilt.regions);
    expect(
      classifyPointInRegion(state, unsafeBrandRegionId("lens"), { x: 35, y: 0 }).membership,
    ).toBe("inside");
    expect(
      classifyPointInRegion(state, unsafeBrandRegionId("lens"), { x: -30, y: 0 }).membership,
    ).toBe("outside");
  });

  // Wrong behavior: selected adjacent faces retain interior seams or a nested hole.
  it.each([70, 0])(
    "drops internal boundaries when filling all of A (B distance %s)",
    (distance) => {
      const state = circles(distance);
      if (distance === 0)
        state.entities[1] = {
          ...state.entities[1]!,
          kind: "circle",
          centerPointId: state.points[1]!.id,
          radius: 20,
        };
      state.regions = [region("all-a", area(["a"]))];
      const rebuilt = rebuildRegions(state);
      expect(rebuilt.diagnostics).toEqual([]);
      expect(rebuilt.regions).toHaveLength(1);
      expect(regionPathArea(rebuilt.regions[0]!.d)).toBeCloseTo(3600 * Math.PI, 6);
      expect(rebuilt.regions[0]!.holeContourIds).toEqual([]);
      expect(rebuilt.regions[0]!.d.match(/\bA\b/g)).toHaveLength(2);
    },
  );

  // Wrong behavior: outside loops only work as contained holes, losing a crossing bite.
  it("subtracts a crossing bite with an exact arc, and a contained bite as a hole", () => {
    const state = sketchFixture({
      constraints: [],
      dimensions: [],
      weldByCoordinate: true,
      entities: [
        {
          id: entityId("top"),
          kind: "line",
          start: { x: 0, y: 0 },
          end: { x: 100, y: 0 },
          construction: false,
        },
        {
          id: entityId("right"),
          kind: "line",
          start: { x: 100, y: 0 },
          end: { x: 100, y: 100 },
          construction: false,
        },
        {
          id: entityId("bottom"),
          kind: "line",
          start: { x: 100, y: 100 },
          end: { x: 0, y: 100 },
          construction: false,
        },
        {
          id: entityId("left"),
          kind: "line",
          start: { x: 0, y: 100 },
          end: { x: 0, y: 0 },
          construction: false,
        },
        {
          id: entityId("bite"),
          kind: "circle",
          center: { x: 100, y: 50 },
          radius: 20,
          construction: false,
        },
      ],
    });
    state.regions = [region("bitten", area(["top"], ["bite"]))];
    const crossing = rebuildRegions(state);
    expect(crossing.diagnostics).toEqual([]);
    expect(regionPathArea(crossing.regions[0]!.d)).toBeCloseTo(10000 - 200 * Math.PI, 6);
    expect(crossing.regions[0]!.d).toContain("A ");
    state.points = state.points.map((p) => (p.x === 100 && p.y === 50 ? { ...p, x: 50 } : p));
    const contained = rebuildRegions(state);
    expect(regionPathArea(contained.regions[0]!.d)).toBeCloseTo(10000 - 400 * Math.PI, 6);
    expect(contained.regions[0]!.holeContourIds).toHaveLength(1);
  });

  // Wrong behavior: merging faces flattens or alters a cubic split by an unrelated line.
  it("joins cubic pieces exactly while retaining a circular hole", () => {
    const state = sketchFixture({
      constraints: [],
      dimensions: [],
      weldByCoordinate: true,
      entities: [
        {
          id: entityId("arch"),
          kind: "bezier",
          start: { x: 0, y: 0 },
          control1: { x: 0, y: 100 },
          control2: { x: 100, y: 100 },
          end: { x: 100, y: 0 },
          construction: false,
        },
        {
          id: entityId("base"),
          kind: "line",
          start: { x: 100, y: 0 },
          end: { x: 0, y: 0 },
          construction: false,
        },
        {
          id: entityId("hole"),
          kind: "circle",
          center: { x: 50, y: 40 },
          radius: 20,
          construction: false,
        },
        {
          id: entityId("divider"),
          kind: "line",
          start: { x: 50, y: -10 },
          end: { x: 50, y: 90 },
          construction: false,
        },
      ],
    });
    state.regions = [region("curved", area(["arch"], ["hole"]))];
    const rebuilt = rebuildRegions(state);
    expect(rebuilt.diagnostics).toEqual([]);
    expect(rebuilt.regions).toHaveLength(1);
    const curved = rebuilt.regions[0]!;
    expect(regionPathArea(curved.d)).toBeCloseTo(6000 - 400 * Math.PI, 6);
    expect(curved.d.match(/\bC\b/g)).toHaveLength(1);
    expect(curved.d.match(/\bA\b/g)).toHaveLength(2);
    expect(curved.entityIds).not.toContain(entityId("divider"));
    expect(curved.holeContourIds).toHaveLength(1);
  });

  // Wrong behavior: stale seeds crash rebuilding, or an empty inside set fills everything.
  it("reports a deleted seed and rejects an empty inside set at the schema boundary", () => {
    const state = circles();
    state.regions = [region("lens", { ...area(["a"]), alternatives: [area(["b"])] })];
    state.entities = state.entities.filter((e) => e.id !== entityId("b"));
    const rebuilt = rebuildRegions(state);
    expect(rebuilt.regions).toEqual([]);
    expect(rebuilt.diagnostics).toEqual([
      expect.objectContaining({ code: "region.missing-seed", entityIds: [entityId("b")] }),
    ]);
    expect(() => Schema.decodeUnknownSync(SketchRegionSchema)(region("empty", area([])))).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(SketchRegionSchema)(
        region("empty-alternative", {
          ...area(["a"]),
          alternatives: [area([])],
        }),
      ),
    ).toThrow();
  });

  // Wrong behavior: commands lose area on decode/replay, or solve leaves a cached lens path.
  it("creates, replays, moves through the solver, and replaces area intent", () => {
    const before = createShapeDocument(circles());
    const decoded = Schema.decodeUnknownSync(CoreCommandSchema)({
      type: "createRegion",
      payload: {
        area: area(["a", "b"]),
        outerSeedEntityId: "ignored",
        holeSeedEntityIds: ["ignored"],
        fillRule: "nonzero",
      },
    });
    expect("area" in decoded.payload && decoded.payload.area).toEqual(area(["a", "b"]));
    const created = executeCommand(
      before,
      Schema.decodeUnknownSync(CoreCommandSchema)(
        { type: "createRegion", payload: { area: area(["a", "b"]) } },
        strictDecodeOptions,
      ),
      { commandId: "create-area", idSerialInitial: 100 },
    );
    expect(created.status).toBe("committed");
    if (created.status !== "committed") throw new Error("Expected area creation to commit");
    expect(created.after.sketch.regions[0]!.area).toEqual(area(["a", "b"]));
    const undone = applyCoreTransaction(created.after, created.transaction, "undo");
    expect(undone).toEqual(before);
    expect(applyCoreTransaction(undone, created.transaction, "redo")).toEqual(created.after);
    const moved = executeCommand(
      created.after,
      {
        type: "moveSelection",
        payload: {
          basePoint: { x: 70, y: 0 },
          targetPoint: { x: 90, y: 0 },
          selection: [{ kind: "entity", entityId: entityId("b") }],
        },
      },
      { commandId: "move-lens", idSerialInitial: 200 },
    );
    expect(moved.status).toBe("committed");
    if (moved.status !== "committed") throw new Error("Expected lens movement to commit");
    expect(moved.solverRecords?.[0]?.status).toBe("solved");
    const lens = rebuildRegions(moved.after.sketch).regions[0]!;
    expect(regionPathArea(lens.d)).toBeCloseTo(lensArea(90), 5);
    expect(lens.d.match(/\bA\b/g)).toHaveLength(2);
    const replaced = executeCommand(
      moved.after,
      { type: "setRegionIntent", payload: { regionId: lens.id, area: area(["a"], ["b"]) } },
      { commandId: "replace-area", idSerialInitial: 300 },
    );
    expect(replaced.status).toBe("committed");
    expect(regionPathArea(rebuildRegions(replaced.after.sketch).regions[0]!.d)).toBeCloseTo(
      3600 * Math.PI - lensArea(90),
      5,
    );
    const classic = executeCommand(
      replaced.after,
      {
        type: "setRegionIntent",
        payload: {
          regionId: lens.id,
          outerSeedEntityId: entityId("a"),
          holeSeedEntityIds: [],
          fillRule: "nonzero",
        },
      },
      { commandId: "classic-intent", idSerialInitial: 400 },
    );
    expect(classic.status).toBe("committed");
    expect(classic.after.sketch.regions[0]!.area).toBeUndefined();
  });

  // Wrong behavior: export flattens the lens, exposes seams, or the sheet ignores area intent.
  const fillRules: readonly SketchRegion["fillRule"][] = ["nonzero", "evenodd"];
  it.each(fillRules)(
    "exports the lens with two arcs and %s winding in SVG and the sheet",
    (fillRule) => {
      const state = circles();
      state.regions = [{ ...region("lens", area(["a", "b"])), fillRule }];
      const svg = exportSketchSvg(state).svg;
      const exported = svg.match(/<path[^>]*\bd="([^"]+)"/);
      expect(exported).not.toBeNull();
      const parsed = parseSupportedSvgPath(exported![1]!, svgIdentityMatrix);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) throw new Error("Expected a valid lens path");
      expect(parsed.subpaths).toHaveLength(1);
      expect(parsed.subpaths[0]?.closed).toBe(true);
      expect(parsed.subpaths[0]?.segments.filter((segment) => segment.kind === "arc")).toHaveLength(
        2,
      );
      // One simple contour has identical evenodd and default nonzero interiors.
      expect(svg.match(/fill-rule="([^"]+)"/)?.[1] ?? "nonzero").toBe("nonzero");
      const scene = buildExportScene(state);
      expect(scene.objects.filter((o) => o.kind === "path" && o.regionId)).toHaveLength(1);
      const sheet = exportPresentationSvg(createShapeDocument(state));
      expect(sheet.warnings).toEqual([]);
      const filledPaths = [...sheet.svg.matchAll(/<path[^>]*\bd="([^"]+)"[^>]*>/g)].filter(
        (match) => match[0].includes(`fill-rule="${fillRule}"`),
      );
      expect(filledPaths.length).toBeGreaterThan(0);
      for (const path of filledPaths) expect(path[1]!.match(/\bA\b/g)).toHaveLength(2);
    },
  );

  // Wrong behavior: replacing a split circle leaves a dangling area seed.
  it.each([false, true])("keeps area intent through splitting and merging, union: %s", (union) => {
    const before = createShapeDocument({
      ...circles(),
      regions: [
        region("lens", union ? { ...area(["b"]), alternatives: [area(["a"])] } : area(["a", "b"])),
      ],
    });
    const split = executeCommand(
      before,
      { type: "splitEdge", payload: { entityId: entityId("a"), parameter: 0.25 } },
      { commandId: "split-area-circle", idSerialInitial: 500 },
    );
    expect(split.status).toBe("committed");
    const intent = split.after.sketch.regions[0]!.area!;
    expect((union ? intent.alternatives![0]! : intent).inside[0]!.entityId).not.toBe(entityId("a"));
    expect(regionPathArea(rebuildRegions(split.after.sketch).regions[0]!.d)).toBeCloseTo(
      union ? 7200 * Math.PI - lensArea(70) : lensArea(70),
      6,
    );
    const state = {
      ...split.after.sketch,
      points: [
        ...split.after.sketch.points,
        { ...split.after.sketch.points[1]!, id: pointId("duplicate-center") },
      ],
      entities: split.after.sketch.entities.map((e) =>
        e.kind === "circle" ? { ...e, centerPointId: pointId("duplicate-center") } : e,
      ),
    };
    const merged = executeCommand(
      createShapeDocument(state),
      {
        type: "mergePoints",
        payload: { keep: state.points[1]!.id, remove: pointId("duplicate-center") },
      },
      { commandId: "merge-area-center", idSerialInitial: 600 },
    );
    expect(merged.status).toBe("committed");
    expect(merged.after.sketch.regions[0]!.area).toEqual(split.after.sketch.regions[0]!.area);
    expect(regionPathArea(rebuildRegions(merged.after.sketch).regions[0]!.d)).toBeCloseTo(
      union ? 7200 * Math.PI - lensArea(70) : lensArea(70),
      6,
    );
  });

  // Wrong behavior: cloning only copies classic seeds or chooses the other side after reflection.
  it.each([
    { operation: "copy", union: false },
    { operation: "mirror", union: false },
    { operation: "copy", union: true },
    { operation: "mirror", union: true },
  ] as const)(
    "remaps directional area seeds during $operation, union: $union",
    ({ operation, union }) => {
      const state = splitSquareFixture();
      state.regions = [
        region("left", {
          inside: [{ entityId: entityId("middle"), direction: "reverse" }],
          outside: [],
          ...(union
            ? {
                alternatives: [
                  { inside: [{ entityId: entityId("middle"), direction: "forward" }], outside: [] },
                ],
              }
            : {}),
        }),
      ];
      state.points.push(
        { id: pointId("axis-start"), x: -10, y: 0 },
        { id: pointId("axis-end"), x: -10, y: 10 },
      );
      state.entities.push({
        id: entityId("axis"),
        kind: "line",
        startPointId: pointId("axis-start"),
        endPointId: pointId("axis-end"),
        construction: true,
      });
      const doc = createShapeDocument(state);
      const result = executeCommand(
        doc,
        operation === "copy"
          ? {
              type: "copyEntities",
              payload: {
                entityIds: state.entities.filter((e) => e.id !== entityId("axis")).map((e) => e.id),
                basePoint: { x: 0, y: 0 },
                targetPoint: { x: 30, y: 0 },
              },
            }
          : {
              type: "mirrorEntities",
              payload: {
                sourceEntityIds: state.entities
                  .filter((e) => e.id !== entityId("axis"))
                  .map((e) => e.id),
                axisEntityId: entityId("axis"),
                linked: false,
              },
            },
        { commandId: `clone-area-${operation}`, idSerialInitial: 700 },
      );
      expect(result.status).toBe("committed");
      expect(result.after.sketch.regions).toHaveLength(2);
      const cloned = result.after.sketch.regions.find((r) => r.id !== unsafeBrandRegionId("left"))!;
      expect(cloned.area!.inside[0]!.entityId).not.toBe(entityId("middle"));
      if (union)
        expect(cloned.area!.alternatives![0]!.inside[0]!.entityId).not.toBe(entityId("middle"));
      const rebuilt = rebuildRegions(result.after.sketch);
      expect(rebuilt.diagnostics).toEqual([]);
      expect(regionPathArea(rebuilt.regions.find((r) => r.id === cloned.id)!.d)).toBeCloseTo(
        union ? 100 : 40,
        6,
      );
      const split = executeCommand(
        result.after,
        {
          type: "splitEdge",
          payload: { entityId: cloned.area!.inside[0]!.entityId, parameter: 0.5 },
        },
        { commandId: `split-area-${operation}`, idSerialInitial: 800 },
      );
      expect(split.status).toBe("committed");
      expect(
        regionPathArea(
          rebuildRegions(split.after.sketch).regions.find((r) => r.id === cloned.id)!.d,
        ),
      ).toBeCloseTo(union ? 100 : 40, 6);
    },
  );
});
