import { describe, expect, it } from "@effect/vitest";
import { executeCommand } from "../executeCommand";
import { createShapeDocument, type ShapeDocument } from "../../model/shapeDocument";
import {
  unsafeBrandPointId as pointId,
  unsafeBrandEntityId as entityId,
  unsafeBrandDimensionalConstraintId as constraintId,
  unsafeBrandDimensionId as dimensionId,
  unsafeBrandConstraintId as geometricConstraintId,
} from "../../model/ids";
import { entityPointIds, type SketchEntity } from "../../model/entity";
import { resolveEntities } from "../../model/resolveEntity";
import { rebuildClosedContours } from "../../geometry/connectivity";
import { applyCoreTransaction } from "../../transactions/transactionApplier";

const keep = pointId("keep");
const remove = pointId("remove");
const a = pointId("a");
const b = pointId("b");
const center = pointId("center");
const options = { commandId: "merge", idSerialInitial: 1 };

function document(entities: readonly SketchEntity[] = []): ShapeDocument {
  return createShapeDocument({
    points: [
      { id: keep, x: 10, y: 0 },
      { id: a, x: 0, y: 10 },
      { id: remove, x: 10, y: 0 },
      { id: b, x: -10, y: 0 },
      { id: center, x: 0, y: 0 },
    ],
    entities,
    constraints: [],
    dimensions: [],
    regions: [],
  });
}
function line(id: string, startPointId = keep, endPointId = a): SketchEntity {
  return { id: entityId(id), kind: "line", construction: false, startPointId, endPointId };
}
function merge(before: ShapeDocument) {
  return executeCommand(before, { type: "mergePoints", payload: { keep, remove } }, options);
}

describe("mergePoints", () => {
  it("closes a triangle whose last end has a separate coincident identity and undoes exactly", () => {
    const before = document([line("first"), line("second", a, b), line("third", b, remove)]);
    expect(rebuildClosedContours(resolveEntities(before.sketch)).contours).toHaveLength(0);
    const result = merge(before);
    expect(result.status).toBe("committed");
    if (result.status !== "committed") return;
    expect(rebuildClosedContours(resolveEntities(result.after.sketch)).contours).toHaveLength(1);
    expect(result.after.sketch.points.some((point) => point.id === remove)).toBe(false);
    expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
    expect(applyCoreTransaction(before, result.transaction, "redo")).toEqual(result.after);
  });

  it("welds a split circle point with two arcs to a line end, producing degree three", () => {
    const before = document([
      {
        id: entityId("arc1"),
        kind: "arc",
        construction: false,
        centerPointId: center,
        startPointId: keep,
        endPointId: b,
        sweepDirection: "positive",
      },
      {
        id: entityId("arc2"),
        kind: "arc",
        construction: false,
        centerPointId: center,
        startPointId: b,
        endPointId: keep,
        sweepDirection: "positive",
      },
      line("line", remove, a),
    ]);
    const result = merge(before);
    expect(result.status).toBe("committed");
    expect(
      result.after.sketch.entities.filter((entity) => entityPointIds(entity).includes(keep)),
    ).toHaveLength(3);
    expect(
      result.after.sketch.entities.some((entity) => entityPointIds(entity).includes(remove)),
    ).toBe(false);
  });

  it("removes trivial distance and coincident constraints and the distance annotation with warnings, preserving exact undo", () => {
    const base = document([line("line", remove, a)]);
    const before: ShapeDocument = {
      ...base,
      sketch: {
        ...base.sketch,
        constraints: [
          {
            id: constraintId("distance"),
            type: "distance",
            mode: "reference",
            targets: [
              { kind: "point", pointId: keep },
              { kind: "point", pointId: remove },
            ],
          },
          {
            id: geometricConstraintId("coincident"),
            type: "coincident",
            targets: [
              { kind: "point", pointId: remove },
              { kind: "point", pointId: keep },
            ],
          },
        ],
        dimensions: [{ id: dimensionId("dimension"), constraintId: constraintId("distance") }],
      },
    };
    const result = merge(before);
    expect(result.status).toBe("committed");
    if (result.status !== "committed") return;
    expect(result.after.sketch.constraints).toEqual([]);
    expect(result.after.sketch.dimensions).toEqual([]);
    expect(result.diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.severity])).toEqual([
      ["merge.dimension-omitted", "warning"],
      ["merge.constraint-omitted", "warning"],
      ["merge.constraint-omitted", "warning"],
    ]);
    expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
  });

  it("rewrites centers, controls and surviving dimension targets and transfers corner intent", () => {
    const base = document([
      {
        id: entityId("circle"),
        kind: "circle",
        construction: false,
        centerPointId: remove,
        radius: 2,
      },
      {
        id: entityId("bezier"),
        kind: "bezier",
        construction: false,
        startPointId: b,
        endPointId: a,
        control1PointId: remove,
        control2PointId: remove,
      },
    ]);
    const before: ShapeDocument = {
      ...base,
      sketch: {
        ...base.sketch,
        points: base.sketch.points.map((point) =>
          point.id === remove ? { ...point, corner: { radius: 2 } } : point,
        ),
        constraints: [
          {
            id: constraintId("distance"),
            type: "distance",
            mode: "reference",
            targets: [
              { kind: "point", pointId: remove },
              { kind: "point", pointId: a },
            ],
          },
        ],
        dimensions: [{ id: dimensionId("dimension"), constraintId: constraintId("distance") }],
      },
    };
    const result = merge(before);
    expect(result.status).toBe("committed");
    if (result.status !== "committed") return;
    expect(result.after.sketch.entities.map((entity) => entityPointIds(entity))).toEqual([
      [keep],
      [b, keep, keep, a],
    ]);
    expect(result.after.sketch.constraints[0]).toEqual({
      ...before.sketch.constraints[0],
      targets: [
        { kind: "point", pointId: keep },
        { kind: "point", pointId: a },
      ],
    });
    expect(result.after.sketch.dimensions).toEqual(before.sketch.dimensions);
    expect(result.after.sketch.points.find((point) => point.id === keep)?.corner).toEqual({
      radius: 2,
    });
    expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
  });

  it("rejects gaps, missing or identical points, locks, and line collapse without changing the document", () => {
    const base = document();
    const gap = {
      ...base,
      sketch: {
        ...base.sketch,
        points: base.sketch.points.map((point) =>
          point.id === remove ? { ...point, x: 11 } : point,
        ),
      },
    };
    const cases = [
      { before: gap, payload: { keep, remove }, message: "Merge points must coincide" },
      {
        before: base,
        payload: { keep, remove: pointId("missing") },
        message: "Merge points must exist",
      },
      {
        before: base,
        payload: { keep, remove: keep },
        message: "Merge requires two different points",
      },
      ...[keep, remove].map((id) => ({
        before: {
          ...base,
          sketch: {
            ...base.sketch,
            points: base.sketch.points.map((point) =>
              point.id === id ? { ...point, locked: true } : point,
            ),
          },
        },
        payload: { keep, remove },
        message: "Locked points cannot be merged",
      })),
      {
        before: {
          ...base,
          sketch: { ...base.sketch, entities: [line("collapsed", keep, remove)] },
        },
        payload: { keep, remove },
        message: "Merging would collapse a line",
      },
    ];
    for (const { before, payload, message } of cases) {
      const result = executeCommand(before, { type: "mergePoints", payload: payload }, options);
      expect(result.status).toBe("rejected");
      if (result.status !== "rejected") continue;
      expect(result.message).toBe(message);
      expect(result.after).toEqual(before);
      expect(result.transaction).toBeNull();
    }
  });
});

