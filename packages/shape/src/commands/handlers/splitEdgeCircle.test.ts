import { describe, expect, it } from "vitest";
import { createShapeDocument } from "../../model/shapeDocument";
import { resolveEntities } from "../../model/resolveEntity";
import {
  unsafeBrandDimensionId,
  unsafeBrandDimensionalConstraintId,
  unsafeBrandPointId,
  unsafeBrandRegionId,
} from "../../model/ids";
import { sketchFixture } from "../../test/sketchFixture";
import { constraintId, entityId } from "../../test/idHelpers";
import { regionPathArea } from "../../test/regionPathArea";
import { rebuildRegions } from "../../geometry/regions";
import { rebuildClosedContours } from "../../geometry/connectivity";
import { serializeContourPath } from "../../geometry/contourPaths";
import { resolvedArcSpan } from "../../geometry/arcSweep";
import { exportSketchSvg } from "../../export/svgExport";
import { applyCoreTransaction } from "../../transactions/transactionApplier";
import { executeCommand } from "../executeCommand";

function circleDocument() {
  const sketch = sketchFixture({
    constraints: [],
    dimensions: [],
    entities: [
      {
        id: entityId("circle"),
        kind: "circle",
        construction: false,
        center: { x: 0, y: 0 },
        radius: 10,
      },
    ],
  });
  return { ...createShapeDocument(sketch), sketch };
}

