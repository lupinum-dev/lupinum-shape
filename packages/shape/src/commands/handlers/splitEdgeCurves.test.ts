import { describe, expect, it } from "vitest";
import { createShapeDocument } from "../../model/shapeDocument";
import { getResolvedEntity, resolveEntities } from "../../model/resolveEntity";
import { unsafeBrandPointId, unsafeBrandRegionId } from "../../model/ids";
import { sketchFixture } from "../../test/sketchFixture";
import { constraintId, entityId } from "../../test/idHelpers";
import { regionPathArea } from "../../test/regionPathArea";
import { rebuildRegions } from "../../geometry/regions";
import { cubicBezierPoint, pointAtAngle } from "../../geometry/transforms";
import { distance } from "../../geometry/vector";
import { resolvedArcSpan } from "../../geometry/arcSweep";
import { continuityDiagnostic } from "../../constraints/continuityDiagnostics";
import { applyCoreTransaction } from "../../transactions/transactionApplier";
import { executeCommand } from "../executeCommand";

function arcDocument(endAngle = Math.PI) {
  const state = sketchFixture({
    constraints: [],
    dimensions: [],
    weldByCoordinate: true,
    entities: [
      {
        id: entityId("source"),
        kind: "arc",
        construction: false,
        center: { x: 0, y: 0 },
        radius: 10,
        startAngle: 0,
        endAngle,
      },
      {
        id: entityId("chord"),
        kind: "line",
        construction: false,
        start: pointAtAngle({ x: 0, y: 0 }, 10, endAngle),
        end: { x: 10, y: 0 },
      },
    ],
  });
  state.regions.push({
    id: unsafeBrandRegionId("fill"),
    outerSeedEntityId: entityId("source"),
    holeSeedEntityIds: [],
    fill: "#ff0000",
    fillRule: "evenodd",
  });
  return createShapeDocument(state);
}

