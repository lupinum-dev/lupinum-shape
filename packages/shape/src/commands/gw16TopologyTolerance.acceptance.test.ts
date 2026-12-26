import { describe, expect, it } from "vitest";
import { rebuildClosedContours } from "../geometry/connectivity";
import {
  modelGeometryDegeneracyTolerance,
  modelMinimumIntentionalFeature,
  modelParameterTolerance,
} from "../geometry/numericPolicy";
import { intersectLineSegments } from "../geometry/segmentIntersections";
import { createShapeDocument } from "../model/shapeDocument";
import { resolveEntities } from "../model/resolveEntity";
import { sketchFixture } from "../test/sketchFixture";
import { entityId } from "../test/idHelpers";
import { adoptedMetamorphicTransforms } from "../test/adoptedMetamorphicTransforms";
import type { ShapeDocument } from "../model/shapeDocument";
import type { SketchPoint } from "../model/point";
import type { CoreResult } from "./coreResult";
import { executeCommand } from "./executeCommand";

describe("GW-16 command-level topology and tolerance acceptance", () => {
  it("rejects zero and sub-degeneracy Lines atomically with one stable diagnostic", () => {
    const exactPoint = { x: 0, y: 0 };
    const zeroMessages = new Set<string>();
    for (const transform of adoptedMetamorphicTransforms([exactPoint])) {
      const point = transform.map(exactPoint);
      const before = emptyDocument();
      const result = executeCommand(before, createLineCommand(point, point), {
        commandId: `gw16-zero:${transform.id}`,
        idSerialInitial: 1,
      });
      assertAtomicRejection(before, result, "Line length too small");
      zeroMessages.add(result.diagnostics[0]?.message ?? "");
    }
    expect([...zeroMessages]).toEqual(["Line length too small"]);

    const subDegenerate = [
      { x: 0, y: 0 },
      { x: modelGeometryDegeneracyTolerance / 2, y: 0 },
    ] as const;
    const subMessages = new Set<string>();
    const transforms = adoptedMetamorphicTransforms(subDegenerate).filter((transform) =>
      transform.id.startsWith("scale=1:"),
    );
    expect(transforms).toHaveLength(20);
    for (const transform of transforms) {
      const before = emptyDocument();
      const result = executeCommand(
        before,
        createLineCommand(transform.map(subDegenerate[0]), transform.map(subDegenerate[1])),
        { commandId: `gw16-sub:${transform.id}`, idSerialInitial: 1 },
      );
      assertAtomicRejection(before, result, "Line length too small");
      subMessages.add(result.diagnostics[0]?.message ?? "");
    }
    expect([...subMessages]).toEqual(["Line length too small"]);
  });

  it("keeps coordinate-coincident fresh PointIds explicitly disconnected", () => {
    const points = [
      { x: -2, y: 0 },
      { x: 0, y: 0 },
      { x: 2, y: 0 },
    ] as const;
    for (const transform of adoptedMetamorphicTransforms(points)) {
      const first = executeCommand(
        emptyDocument(),
        createLineCommand(transform.map(points[0]), transform.map(points[1])),
        { commandId: `gw16-coincident-a:${transform.id}`, idSerialInitial: 1 },
      );
      expect(first.status, transform.id).toBe("committed");
      const second = executeCommand(
        first.after,
        createLineCommand(transform.map(points[1]), transform.map(points[2])),
        { commandId: `gw16-coincident-b:${transform.id}`, idSerialInitial: 4 },
      );
      expect(second.status, transform.id).toBe("committed");
      expect(second.after.sketch.points).toHaveLength(4);
      const lines = resolveEntities(second.after.sketch);
      expect(lines).toHaveLength(2);
      const firstEnd = lines[0]?.kind === "line" ? lines[0].end : null;
      const secondStart = lines[1]?.kind === "line" ? lines[1].start : null;
      expect(firstEnd, transform.id).toEqual(secondStart);
      expect(lines[0]?.kind === "line" ? lines[0].endPointId : null).not.toBe(
        lines[1]?.kind === "line" ? lines[1].startPointId : null,
      );
      const connectivity = rebuildClosedContours(lines);
      expect(connectivity.contours, transform.id).toEqual([]);
      expect(
        connectivity.diagnostics.map((diagnostic) => diagnostic.code),
        transform.id,
      ).toEqual(["open", "open"]);
    }
  });

  it("classifies overlapping Lines without welding, splitting, or silent repair", () => {
    const points = [
      { x: -2, y: 0 },
      { x: 1, y: 0 },
      { x: -1, y: 0 },
      { x: 2, y: 0 },
    ] as const;
    for (const transform of adoptedMetamorphicTransforms(points)) {
      const first = executeCommand(
        emptyDocument(),
        createLineCommand(transform.map(points[0]), transform.map(points[1])),
        { commandId: `gw16-overlap-a:${transform.id}`, idSerialInitial: 1 },
      );
      const second = executeCommand(
        first.after,
        createLineCommand(transform.map(points[2]), transform.map(points[3])),
        { commandId: `gw16-overlap-b:${transform.id}`, idSerialInitial: 4 },
      );
      expect([first.status, second.status], transform.id).toEqual(["committed", "committed"]);
      expect(second.after.sketch.points).toHaveLength(4);
      expect(second.after.sketch.entities).toHaveLength(2);
      const lines = resolveEntities(second.after.sketch);
      const firstLine = lines[0];
      const secondLine = lines[1];
      if (firstLine?.kind !== "line" || secondLine?.kind !== "line")
        throw new Error("Expected two resolved Lines");
      const classification = intersectLineSegments(firstLine, secondLine);
      expect(classification.kind, transform.id).toBe("overlap");
      expect(intersectLineSegments(firstLine, secondLine), transform.id).toEqual(classification);
    }
  });

  it("rejects a self-intersecting Region before mutation across the adopted envelope", () => {
    const bowtie = [
      { x: -2, y: -2 },
      { x: 2, y: 2 },
      { x: -1, y: 2 },
      { x: 2, y: -2 },
    ] as const;
    const messages = new Set<string>();
    for (const transform of adoptedMetamorphicTransforms(bowtie)) {
      const points = bowtie.map(transform.map);
      const before = polygonDocument(points);
      const result = executeCommand(
        before,
        {
          type: "createRegion",
          payload: {
            fillRule: "evenodd",
            holeSeedEntityIds: [],
            outerSeedEntityId: entityId("edge-1"),
          },
        },
        { commandId: `gw16-bowtie:${transform.id}`, idSerialInitial: 20 },
      );
      assertAtomicRejection(
        before,
        result,
        "Region contour self-intersects or touches",
        transform.id,
      );
      expect(result.diagnostics[0], transform.id).toMatchObject({
        code: "invalid-region",
        severity: "error",
      });
      messages.add(result.diagnostics[0]?.message ?? "");
    }
    expect([...messages]).toEqual(["Region contour self-intersects or touches"]);
  });

  it("keeps split endpoint and minimum-feature decisions atomic and deterministic", () => {
    const source = [
      { x: -1, y: 0 },
      { x: 1, y: 0 },
    ] as const;
    for (const transform of adoptedMetamorphicTransforms(source)) {
      const before = lineDocument(transform.map(source[0]), transform.map(source[1]));
      for (const parameter of [0, modelParameterTolerance / 2, 1]) {
        const result = executeCommand(
          before,
          { type: "splitEdge", payload: { entityId: entityId("source"), parameter } },
          { commandId: `gw16-split-end:${transform.id}:${parameter}`, idSerialInitial: 10 },
        );
        assertAtomicRejection(
          before,
          result,
          "Split parameter must be strictly inside the edge",
          transform.id,
        );
      }

      const transformed = source.map(transform.map);
      const length = Math.hypot(
        transformed[1]!.x - transformed[0]!.x,
        transformed[1]!.y - transformed[0]!.y,
      );
      const belowFeatureParameter = modelMinimumIntentionalFeature / length / 2;
      if (belowFeatureParameter > modelParameterTolerance) {
        const result = executeCommand(
          before,
          {
            type: "splitEdge",
            payload: { entityId: entityId("source"), parameter: belowFeatureParameter },
          },
          { commandId: `gw16-split-small:${transform.id}`, idSerialInitial: 10 },
        );
        assertAtomicRejection(
          before,
          result,
          "Split would create a segment below the supported minimum feature",
          transform.id,
        );
      }

      const supportedParameter = (modelMinimumIntentionalFeature * 4) / length;
      if (supportedParameter <= modelParameterTolerance || supportedParameter >= 0.5) continue;
      const command = {
        type: "splitEdge" as const,
        payload: { entityId: entityId("source"), parameter: supportedParameter },
      };
      const first = executeCommand(before, command, {
        commandId: `gw16-split-ok:${transform.id}`,
        idSerialInitial: 10,
      });
      const repeated = executeCommand(before, command, {
        commandId: `gw16-split-ok:${transform.id}`,
        idSerialInitial: 10,
      });
      expect(first.status, transform.id).toBe("committed");
      expect(repeated, transform.id).toEqual(first);
      expect(first.after.sketch.points).toHaveLength(3);
      expect(
        first.after.sketch.entities.map((entity) => entity.id),
        transform.id,
      ).toEqual([entityId("e11"), entityId("e12")]);
    }
  });
});