it("remaps each rotational point role on merge and preserves undo", () => {
  for (const role of ["first", "second", "center"] as const) {
    const before = document();
    const first = role === "first" ? remove : a;
    const second = role === "second" ? remove : b;
    const origin = role === "center" ? remove : center;
    const source = before.sketch.points.find((point) => point.id === first);
    const pivot = before.sketch.points.find((point) => point.id === origin);
    if (!source || !pivot) throw new Error("Missing point");
    const constraint = {
      id: geometricConstraintId("rotation"),
      type: "rotational" as const,
      points: [first, second] as const,
      center: origin,
      angle: Math.PI / 2,
    };
    const ready: ShapeDocument = {
      ...before,
      sketch: {
        ...before.sketch,
        points: before.sketch.points.map((point) =>
          point.id === second
            ? { ...point, x: pivot.x - (source.y - pivot.y), y: pivot.y + (source.x - pivot.x) }
            : point,
        ),
        constraints: [constraint],
      },
    };
    // Both merge identities must occupy the same location, even when remove is B.
    const removed = ready.sketch.points.find((point) => point.id === remove);
    if (!removed) throw new Error("Missing removed point");
    const aligned = {
      ...ready,
      sketch: {
        ...ready.sketch,
        points: ready.sketch.points.map((point) =>
          point.id === keep ? { ...point, x: removed.x, y: removed.y } : point,
        ),
      },
    };
    const result = merge(aligned);
    expect(result.status).toBe("committed");
    if (result.status !== "committed") throw new Error(result.message);
    expect(result.after.sketch.constraints[0]).toEqual({
      ...constraint,
      points: [first === remove ? keep : first, second === remove ? keep : second],
      center: origin === remove ? keep : origin,
    });
    expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(aligned);
  }
});

it("rejects merging rotational roles into the same point", () => {
  const before = document();
  const ready = {
    ...before,
    sketch: {
      ...before.sketch,
      constraints: [
        {
          id: geometricConstraintId("rotation"),
          type: "rotational" as const,
          points: [keep, a] as const,
          center: remove,
          angle: Math.PI / 2,
        },
      ],
    },
  };
  const result = merge(ready);
  expect(result.status).toBe("rejected");
  if (result.status !== "rejected") throw new Error("Collapsed rotation committed");
  expect(result.message).toContain("collapse rotational");
  expect(result.after).toEqual(ready);
});

it("remaps a point-line dimension on merge without changing its line, side, or binding", () => {
  const before = createShapeDocument({
    ...document([line("axis", a, b)]).sketch,
    constraints: [
      {
        id: constraintId("gap"),
        type: "pointLineDistance",
        mode: "reference",
        side: 1,
        targets: [
          { kind: "point", pointId: remove },
          { kind: "entity", entityId: entityId("axis") },
        ],
      },
    ],
    dimensions: [{ id: dimensionId("gap"), constraintId: constraintId("gap"), name: "gap" }],
  });
  const result = merge(before);
  expect(result.status).toBe("committed");
  if (result.status !== "committed") throw new Error(result.message);
  expect(result.after.sketch.constraints[0]).toEqual({
    id: "gap",
    type: "pointLineDistance",
    mode: "reference",
    side: 1,
    targets: [
      { kind: "point", pointId: "keep" },
      { kind: "entity", entityId: "axis" },
    ],
  });
  expect(result.after.sketch.dimensions).toEqual(before.sketch.dimensions);
  expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
});
