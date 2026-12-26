import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { analyzeSketchFreedom } from "../../constraints/analyzeSketchFreedom";
import { solveSketchConstraints } from "../../constraints/solver/solveSketchConstraints";
import { validateSketchStructure } from "../../constraints/validate";
import { rebuildClosedContours } from "../../geometry/connectivity";
import { classifyPointInRegion, rebuildRegions } from "../../geometry/regions";
import { mirrorPoint } from "../../geometry/transforms";
import { constraintTargets } from "../../model/constraint";
import {
  unsafeBrandEntityId as entityId,
  unsafeBrandPointId as pointId,
  unsafeBrandConstraintId as constraintId,
} from "../../model/ids";
import { resolveEntities, getResolvedEntity } from "../../model/resolveEntity";
import { getPoint } from "../../model/sketch";
import { createShapeDocument, type ShapeDocument } from "../../model/shapeDocument";
import { SketchConstraintSchema } from "../../schema/shapeDocument";
import { strictDecodeOptions } from "../../schema/decodeOptions";
import { applyCoreTransaction } from "../../transactions/transactionApplier";
import { executeCommand } from "../executeCommand";

const point = (id: string) => ({ kind: "point" as const, pointId: pointId(id) });
const axis = { kind: "entity" as const, entityId: entityId("axis") };
const options = { commandId: "symmetry", idSerialInitial: 100 };

function shield(): ShapeDocument {
  return createShapeDocument({
    points: [
      { id: pointId("a"), x: 0, y: 0 },
      { id: pointId("b"), x: 40, y: 30 },
      { id: pointId("c"), x: 25, y: 80 },
      { id: pointId("d"), x: 0, y: 100 },
      { id: pointId("axis-start"), x: 0, y: -10, locked: true },
      { id: pointId("axis-end"), x: 0, y: 110, locked: true },
    ],
    entities: [
      ["ab", "a", "b"],
      ["bc", "b", "c"],
      ["cd", "c", "d"],
      ["axis", "axis-start", "axis-end"],
    ].map(([id, start, end]) => ({
      kind: "line" as const,
      id: entityId(id),
      startPointId: pointId(start),
      endPointId: pointId(end),
      construction: false,
    })),
    constraints: [],
    dimensions: [],
    regions: [],
  });
}

function mirror(document: ShapeDocument, linked?: boolean) {
  return executeCommand(
    document,
    {
      type: "mirrorEntities",
      payload: {
        axisEntityId: axis.entityId,
        sourceEntityIds: [entityId("ab"), entityId("bc"), entityId("cd")],
        ...(linked === undefined ? {} : { linked }),
      },
    },
    options,
  );
}

