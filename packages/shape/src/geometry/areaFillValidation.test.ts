import { describe, expect, it } from "vitest";
import { executeCommand } from "../commands/executeCommand";
import { createShapeDocument } from "../model/shapeDocument";
import type { SketchRegion } from "../model/region";
import { unsafeBrandRegionId } from "../model/ids";
import { entityId } from "../test/idHelpers";
import { sketchFixture } from "../test/sketchFixture";
import { classifyPointInRegion, evaluateRegionIntent, rebuildRegions } from "./regions";

const vennAreas = [
  { inside: [{ entityId: entityId("A") }], outside: [{ entityId: entityId("B") }] },
  { inside: [{ entityId: entityId("B") }], outside: [{ entityId: entityId("A") }] },
  { inside: [{ entityId: entityId("A") }, { entityId: entityId("B") }], outside: [] },
] satisfies NonNullable<SketchRegion["area"]>[];

function crossingCircles() {
  return createShapeDocument(
    sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          id: entityId("A"),
          kind: "circle",
          center: { x: 75, y: 70 },
          radius: 60,
          construction: false,
        },
        {
          id: entityId("B"),
          kind: "circle",
          center: { x: 145, y: 70 },
          radius: 60,
          construction: false,
        },
      ],
    }),
  );
}

describe("area fill face validation", () => {
  // Crossing source contours must not prevent adjacent fills from coexisting.
  it.each([
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ])("creates all three Venn areas in order %s, %s, %s", (...order) => {
    let document = crossingCircles();
    for (const index of order) {
      const result = executeCommand(
        document,
        {
          type: "createRegion",
          payload: { area: vennAreas[index]! },
        },
        { commandId: `venn-${index}`, idSerialInitial: 100 + index },
      );
      expect(result.status).toBe("committed");
      document = result.after;
      const id = document.sketch.regions.at(-1)!.id;
      const point = [
        { x: 50, y: 70 },
        { x: 170, y: 70 },
        { x: 110, y: 70 },
      ][index]!;
      expect(classifyPointInRegion(document.sketch, id, point).membership).toBe("inside");
    }
    expect(rebuildRegions(document.sketch).diagnostics).toEqual([]);
    expect(rebuildRegions(document.sketch).regions).toHaveLength(3);
  });

  // Duplicate intent used to render two fills on the same arrangement face.
  it("rejects a second lens fill and identifies both overlapping regions", () => {
    const first = executeCommand(
      crossingCircles(),
      {
        type: "createRegion",
        payload: { area: vennAreas[2]! },
      },
      { commandId: "lens", idSerialInitial: 100 },
    );
    expect(first.status).toBe("committed");
    const second = executeCommand(
      first.after,
      {
        type: "createRegion",
        payload: { area: vennAreas[2]! },
      },
      { commandId: "duplicate-lens", idSerialInitial: 101 },
    );
    expect(second.status).toBe("rejected");
    expect(second.after).toEqual(first.after);
    expect(second.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining("These fills overlap; each area can have one fill"),
        }),
      ]),
    );
    const evaluation = evaluateRegionIntent(first.after.sketch, {
      area: vennAreas[2]!,
      outerSeedEntityId: entityId("A"),
      holeSeedEntityIds: [],
      fillRule: "evenodd",
    });
    expect(evaluation.valid).toBe(false);
    expect(evaluation.diagnostics[0]?.message).toContain("r100");
    const existing = first.after.sketch.regions[0]!;
    const rebuilt = rebuildRegions({
      ...first.after.sketch,
      regions: [existing, { ...existing, id: unsafeBrandRegionId("duplicate") }],
    });
    expect(rebuilt.regions).toEqual([]);
    expect(rebuilt.diagnostics.map((diagnostic) => diagnostic.regionId)).toEqual([
      "duplicate",
      "r100",
    ]);
  });

  // A classic hole has no fill, even though it is inside the outer contour.
  it("allows an area fill inside a classic region's hole", () => {
    const document = createShapeDocument(
      sketchFixture({
        constraints: [],
        dimensions: [],
        entities: [
          {
            id: entityId("outer"),
            kind: "circle",
            center: { x: 0, y: 0 },
            radius: 60,
            construction: false,
          },
          {
            id: entityId("hole"),
            kind: "circle",
            center: { x: 0, y: 0 },
            radius: 20,
            construction: false,
          },
        ],
      }),
    );
    const classic = executeCommand(
      document,
      {
        type: "createRegion",
        payload: {
          outerSeedEntityId: entityId("outer"),
          holeSeedEntityIds: [entityId("hole")],
          fillRule: "evenodd",
        },
      },
      { commandId: "ring", idSerialInitial: 100 },
    );
    expect(classic.status).toBe("committed");
    const area = executeCommand(
      classic.after,
      {
        type: "createRegion",
        payload: { area: { inside: [{ entityId: entityId("hole") }], outside: [] } },
      },
      { commandId: "hole-fill", idSerialInitial: 101 },
    );
    expect(area.status).toBe("committed");
    expect(rebuildRegions(area.after.sketch).diagnostics).toEqual([]);
    expect(rebuildRegions(area.after.sketch).regions).toHaveLength(2);
  });

  // The circle crosses a classic boundary, but only its outside part is filled.
  it.each([false, true])(
    "allows a classic square and an outside bite, area first: %s",
    (areaFirst) => {
      let document = createShapeDocument(
        sketchFixture({
          constraints: [],
          dimensions: [],
          weldByCoordinate: true,
          entities: [
            {
              id: entityId("bottom"),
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
              id: entityId("top"),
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
              radius: 30,
              construction: false,
            },
          ],
        }),
      );
      const classic = {
        outerSeedEntityId: entityId("bottom"),
        holeSeedEntityIds: [],
        fillRule: "evenodd",
      } as const;
      const area = {
        area: {
          inside: [{ entityId: entityId("bite") }],
          outside: [{ entityId: entityId("bottom") }],
        },
      };
      for (const [index, payload] of (areaFirst ? [area, classic] : [classic, area]).entries()) {
        const result = executeCommand(
          document,
          { type: "createRegion", payload },
          { commandId: `bite-${index}`, idSerialInitial: 100 + index },
        );
        expect(result.status).toBe("committed");
        document = result.after;
      }
      expect(rebuildRegions(document.sketch).diagnostics).toEqual([]);
      expect(rebuildRegions(document.sketch).regions).toHaveLength(2);
      // Removing the outside exclusion really overlaps the square and must fail.
      expect(
        evaluateRegionIntent(document.sketch, {
          area: { inside: [{ entityId: entityId("bite") }], outside: [] },
          outerSeedEntityId: entityId("bite"),
          holeSeedEntityIds: [],
          fillRule: "evenodd",
          replacingRegionId: document.sketch.regions.find((region) => region.area)!.id,
        }).valid,
      ).toBe(false);
    },
  );
});