function emptyDocument() {
  return createShapeDocument(
    sketchFixture({ constraints: [], dimensions: [], entities: [], regions: [] }),
  );
}

function createLineCommand(start: SketchPoint, end: SketchPoint) {
  return {
    type: "createLine" as const,
    payload: {
      construction: false,
      end: { kind: "new" as const, point: end },
      start: { kind: "new" as const, point: start },
    },
  };
}

function polygonDocument(points: readonly SketchPoint[]) {
  return createShapeDocument(
    sketchFixture({
      constraints: [],
      dimensions: [],
      regions: [],
      weldByCoordinate: true,
      entities: points.map((start, index) => ({
        construction: false,
        end: points[(index + 1) % points.length]!,
        id: entityId(`edge-${index + 1}`),
        kind: "line" as const,
        start,
      })),
    }),
  );
}

function lineDocument(start: SketchPoint, end: SketchPoint) {
  return createShapeDocument(
    sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [{ construction: false, end, id: entityId("source"), kind: "line", start }],
      regions: [],
    }),
  );
}

function assertAtomicRejection(
  before: ShapeDocument,
  result: CoreResult,
  expectedMessage: string,
  context?: string,
) {
  expect(result.status).toBe("rejected");
  expect(result.after).toBe(before);
  expect(result.transaction).toBeNull();
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]?.message, context).toBe(expectedMessage);
}