describe("symmetry shares the axis", () => {
  it("closes a half shield into one fillable contour, holds shared ends on the axis, and undoes exactly", () => {
    const before = shield();
    const result = mirror(before);
    expect(result.status).toBe("committed");
    if (result.status !== "committed") throw new Error(JSON.stringify(result));
    const state = result.after.sketch;
    expect(state.points).toHaveLength(8);
    const contours = rebuildClosedContours(
      resolveEntities(state).filter((entity) => !entity.construction),
    );
    expect(contours.diagnostics).toEqual([]);
    expect(contours.contours).toHaveLength(1);
    expect(contours.contours[0].entityIds).toHaveLength(6);
    const filled = executeCommand(
      result.after,
      {
        type: "createRegion",
        payload: {
          outerSeedEntityId: entityId("ab"),
          holeSeedEntityIds: [],
          fillRule: "evenodd",
          fill: "#ff0000",
        },
      },
      { commandId: "fill", idSerialInitial: 200 },
    );
    expect(filled.status).toBe("committed");
    if (filled.status !== "committed") throw new Error(JSON.stringify(filled));
    expect(rebuildRegions(filled.after.sketch).diagnostics).toEqual([]);
    expect(
      classifyPointInRegion(filled.after.sketch, filled.after.sketch.regions[0].id, { x: 0, y: 50 })
        .membership,
    ).toBe("inside");
    // A dragged candidate must not detach a shared endpoint from its fixed axis.
    const solved = solveSketchConstraints({
      ...state,
      points: state.points.map((p) => (p.id === "a" ? { ...p, x: 8 } : p)),
    });
    expect(solved.status).toBe("solved");
    expect(getPoint(solved.state, pointId("a"))?.x).toBeCloseTo(0, 7);
    const freedom = analyzeSketchFreedom(state);
    expect(freedom.status).toBe("solved");
    if (freedom.status !== "solved") throw new Error("Freedom unavailable");
    expect(freedom.points.get(pointId("a"))).toMatchObject({
      freeAxes: 1,
      direction: { x: 0, y: 1 },
    });
    expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
  });

  it("makes plain mirror copies without changing the axis or coupling off-axis edits, and undoes exactly", () => {
    const before = shield();
    const result = mirror(before, false);
    expect(result.status).toBe("committed");
    if (result.status !== "committed") throw new Error(JSON.stringify(result));
    expect(result.after.sketch.constraints).toEqual([]);
    expect(result.after.sketch.entities.find((entity) => entity.id === "axis")).toEqual(
      before.sketch.entities[3],
    );
    const copy = result.after.sketch.entities.find(
      (entity) => !before.sketch.entities.some((source) => source.id === entity.id),
    );
    if (!copy || copy.kind !== "line") throw new Error("Missing line copy");
    const moved = executeCommand(
      result.after,
      {
        type: "moveSelection",
        payload: {
          selection: [point(copy.endPointId)],
          basePoint: { x: 0, y: 0 },
          targetPoint: { x: -5, y: 3 },
        },
      },
      { commandId: "move-copy", idSerialInitial: 200 },
    );
    expect(moved.status).toBe("committed");
    if (moved.status !== "committed") throw new Error(JSON.stringify(moved));
    expect(getPoint(moved.after.sketch, pointId("b"))).toEqual(
      getPoint(before.sketch, pointId("b")),
    );
    expect(getPoint(moved.after.sketch, copy.endPointId)).toMatchObject({ x: -45, y: 33 });
    expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
  });

  it("shares endpoints and centers within coordinate tolerance but never Bezier controls", () => {
    const before = shield();
    const document = {
      ...before,
      sketch: {
        ...before.sketch,
        points: [
          ...before.sketch.points,
          { id: pointId("control1"), x: 0, y: 20 },
          { id: pointId("control2"), x: 0, y: 80 },
          { id: pointId("center"), x: 5e-10, y: 50 },
        ],
        entities: [
          ...before.sketch.entities,
          {
            id: entityId("curve"),
            kind: "bezier" as const,
            construction: false,
            startPointId: pointId("a"),
            endPointId: pointId("d"),
            control1PointId: pointId("control1"),
            control2PointId: pointId("control2"),
          },
          {
            id: entityId("circle"),
            kind: "circle" as const,
            construction: false,
            centerPointId: pointId("center"),
            radius: 10,
          },
        ],
      },
    };
    const result = executeCommand(
      document,
      {
        type: "mirrorEntities",
        payload: {
          axisEntityId: axis.entityId,
          sourceEntityIds: [entityId("curve"), entityId("circle")],
        },
      },
      options,
    );
    expect(result.status).toBe("committed");
    if (result.status !== "committed") throw new Error(JSON.stringify(result));
    const copies = result.after.sketch.entities.slice(document.sketch.entities.length);
    const curve = copies.find((entity) => entity.kind === "bezier");
    expect(curve).toMatchObject({ startPointId: "a", endPointId: "d" });
    if (!curve || curve.kind !== "bezier") throw new Error("Missing curve");
    expect(curve.control1PointId).not.toBe("control1");
    expect(curve.control2PointId).not.toBe("control2");
    expect(copies.find((entity) => entity.kind === "circle")).toMatchObject({
      centerPointId: "center",
    });
  });
});