describe("splitEdge circles", () => {
  it.each([0, 0.25, 0.9])(
    "keeps a filled disc's area at parameter %s and exports a closed arc path",
    (parameter) => {
      const before = circleDocument();
      before.sketch.regions.push({
        id: unsafeBrandRegionId("fill"),
        outerSeedEntityId: entityId("circle"),
        holeSeedEntityIds: [],
        fill: "#ff0000",
        fillRule: "evenodd",
      });
      const result = executeCommand(
        before,
        { type: "splitEdge", payload: { entityId: entityId("circle"), parameter } },
        { commandId: "split-circle", idSerialInitial: 100 },
      );
      expect(result.status).toBe("committed");
      if (result.status !== "committed") throw new Error(result.message);
      const arcs = resolveEntities(result.after.sketch).filter((entity) => entity.kind === "arc");
      expect(arcs).toHaveLength(2);
      expect(arcs[0]!.start.x).toBeCloseTo(10 * Math.cos(2 * Math.PI * parameter), 12);
      expect(arcs[0]!.start.y).toBeCloseTo(10 * Math.sin(2 * Math.PI * parameter), 12);
      expect(arcs.map((arc) => arc.sweepDirection)).toEqual(["positive", "positive"]);
      expect(arcs.reduce((sum, arc) => sum + resolvedArcSpan(arc), 0)).toBeCloseTo(2 * Math.PI, 12);
      const regions = rebuildRegions(result.after.sketch);
      expect(regions.diagnostics).toEqual([]);
      expect(regions.regions).toHaveLength(1);
      expect(Math.abs(regionPathArea(regions.regions[0]!.d) - 100 * Math.PI)).toBeLessThan(1e-6);
      const svg = exportSketchSvg(result.after.sketch, { clean: false, precision: 12, padding: 0 });
      const exportedPath = svg.svg.match(/ d="([^"]+)"/)?.[1];
      if (!exportedPath) throw new Error("Expected exported fill path");
      expect(exportedPath).toMatch(/A .* A .* Z$/);
      expect(regions.regions[0]!.d).toMatch(/A .* A .* Z$/);
      expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
    },
  );

  it("joins both ends of a cubic to a circle and traces exactly two faces with the disc's total area", () => {
    const before = createShapeDocument(
      sketchFixture({
        constraints: [],
        dimensions: [],
        entities: [
          {
            id: entityId("circle"),
            kind: "circle",
            construction: false,
            center: { x: 0, y: 0 },
            radius: 10,
          },
          {
            id: entityId("curve"),
            kind: "bezier",
            construction: false,
            start: { x: 10, y: 0 },
            control1: { x: -4, y: -4 },
            control2: { x: 4, y: -4 },
            end: { x: 0, y: -10 },
          },
        ],
      }),
    );
    const curve = before.sketch.entities.find((entity) => entity.kind === "bezier");
    if (curve?.kind !== "bezier") throw new Error("Expected curve");
    const first = executeCommand(
      before,
      {
        type: "splitEdge",
        payload: { entityId: entityId("circle"), parameter: 0, splitPointId: curve.startPointId },
      },
      { commandId: "first", idSerialInitial: 100 },
    );
    expect(first.status).toBe("committed");
    const arcs = first.after.sketch.entities.filter((entity) => entity.kind === "arc");
    expect(arcs).toHaveLength(2);
    // The fallback's second semicircle travels from π to 2π; 3π/2 is its midpoint.
    const second = executeCommand(
      first.after,
      {
        type: "splitEdge",
        payload: { entityId: arcs[1]!.id, parameter: 0.5, splitPointId: curve.endPointId },
      },
      { commandId: "second", idSerialInitial: 200 },
    );
    expect(second.status).toBe("committed");
    const entities = resolveEntities(second.after.sketch);
    expect(entities.filter((entity) => entity.kind === "arc")).toHaveLength(3);
    const topology = rebuildClosedContours(entities);
    expect(topology.diagnostics).toEqual([]);
    expect(topology.contours).toHaveLength(2);
    const areas = topology.contours.map((contour) => {
      expect(contour.kind).toBe("cycle");
      expect(contour.entityIds).toContain(curve.id);
      expect(contour.pointIds[0]).toBe(contour.pointIds.at(-1));
      const path = serializeContourPath(contour, entities);
      if (!path) throw new Error("Expected face path");
      return regionPathArea(path);
    });
    expect(areas.every((area) => area > 0)).toBe(true);
    expect(Math.abs(areas.reduce((sum, area) => sum + area, 0) - 100 * Math.PI)).toBeLessThan(1e-6);
    expect(second.after.sketch.points.find((point) => point.id === curve.startPointId)).toEqual(
      before.sketch.points.find((point) => point.id === curve.startPointId),
    );
  });

  it.each(["radius", "diameter"] as const)(
    "keeps a driving %s dimension and concentric relation after splitting",
    (type) => {
      const before = circleDocument();
      const dimensionId = unsafeBrandDimensionId("dimension");
      const radialId = unsafeBrandDimensionalConstraintId("radial");
      before.sketch.constraints.push({
        id: radialId,
        type,
        mode: "driving",
        value: type === "radius" ? 10 : 20,
        targets: [{ kind: "entity", entityId: entityId("circle") }],
      });
      before.sketch.dimensions.push({ id: dimensionId, constraintId: radialId });
      const other = sketchFixture({
        constraints: [],
        dimensions: [],
        entities: [
          {
            id: entityId("other"),
            kind: "circle",
            construction: true,
            center: { x: 0, y: 0 },
            radius: 2,
          },
        ],
      });
      before.sketch.points.push(...other.points);
      before.sketch.entities.push(...other.entities);
      before.sketch.constraints.push({
        id: constraintId("concentric"),
        type: "concentric",
        targets: [
          { kind: "entity", entityId: entityId("circle") },
          { kind: "entity", entityId: entityId("other") },
        ],
      });
      const split = executeCommand(
        before,
        { type: "splitEdge", payload: { entityId: entityId("circle"), parameter: 0.25 } },
        { commandId: "dimension-split", idSerialInitial: 100 },
      );
      expect(split.status).toBe("committed");
      const arcs = split.after.sketch.entities.filter((entity) => entity.kind === "arc");
      expect(
        split.after.sketch.constraints.find((constraint) => constraint.id === radialId),
      ).toMatchObject({ targets: [{ kind: "entity", entityId: arcs[0]!.id }] });
      expect(
        split.after.sketch.constraints.find((constraint) => constraint.id === "concentric"),
      ).toMatchObject({
        targets: [
          { kind: "entity", entityId: arcs[0]!.id },
          { kind: "entity", entityId: entityId("other") },
        ],
      });
      const edited = executeCommand(
        split.after,
        { type: "editDimension", payload: { dimensionId, value: type === "radius" ? 15 : 30 } },
        { commandId: "edit-radius", idSerialInitial: 200 },
      );
      expect(edited.status).toBe("committed");
      const resolved = resolveEntities(edited.after.sketch).filter(
        (entity) => entity.kind === "arc",
      );
      expect(resolved).toHaveLength(2);
      for (const arc of resolved) expect(arc.radius).toBeCloseTo(15, 6);
    },
  );

  it("rejects an existing point off the circle without changing the document", () => {
    const before = circleDocument();
    const splitPointId = unsafeBrandPointId("off-circle");
    before.sketch.points.push({ id: splitPointId, x: 5, y: 0 });
    const result = executeCommand(
      before,
      { type: "splitEdge", payload: { entityId: entityId("circle"), parameter: 0, splitPointId } },
      { commandId: "reject", idSerialInitial: 100 },
    );
    expect(result).toMatchObject({
      status: "rejected",
      after: before,
      message: "Existing split point is not on the requested edge parameter",
    });
  });

  it.each([-0.1, 1, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects invalid circle parameter %s",
    (parameter) => {
      const before = circleDocument();
      const result = executeCommand(
        before,
        { type: "splitEdge", payload: { entityId: entityId("circle"), parameter } },
        { commandId: "invalid", idSerialInitial: 100 },
      );
      expect(result).toMatchObject({ status: "rejected", after: before });
    },
  );
});