describe("splitEdge curves", () => {
  it.each([Math.PI, -Math.PI, 1.5 * Math.PI])(
    "splits directed arc sweep %s without changing the rendered region area",
    (angle) => {
      const before = arcDocument(angle);
      const source = getResolvedEntity(before.sketch, entityId("source"));
      if (source?.kind !== "arc") throw new Error("Expected arc");
      const beforeRegions = rebuildRegions(before.sketch);
      expect(beforeRegions.diagnostics).toEqual([]);
      const result = executeCommand(
        before,
        { type: "splitEdge", payload: { entityId: source.id, parameter: 0.25 } },
        { commandId: "arc-split", idSerialInitial: 100 },
      );
      expect(result.status).toBe("committed");
      if (result.status !== "committed") throw new Error(result.message);
      const halves = resolveEntities(result.after.sketch).filter((entity) => entity.kind === "arc");
      expect(halves).toHaveLength(2);
      expect(halves[0]!.endPointId).toBe(halves[1]!.startPointId);
      expect(halves.map((arc) => arc.sweepDirection)).toEqual([
        source.sweepDirection,
        source.sweepDirection,
      ]);
      expect(halves.reduce((sum, arc) => sum + resolvedArcSpan(arc), 0)).toBeCloseTo(
        resolvedArcSpan(source),
        12,
      );
      expect(resolvedArcSpan(halves[0]!)).toBeCloseTo(resolvedArcSpan(source) * 0.25, 12);
      for (const arc of halves)
        for (const point of [arc.start, arc.end])
          expect(distance(arc.center, point)).toBeCloseTo(10, 12);
      const afterRegions = rebuildRegions(result.after.sketch);
      expect(afterRegions.diagnostics).toEqual([]);
      expect(
        Math.abs(
          regionPathArea(afterRegions.regions[0]!.d) - regionPathArea(beforeRegions.regions[0]!.d),
        ),
      ).toBeLessThan(1e-6);
      expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
    },
  );

  it("welds to an explicit arc point and preserves its corner data", () => {
    const base = arcDocument();
    const splitPointId = unsafeBrandPointId("weld");
    const point = {
      id: splitPointId,
      ...pointAtAngle({ x: 0, y: 0 }, 10, Math.PI / 4),
      corner: { radius: 2 },
    };
    const before = { ...base, sketch: { ...base.sketch, points: [...base.sketch.points, point] } };
    const result = executeCommand(
      before,
      {
        type: "splitEdge",
        payload: { entityId: entityId("source"), parameter: 0.25, splitPointId },
      },
      { commandId: "weld", idSerialInitial: 100 },
    );
    expect(result.status).toBe("committed");
    expect(result.after.sketch.points).toHaveLength(before.sketch.points.length);
    const halves = result.after.sketch.entities.filter((entity) => entity.kind === "arc");
    expect(
      halves
        .map((arc) => [arc.startPointId, arc.endPointId])
        .flat()
        .filter((id) => id === splitPointId),
    ).toHaveLength(2);
    expect(result.after.sketch.points.find((point) => point.id === splitPointId)).toMatchObject({
      corner: { radius: 2 },
    });
  });

  it("splits a cubic exactly and keeps G1 continuity after moving an outer control point", () => {
    const before = createShapeDocument(
      sketchFixture({
        constraints: [],
        dimensions: [],
        entities: [
          {
            id: entityId("source"),
            kind: "bezier",
            construction: false,
            start: { x: 0, y: 0 },
            control1: { x: 4, y: 12 },
            control2: { x: 8, y: -6 },
            end: { x: 14, y: 0 },
          },
        ],
      }),
    );
    const source = getResolvedEntity(before.sketch, entityId("source"));
    if (source?.kind !== "bezier") throw new Error("Expected bezier");
    const result = executeCommand(
      before,
      { type: "splitEdge", payload: { entityId: source.id, parameter: 0.3 } },
      { commandId: "cubic-split", idSerialInitial: 100 },
    );
    expect(result.status).toBe("committed");
    if (result.status !== "committed") throw new Error(result.message);
    const halves = resolveEntities(result.after.sketch).filter(
      (entity) => entity.kind === "bezier",
    );
    expect(halves).toHaveLength(2);
    let deviation = 0;
    for (let i = 0; i <= 100; i++) {
      const t = i / 100;
      deviation = Math.max(
        deviation,
        distance(cubicBezierPoint(halves[0]!, t), cubicBezierPoint(source, 0.3 * t)),
        distance(cubicBezierPoint(halves[1]!, t), cubicBezierPoint(source, 0.3 + 0.7 * t)),
      );
    }
    expect(deviation).toBeLessThan(1e-9);
    const moved = executeCommand(
      result.after,
      {
        type: "moveSelection",
        payload: {
          basePoint: halves[0]!.control1,
          targetPoint: { x: halves[0]!.control1.x + 2, y: halves[0]!.control1.y + 1 },
          selection: [{ kind: "point", pointId: halves[0]!.control1PointId }],
        },
      },
      { commandId: "move-control", idSerialInitial: 200 },
    );
    expect(moved.status).toBe("committed");
    const tangent = moved.after.sketch.constraints.find(
      (constraint) => constraint.type === "tangent",
    );
    if (!tangent || tangent.type !== "tangent") throw new Error("Expected join tangent");
    expect(continuityDiagnostic(moved.after.sketch, tangent)?.tangentMatched).toBe(true);
    const movedHalf = getResolvedEntity(moved.after.sketch, halves[0]!.id);
    if (movedHalf?.kind !== "bezier") throw new Error("Expected moved curve");
    expect(distance(movedHalf.control1, halves[0]!.control1)).toBeGreaterThan(1);
    const movedJoin = executeCommand(
      moved.after,
      {
        type: "moveSelection",
        payload: {
          basePoint: movedHalf.control2,
          targetPoint: { x: movedHalf.control2.x + 1, y: movedHalf.control2.y + 2 },
          selection: [{ kind: "point", pointId: movedHalf.control2PointId }],
        },
      },
      { commandId: "move-join-control", idSerialInitial: 300 },
    );
    expect(movedJoin.status).toBe("committed");
    expect(continuityDiagnostic(movedJoin.after.sketch, tangent)?.tangentMatched).toBe(true);
    expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
  });

  it("carries arc radius intent and drops unsafe constraints with warnings", () => {
    const base = arcDocument();
    const before = {
      ...base,
      sketch: {
        ...base.sketch,
        constraints: [
          {
            id: constraintId("radius"),
            type: "radius" as const,
            mode: "driving" as const,
            value: 10,
            targets: [{ kind: "entity" as const, entityId: entityId("source") }] as const,
          },
          {
            id: constraintId("fixed"),
            type: "fixed" as const,
            targets: [{ kind: "entity" as const, entityId: entityId("source") }] as const,
          },
        ],
      },
    };
    const result = executeCommand(
      before,
      { type: "splitEdge", payload: { entityId: entityId("source"), parameter: 0.25 } },
      { commandId: "radius-split", idSerialInitial: 100 },
    );
    expect(result.status).toBe("committed");
    expect(result.after.sketch.constraints.map((constraint) => constraint.type)).toEqual([
      "radius",
      "equal",
    ]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "split.constraint-omitted",
        constraintId: "fixed",
        severity: "warning",
      }),
    );
  });

  it.each([
    { kind: "arc", node: "arcStart", half: 0, point: { x: 10, y: 0 }, lineEnd: { x: 10, y: 5 } },
    { kind: "arc", node: "arcEnd", half: 1, point: { x: -10, y: 0 }, lineEnd: { x: -10, y: -5 } },
    { kind: "bezier", node: "start", half: 0, point: { x: 0, y: 0 }, lineEnd: { x: 5, y: 0 } },
    { kind: "bezier", node: "end", half: 1, point: { x: 10, y: 0 }, lineEnd: { x: 15, y: 0 } },
  ] as const)(
    "keeps $kind $node tangent incidence on its owning half",
    ({ kind, node, half, point, lineEnd }) => {
      const before = createShapeDocument(
        sketchFixture({
          constraints: [
            {
              id: constraintId("endpoint"),
              type: "tangent",
              targets: [
                { kind: "node", entityId: entityId("source"), node },
                { kind: "node", entityId: entityId("other"), node: "start" },
              ],
            },
          ],
          dimensions: [],
          weldByCoordinate: true,
          entities: [
            kind === "arc"
              ? {
                  id: entityId("source"),
                  kind,
                  construction: false,
                  center: { x: 0, y: 0 },
                  radius: 10,
                  startAngle: 0,
                  endAngle: Math.PI,
                }
              : {
                  id: entityId("source"),
                  kind,
                  construction: false,
                  start: { x: 0, y: 0 },
                  control1: { x: 3, y: 0 },
                  control2: { x: 7, y: 0 },
                  end: { x: 10, y: 0 },
                },
            {
              id: entityId("other"),
              kind: "line",
              construction: false,
              start: point,
              end: lineEnd,
            },
          ],
        }),
      );
      const result = executeCommand(
        before,
        { type: "splitEdge", payload: { entityId: entityId("source"), parameter: 0.3 } },
        { commandId: "endpoint", idSerialInitial: 100 },
      );
      expect(result.status).toBe("committed");
      if (result.status !== "committed") throw new Error(result.message);
      const halves = result.after.sketch.entities.filter((entity) => entity.kind === kind);
      expect(
        result.after.sketch.constraints.find((constraint) => constraint.id === "endpoint"),
      ).toMatchObject({
        targets: [
          { kind: "node", entityId: halves[half]!.id, node },
          { kind: "node", entityId: entityId("other"), node: "start" },
        ],
      });
    },
  );

  it("splits a cubic that passes through its start without mistaking it for a short edge", () => {
    const before = createShapeDocument(
      sketchFixture({
        constraints: [],
        dimensions: [],
        entities: [
          {
            id: entityId("source"),
            kind: "bezier",
            construction: false,
            start: { x: 0, y: 0 },
            control1: { x: 12, y: 8 },
            control2: { x: -12, y: -8 },
            end: { x: 0, y: 0 },
          },
        ],
      }),
    );
    const result = executeCommand(
      before,
      { type: "splitEdge", payload: { entityId: entityId("source"), parameter: 0.5 } },
      { commandId: "loop-split", idSerialInitial: 100 },
    );
    expect(result.status).toBe("committed");
    expect(result.after.sketch.entities).toHaveLength(2);
  });

  it("rejects a full ellipse", () => {
    const before = createShapeDocument(
      sketchFixture({
        constraints: [],
        dimensions: [],
        entities: [
          {
            id: entityId("source"),
            kind: "ellipse",
            construction: false,
            center: { x: 0, y: 0 },
            radiusX: 10,
            radiusY: 5,
          },
        ],
      }),
    );
    const result = executeCommand(
      before,
      { type: "splitEdge", payload: { entityId: entityId("source"), parameter: 0.5 } },
      { commandId: "reject", idSerialInitial: 100 },
    );
    expect(result).toMatchObject({
      status: "rejected",
      message: "Split needs an edge with two ends; a full circle has none",
      after: before,
    });
  });
});