describe("symmetric point relation", () => {
  it.each(["vertical", "diagonal"])(
    "reflects a dragged point about a %s line, reports freedom, and undoes exactly",
    (direction) => {
      const original = shield();
      const before = {
        ...original,
        sketch: {
          ...original.sketch,
          points: original.sketch.points.map((p) => ({ ...p, locked: false })),
        },
      };
      const document = {
        ...before,
        sketch: {
          ...before.sketch,
          points: before.sketch.points.map((p) =>
            direction === "diagonal" && p.id === "axis-start"
              ? { ...p, x: -10 }
              : direction === "diagonal" && p.id === "axis-end"
                ? { ...p, x: 110 }
                : p,
          ),
        },
      };
      const result = executeCommand(
        document,
        {
          type: "applySymmetricConstraint",
          payload: { first: point("b"), second: point("c"), axis },
        },
        options,
      );
      expect(result.status).toBe("committed");
      if (result.status !== "committed") throw new Error(JSON.stringify(result));
      const constraint = result.after.sketch.constraints[0];
      expect(
        Schema.decodeUnknownOption(SketchConstraintSchema)(constraint, strictDecodeOptions)._tag,
      ).toBe("Some");
      expect(constraintTargets(constraint)).toEqual([point("b"), point("c"), axis]);
      const moved = executeCommand(
        result.after,
        {
          type: "moveSelection",
          payload: {
            selection: [point("b")],
            basePoint: { x: 0, y: 0 },
            targetPoint: { x: 8, y: 5 },
          },
        },
        { commandId: "drag", idSerialInitial: 200 },
      );
      expect(moved.status).toBe("committed");
      if (moved.status !== "committed") throw new Error(JSON.stringify(moved));
      const line = getResolvedEntity(moved.after.sketch, axis.entityId);
      const first = getPoint(moved.after.sketch, pointId("b"));
      const second = getPoint(moved.after.sketch, pointId("c"));
      if (line?.kind !== "line" || !first || !second) throw new Error("Missing geometry");
      expect(first).toMatchObject({ x: 48, y: 35 });
      expect(line).toEqual(getResolvedEntity(result.after.sketch, axis.entityId));
      const expected = mirrorPoint(first, line);
      expect(second.x).toBeCloseTo(expected.x, 7);
      expect(second.y).toBeCloseTo(expected.y, 7);
      const freedom = analyzeSketchFreedom(result.after.sketch);
      expect(freedom.status).toBe("solved");
      if (freedom.status !== "solved") throw new Error("Freedom unavailable");
      expect(freedom.points.get(pointId("b"))?.freeAxes).toBe(2);
      expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(document);
      const duplicate = executeCommand(
        result.after,
        {
          type: "applySymmetricConstraint",
          payload: { first: point("c"), second: point("b"), axis },
        },
        options,
      );
      expect(duplicate.status).toBe("rejected");
    },
  );

  it("rejects identical points and non-line axes in commands and loaded documents", () => {
    const before = shield();
    const circle = {
      id: entityId("circle"),
      kind: "circle" as const,
      centerPointId: pointId("a"),
      radius: 10,
      construction: false,
    };
    const document = {
      ...before,
      sketch: { ...before.sketch, entities: [...before.sketch.entities, circle] },
    };
    for (const [first, second, axisId] of [
      ["b", "b", "axis"],
      ["b", "c", "circle"],
    ]) {
      const badAxis = { kind: "entity" as const, entityId: entityId(axisId) };
      const result = executeCommand(
        document,
        {
          type: "applySymmetricConstraint",
          payload: { first: point(first), second: point(second), axis: badAxis },
        },
        options,
      );
      expect(result.status).toBe("rejected");
      expect(result.after).toEqual(document);
      const diagnostics = validateSketchStructure({
        ...document.sketch,
        constraints: [
          {
            id: constraintId("bad"),
            type: "symmetric",
            points: [pointId(first), pointId(second)],
            axis: badAxis,
          },
        ],
      });
      expect(diagnostics.some((d) => d.code === "invalid-constraint-target")).toBe(true);
    }
  });

  it("copies a contained symmetric relation with its new points and axis", () => {
    const original = shield();
    const document = {
      ...original,
      sketch: {
        ...original.sketch,
        points: original.sketch.points.map((p) => ({ ...p, locked: false })),
      },
    };
    const applied = executeCommand(
      document,
      {
        type: "applySymmetricConstraint",
        payload: { first: point("b"), second: point("c"), axis },
      },
      options,
    );
    if (applied.status !== "committed") throw new Error(JSON.stringify(applied));
    const result = executeCommand(
      applied.after,
      {
        type: "copyEntities",
        payload: {
          entityIds: [entityId("bc"), axis.entityId],
          basePoint: { x: 0, y: 0 },
          targetPoint: { x: 100, y: 0 },
        },
      },
      { commandId: "copy-symmetric", idSerialInitial: 200 },
    );
    expect(result.status).toBe("committed");
    if (result.status !== "committed") throw new Error(JSON.stringify(result));
    const copied = result.after.sketch.constraints[1];
    if (copied?.type !== "symmetric") throw new Error("Missing copied relation");
    expect(copied.points).not.toContain(pointId("b"));
    expect(copied.points).not.toContain(pointId("c"));
    expect(copied.axis.entityId).not.toBe(axis.entityId);
    const line = getResolvedEntity(result.after.sketch, copied.axis.entityId);
    const first = getPoint(result.after.sketch, copied.points[0]);
    const second = getPoint(result.after.sketch, copied.points[1]);
    if (line?.kind !== "line" || !first || !second) throw new Error("Missing copied geometry");
    expect(line.start.x).toBe(100);
    const expected = mirrorPoint(first, line);
    expect(second.x).toBeCloseTo(expected.x, 7);
    expect(second.y).toBeCloseTo(expected.y, 7);
    expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(applied.after);
  });
});

describe("rotational point relation", () => {
  const quarterTurn = Math.PI / 2;
  function square(): ShapeDocument {
    return createShapeDocument({
      points: [
        { id: pointId("center"), x: 3, y: 5, locked: true },
        { id: pointId("a"), x: 4, y: 5 },
        { id: pointId("b"), x: 3.01, y: 6.02 },
        { id: pointId("c"), x: 1.99, y: 5.01 },
        { id: pointId("d"), x: 3.02, y: 3.99 },
      ],
      entities: [],
      constraints: [],
      dimensions: [],
      regions: [],
    });
  }
  const additions = [
    ["a", "b"],
    ["b", "c"],
    ["c", "d"],
  ].map(([first, second]) => ({
    type: "rotational" as const,
    targets: [point(first), point(second), point("center")],
    angle: quarterTurn,
  }));

  it("makes imperfect square corners exact and maintains rotation after moving one corner", () => {
    const applied = executeCommand(
      square(),
      { type: "addGeometricConstraints", payload: { additions } },
      options,
    );
    expect(applied.status).toBe("committed");
    if (applied.status !== "committed") throw new Error(applied.message);
    const moved = executeCommand(
      applied.after,
      {
        type: "moveSelection",
        payload: {
          selection: [point("a")],
          basePoint: { x: 0, y: 0 },
          targetPoint: { x: 2, y: 1 },
        },
      },
      { commandId: "move-rotation", idSerialInitial: 200 },
    );
    expect(moved.status).toBe("committed");
    if (moved.status !== "committed") throw new Error(moved.message);
    for (const document of [applied.after, moved.after]) {
      const a = getPoint(document.sketch, pointId("a"));
      if (!a) throw new Error("Missing source");
      const expected = [
        ["b", 3 - (a.y - 5), 5 + (a.x - 3)],
        ["c", 3 - (a.x - 3), 5 - (a.y - 5)],
        ["d", 3 + (a.y - 5), 5 - (a.x - 3)],
      ] as const;
      for (const [id, x, y] of expected) {
        const actual = getPoint(document.sketch, pointId(id));
        if (!actual) throw new Error("Missing corner");
        expect(Math.abs(actual.x - x)).toBeLessThan(1e-9);
        expect(Math.abs(actual.y - y)).toBeLessThan(1e-9);
      }
    }
    const before = getPoint(applied.after.sketch, pointId("a"));
    const after = getPoint(moved.after.sketch, pointId("a"));
    if (!before || !after) throw new Error("Missing moved corner");
    expect(Math.abs(after.x - before.x - 2)).toBeLessThan(1e-9);
    expect(Math.abs(after.y - before.y - 1)).toBeLessThan(1e-9);
  });

  it("maps +90° from (1, 0) to (0, 1) in y-down model coordinates with one solve for twelve pairs", () => {
    const before = createShapeDocument({
      points: [
        { id: pointId("center"), x: 0, y: 0, locked: true },
        ...Array.from({ length: 12 }, (_, i) => [
          { id: pointId(`a${i}`), x: i + 1, y: 0, locked: true },
          { id: pointId(`b${i}`), x: 0.01, y: i + 1.01 },
        ]).flat(),
      ],
      entities: [],
      constraints: [],
      dimensions: [],
      regions: [],
    });
    const result = executeCommand(
      before,
      {
        type: "addGeometricConstraints",
        payload: {
          additions: Array.from({ length: 12 }, (_, i) => ({
            type: "rotational",
            targets: [point(`a${i}`), point(`b${i}`), point("center")],
            angle: quarterTurn,
          })),
        },
      },
      options,
    );
    expect(result.status).toBe("committed");
    if (result.status !== "committed") throw new Error(result.message);
    expect(result.solverRecords).toHaveLength(1);
    expect(result.after.sketch.constraints).toHaveLength(12);
    for (let i = 0; i < 12; i++) {
      const b = getPoint(result.after.sketch, pointId(`b${i}`));
      if (!b) throw new Error("Missing rotated point");
      expect(Math.abs(b.x)).toBeLessThan(1e-9);
      expect(Math.abs(b.y - (i + 1))).toBeLessThan(1e-9);
    }
    expect(result.after.sketch.constraints[0]).toMatchObject({
      type: "rotational",
      points: [pointId("a0"), pointId("b0")],
      center: pointId("center"),
      angle: quarterTurn,
    });
    expect(before.sketch.constraints).toHaveLength(0);
  });

  it("rejects repeated point identities, missing points and full-turn or nonfinite angles", () => {
    const document = square();
    for (const [first, second, center, angle] of [
      ["a", "a", "center", quarterTurn],
      ["a", "b", "a", quarterTurn],
      ["a", "b", "b", quarterTurn],
      ["a", "missing", "center", quarterTurn],
      ["a", "b", "center", 0],
      ["a", "b", "center", 2 * Math.PI],
      ["a", "b", "center", -4 * Math.PI],
      ["a", "b", "center", 2 * Math.PI + 0.5e-9],
      ["a", "b", "center", 2 * Math.PI - 0.5e-9],
      ["a", "b", "center", Number.NaN],
      ["a", "b", "center", Number.POSITIVE_INFINITY],
    ] as const) {
      const diagnostics = validateSketchStructure({
        ...document.sketch,
        constraints: [
          {
            id: constraintId("invalid-rotation"),
            type: "rotational",
            points: [pointId(first), pointId(second)],
            center: pointId(center),
            angle,
          },
        ],
      });
      expect(diagnostics.some((diagnostic) => diagnostic.severity === "error")).toBe(true);
    }
    for (const addition of [
      {
        type: "rotational" as const,
        targets: [point("a"), point("a"), point("center")],
        angle: quarterTurn,
      },
      { ...additions[0], angle: 2 * Math.PI },
    ]) {
      const result = executeCommand(
        document,
        { type: "addGeometricConstraints", payload: { additions: [additions[0], addition] } },
        options,
      );
      expect(result.status).toBe("rejected");
      if (result.status !== "rejected") throw new Error("Invalid rotation committed");
      expect(result.message).toContain("Entry 1");
      expect(result.after).toEqual(document);
      expect(result.transaction).toBeNull();
    }
  });

  it("rejects equivalent duplicates atomically, including reversed pairs and full turns", () => {
    const before = square();
    for (const duplicate of [
      additions[0],
      { ...additions[0], angle: quarterTurn + 2 * Math.PI },
      { ...additions[0], targets: [point("b"), point("a"), point("center")], angle: -quarterTurn },
    ]) {
      const result = executeCommand(
        before,
        { type: "addGeometricConstraints", payload: { additions: [additions[0], duplicate] } },
        options,
      );
      expect(result.status).toBe("rejected");
      if (result.status !== "rejected") throw new Error("Invalid rotation committed");
      expect(result.message).toContain("Entry 1");
      expect(result.message).toContain("already applied");
      expect(result.after).toEqual(before);
    }
  });

  it("copies all three rotational point references with a contained subgraph", () => {
    const document = square();
    const before = {
      ...document,
      sketch: {
        ...document.sketch,
        points: document.sketch.points.map((p) => ({ ...p, locked: false })),
        entities: [
          {
            kind: "line" as const,
            id: entityId("ab"),
            construction: false,
            startPointId: pointId("a"),
            endPointId: pointId("b"),
          },
          {
            kind: "line" as const,
            id: entityId("ac"),
            construction: true,
            startPointId: pointId("a"),
            endPointId: pointId("center"),
          },
        ],
      },
    };
    const applied = executeCommand(
      before,
      { type: "addGeometricConstraints", payload: { additions: [additions[0]] } },
      options,
    );
    if (applied.status !== "committed") throw new Error(applied.message);
    const result = executeCommand(
      applied.after,
      {
        type: "copyEntities",
        payload: {
          entityIds: [entityId("ab"), entityId("ac")],
          basePoint: { x: 0, y: 0 },
          targetPoint: { x: 100, y: 20 },
        },
      },
      { commandId: "copy-rotation", idSerialInitial: 200 },
    );
    expect(result.status).toBe("committed");
    if (result.status !== "committed") throw new Error(result.message);
    const copied = result.after.sketch.constraints[1];
    if (copied?.type !== "rotational") throw new Error("Missing copied rotation");
    for (const id of [...copied.points, copied.center])
      expect([pointId("a"), pointId("b"), pointId("center")]).not.toContain(id);
    expect(copied.angle).toBe(quarterTurn);
    expect(validateSketchStructure(result.after.sketch)).toEqual([]);
    expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(applied.after);
  });
});
