import { cloneShapeDocument } from "../../model/shapeDocument";
import { analyzeSketchFreedom } from "../../constraints/analyzeSketchFreedom";
import { executeCommand } from "../executeCommand";
import { applyPatchSet } from "../../transactions/patchApplier";
import { rebuildClosedContours } from "../../geometry/connectivity";
import { resolveEntities } from "../../model/resolveEntity";
import { sketchFixture } from "../../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import type { CommandPayload } from "../commandHandler";
import type { AddGeometricConstraintInput } from "./addGeometricConstraintsHandler";
import { applyAddGeometricConstraints } from "./addGeometricConstraintsHandler";
import { executeCoreCommandEffect } from "../../test/executeCommandEffect";
import { makeIdSequencer } from "../idSequencer";
import type { ShapeDocument } from "../../model/shapeDocument";
import { defaultExportSettings, shapeDocumentVersion } from "../../model/shapeDocument";
import type {
  FixtureResolvedCircleEntity,
  FixtureResolvedLineEntity,
} from "../../test/sketchFixture";
import {
  unsafeBrandPointId,
  unsafeBrandConstraintId,
  unsafeBrandDimensionalConstraintId,
  unsafeBrandDimensionId,
  unsafeBrandEntityId,
} from "../../model/ids";
function documentWithLine(): ShapeDocument {
  const entity: FixtureResolvedLineEntity = {
    id: unsafeBrandEntityId("e1"),
    kind: "line",
    start: { x: 0, y: 0 },
    end: { x: 10, y: 0 },
    construction: false,
  };
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({ entities: [entity], constraints: [], dimensions: [] }),
    title: "Constraints test",
    version: shapeDocumentVersion,
  };
}

function documentWithLineAndCircle(): ShapeDocument {
  const document = documentWithLine();
  const circle: FixtureResolvedCircleEntity = {
    id: unsafeBrandEntityId("e2"),
    kind: "circle",
    center: { x: 0, y: 0 },
    radius: 5,
    construction: false,
  };
  return {
    ...document,
    sketch: sketchFixture({
      entities: [
        {
          id: unsafeBrandEntityId("e1"),
          kind: "line",
          start: { x: 0, y: 0 },
          end: { x: 10, y: 0 },
          construction: false,
        },
        circle,
      ],
      constraints: [],
      dimensions: [],
    }),
  };
}

describe("applyAddGeometricConstraints (pure)", () => {
  it("rejects an empty additions list", () => {
    const sequencer = makeIdSequencer(1);
    const outcome = applyAddGeometricConstraints(documentWithLine(), { additions: [] }, sequencer);
    expect(outcome.ok).toBe(false);
  });

  it("emits a constraintAdd patch for a brand-new constraint", () => {
    const sequencer = makeIdSequencer(1);
    const outcome = applyAddGeometricConstraints(
      documentWithLine(),
      {
        additions: [
          {
            type: "horizontal",
            targets: [{ kind: "entity", entityId: unsafeBrandEntityId("e1") }],
          },
        ],
      },
      sequencer,
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.patches).toHaveLength(1);
    expect(outcome.patches[0].kind).toBe("constraintAdd");
  });

  it("dedupes within a single batch", () => {
    const sequencer = makeIdSequencer(1);
    const outcome = applyAddGeometricConstraints(
      documentWithLine(),
      {
        additions: [
          {
            type: "horizontal",
            targets: [{ kind: "entity", entityId: unsafeBrandEntityId("e1") }],
          },
          {
            type: "horizontal",
            targets: [{ kind: "entity", entityId: unsafeBrandEntityId("e1") }],
          },
        ],
      },
      sequencer,
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.patches).toHaveLength(1);
  });

  it("rejects if every requested constraint already exists", () => {
    const sequencer = makeIdSequencer(1);
    const base = documentWithLine();
    const first = applyAddGeometricConstraints(
      base,
      {
        additions: [
          {
            type: "horizontal",
            targets: [{ kind: "entity", entityId: unsafeBrandEntityId("e1") }],
          },
        ],
      },
      sequencer,
    );
    if (!first.ok) throw new Error("Setup failed");

    const second = applyAddGeometricConstraints(
      first.nextDocument,
      {
        additions: [
          {
            type: "horizontal",
            targets: [{ kind: "entity", entityId: unsafeBrandEntityId("e1") }],
          },
        ],
      },
      sequencer,
    );
    expect(second.ok).toBe(false);
    expect(second.message).toBe("Constraint already applied");
  });

  it("rejects relation constraints with invalid target shapes", () => {
    const sequencer = makeIdSequencer(1);
    const outcome = applyAddGeometricConstraints(
      documentWithLineAndCircle(),
      {
        additions: [
          {
            type: "parallel",
            targets: [
              { kind: "entity", entityId: unsafeBrandEntityId("e1") },
              { kind: "entity", entityId: unsafeBrandEntityId("e2") },
            ],
          },
        ],
      },
      sequencer,
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.message).toBe("parallel constraint targets must be line entities");
    expect(outcome.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "invalid-constraint-target",
        }),
      ]),
    );
  });
});

describe("addGeometricConstraints through executeCoreCommandEffect", () => {
  describe("direct command execution", () => {
    it.effect("commits a new horizontal constraint", () =>
      Effect.gen(function* () {
        const result = yield* executeCoreCommandEffect(
          documentWithLine(),
          {
            type: "addGeometricConstraints",
            payload: {
              additions: [
                {
                  type: "horizontal",
                  targets: [{ kind: "entity", entityId: unsafeBrandEntityId("e1") }],
                },
              ],
            },
          },
          { commandId: "constraint-1", idSerialInitial: 1 },
        );
        expect(result.status).toBe("committed");
        if (result.status === "committed") {
          expect(result.transaction.patches).toHaveLength(1);
          expect(result.transaction.inversePatches).toHaveLength(1);
        }
      }),
    );

    it.effect("solves an initially unsatisfied constraint at the central boundary", () =>
      Effect.gen(function* () {
        const before = documentWithLine();
        const end = before.sketch.points.find((point) => point.id === "e1:0:end");
        if (!end) throw new Error("Expected line end point");
        const slanted = {
          ...before,
          sketch: {
            ...before.sketch,
            points: before.sketch.points.map((point) =>
              point.id === end.id ? { ...point, y: 3 } : point,
            ),
          },
        };
        const result = yield* executeCoreCommandEffect(
          slanted,
          {
            type: "addGeometricConstraints",
            payload: {
              additions: [
                {
                  type: "horizontal",
                  targets: [{ kind: "entity", entityId: unsafeBrandEntityId("e1") }],
                },
              ],
            },
          },
          { commandId: "constraint-unsatisfied-1", idSerialInitial: 1 },
        );
        expect(result.status).toBe("committed");
        if (result.status !== "committed") return;
        const [start, solvedEnd] = result.after.sketch.points;
        expect(start?.y).toBeCloseTo(solvedEnd?.y ?? Number.NaN, 9);
        expect(result.solverRecords?.[0]?.status).toBe("solved");
      }),
    );
  });
});

describe("point alignment relations", () => {
  const point = (id: string) => ({ kind: "point" as const, pointId: unsafeBrandPointId(id) });
  const options = { commandId: "alignment", idSerialInitial: 100 };
  const freePoints = (): ShapeDocument => ({
    ...documentWithLine(),
    sketch: {
      entities: [],
      constraints: [],
      dimensions: [],
      regions: [],
      points: [
        { id: unsafeBrandPointId("a"), x: 2, y: 3 },
        { id: unsafeBrandPointId("b"), x: 12, y: 8 },
      ],
    },
  });

  it.each([
    {
      type: "alignHorizontal" as const,
      axis: "y" as const,
      other: "x" as const,
      expected: [2, 12],
    },
    { type: "alignVertical" as const, axis: "x" as const, other: "y" as const, expected: [3, 8] },
  ])(
    "$type solves only the aligned coordinate of two free points",
    ({ type, axis, other, expected }) => {
      const result = executeCommand(
        freePoints(),
        {
          type: "addGeometricConstraints",
          payload: { additions: [{ type, targets: [point("a"), point("b")] }] },
        },
        options,
      );
      expect(result.status).toBe("committed");
      if (result.status !== "committed") throw new Error("Alignment failed");
      const [first, second] = result.after.sketch.points;
      expect(Math.abs(first[axis] - second[axis])).toBeLessThan(1e-9);
      expect(Math.abs(first[other] - expected[0])).toBeLessThan(1e-9);
      expect(Math.abs(second[other] - expected[1])).toBeLessThan(1e-9);
    },
  );

  it.each(["alignHorizontal", "alignVertical"] as const)(
    "%s rejects invalid points and reversed duplicates",
    (type) => {
      for (const targets of [
        [point("a"), point("a")],
        [point("a"), point("missing")],
        [point("a")],
        [point("a"), point("b"), point("missing")],
      ]) {
        const result = applyAddGeometricConstraints(
          freePoints(),
          {
            additions: [{ type, targets }],
          },
          makeIdSequencer(100),
        );
        expect(result.ok).toBe(false);
        expect(result.message).toBe(
          targets.length === 2 && targets[1].pointId === "missing"
            ? `${type} constraint target is missing`
            : targets.length === 2 && targets[0].pointId === targets[1].pointId
              ? `${type} constraint requires two distinct points`
              : `${type} constraint targets are invalid`,
        );
      }
      const added = applyAddGeometricConstraints(
        freePoints(),
        {
          additions: [{ type, targets: [point("a"), point("b")] }],
        },
        makeIdSequencer(100),
      );
      if (!added.ok) throw new Error("Setup failed");
      const duplicate = applyAddGeometricConstraints(
        added.nextDocument,
        {
          additions: [{ type, targets: [point("b"), point("a")] }],
        },
        makeIdSequencer(200),
      );
      expect(duplicate.ok).toBe(false);
      expect(duplicate.message).toBe("Constraint already applied");
    },
  );

  it.each([
    { type: "alignHorizontal" as const, dimensionType: "verticalDistance" as const },
    { type: "alignVertical" as const, dimensionType: "horizontalDistance" as const },
  ])(
    "$type rejects a non-zero driving distance on its aligned axis without committing",
    ({ type, dimensionType }) => {
      const base = freePoints();
      const document: ShapeDocument = {
        ...base,
        sketch: {
          ...base.sketch,
          points: base.sketch.points.map((p) =>
            p.id === "b" && type === "alignVertical" ? { ...p, x: 7 } : p,
          ),
          constraints: [
            {
              id: unsafeBrandDimensionalConstraintId("distance"),
              type: dimensionType,
              mode: "driving",
              value: 5,
              targets: [point("b"), point("a")],
            },
          ],
          dimensions: [
            {
              id: unsafeBrandDimensionId("dimension"),
              constraintId: unsafeBrandDimensionalConstraintId("distance"),
            },
          ],
        },
      };
      const before = cloneShapeDocument(document);
      const result = executeCommand(
        document,
        {
          type: "addGeometricConstraints",
          payload: { additions: [{ type, targets: [point("a"), point("b")] }] },
        },
        options,
      );
      expect(result.status).toBe("rejected");
      expect(result.diagnostics).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: "constraint-conflict" })]),
      );
      expect(document).toEqual(before);
    },
  );

  it.each(["alignHorizontal", "alignVertical"] as const)(
    "%s is removed with a deleted endpoint and restored by undo",
    (type) => {
      const base = documentWithLineAndCircle();
      const before: ShapeDocument = {
        ...base,
        sketch: {
          ...base.sketch,
          constraints: [
            {
              id: unsafeBrandConstraintId("alignment"),
              type,
              targets: [point("e1:0:start"), point("e2:1:center")],
            },
          ],
        },
      };
      const result = executeCommand(
        before,
        {
          type: "deleteSelection",
          payload: {
            selection: [{ kind: "entity", entityId: unsafeBrandEntityId("e1") }],
          },
        },
        options,
      );
      expect(result.status).toBe("committed");
      if (result.status !== "committed") throw new Error("Delete failed");
      expect(result.after.sketch.points.map((p) => p.id)).toEqual(["e2:1:center"]);
      expect(result.after.sketch.constraints).toEqual([]);
      expect(applyPatchSet(result.after.sketch, result.transaction.inversePatches)).toEqual(
        before.sketch,
      );
    },
  );

  it.each(["alignHorizontal", "alignVertical"] as const)(
    "%s copies its point targets to the copied geometry",
    (type) => {
      const base = documentWithLineAndCircle();
      const before: ShapeDocument = {
        ...base,
        sketch: {
          ...base.sketch,
          constraints: [
            {
              id: unsafeBrandConstraintId("alignment"),
              type,
              targets: [point("e1:0:start"), point("e2:1:center")],
            },
          ],
        },
      };
      const result = executeCommand(
        before,
        {
          type: "copyEntities",
          payload: {
            entityIds: [unsafeBrandEntityId("e1"), unsafeBrandEntityId("e2")],
            basePoint: { x: 0, y: 0 },
            targetPoint: { x: 20, y: 30 },
          },
        },
        options,
      );
      expect(result.status).toBe("committed");
      if (result.status !== "committed") throw new Error("Copy failed");
      const copied = result.after.sketch.constraints.find((c) => c.id !== "alignment");
      if (!copied || (copied.type !== "alignHorizontal" && copied.type !== "alignVertical"))
        throw new Error("Missing copied alignment");
      expect(copied.type).toBe(type);
      expect(copied.targets.map((target) => target.pointId)).toEqual(["p101", "p102"]);
      expect(cloneShapeDocument(result.after)).toEqual(result.after);
    },
  );

  it.each([
    { type: "alignHorizontal" as const, expected: { x: 1, y: 0 } },
    { type: "alignVertical" as const, expected: { x: 0, y: 1 } },
  ])(
    "$type reports perpendicular freedom for aligned points with one locked",
    ({ type, expected }) => {
      const base = freePoints();
      const before: ShapeDocument = {
        ...base,
        sketch: {
          ...base.sketch,
          points: base.sketch.points.map((p) =>
            p.id === "a"
              ? { ...p, locked: true }
              : type === "alignHorizontal"
                ? { ...p, y: 3 }
                : { ...p, x: 2 },
          ),
        },
      };
      const result = executeCommand(
        before,
        {
          type: "addGeometricConstraints",
          payload: {
            additions: [{ type, targets: [point("a"), point("b")] }],
          },
        },
        options,
      );
      if (result.status !== "committed") throw new Error("Alignment failed");
      const freedom = analyzeSketchFreedom(result.after.sketch);
      expect(freedom.status).toBe("solved");
      if (freedom.status !== "solved") throw new Error("Freedom unavailable");
      expect(freedom.points.get(unsafeBrandPointId("a"))).toEqual({ freeAxes: 0 });
      expect(freedom.points.get(unsafeBrandPointId("b"))).toEqual({
        freeAxes: 1,
        direction: expected,
      });
    },
  );

  it("keeps a closed square's bottom-left corner aligned after its height dimension changes", () => {
    const created = executeCommand(
      freePoints(),
      {
        type: "createRectangle",
        payload: {
          construction: false,
          first: { kind: "new", point: { x: 0, y: 0 } },
          second: { kind: "new", point: { x: 10, y: 10 } },
        },
      },
      options,
    );
    if (created.status !== "committed") throw new Error("Rectangle setup failed");
    const bottomLeft = created.after.sketch.points.find((p) => p.x === 0 && p.y === 10);
    const topLeft = created.after.sketch.points.find((p) => p.x === 0 && p.y === 0);
    if (!bottomLeft || !topLeft) throw new Error("Missing corners");
    const aligned = executeCommand(
      created.after,
      {
        type: "addGeometricConstraints",
        payload: {
          additions: [{ type: "alignHorizontal", targets: [point(bottomLeft.id), point("b")] }],
        },
      },
      { ...options, idSerialInitial: 200 },
    );
    if (aligned.status !== "committed") throw new Error("Alignment setup failed");
    const measured = executeCommand(
      aligned.after,
      {
        type: "addLinearDimension",
        payload: {
          first: point(topLeft.id),
          second: point(bottomLeft.id),
          mode: "vertical",
          role: "driving",
        },
      },
      { ...options, idSerialInitial: 300 },
    );
    if (measured.status !== "committed") throw new Error("Dimension setup failed");
    const edited = executeCommand(
      measured.after,
      {
        type: "editDimension",
        payload: { dimensionId: measured.after.sketch.dimensions[0].id, value: 20 },
      },
      { ...options, idSerialInitial: 400 },
    );
    expect(edited.status).toBe("committed");
    if (edited.status !== "committed") throw new Error("Dimension edit failed");
    const bottom = edited.after.sketch.points.find((p) => p.id === bottomLeft.id);
    const top = edited.after.sketch.points.find((p) => p.id === topLeft.id);
    const separate = edited.after.sketch.points.find((p) => p.id === "b");
    if (!bottom || !top || !separate) throw new Error("Missing solved points");
    expect(Math.abs(bottom.y - separate.y)).toBeLessThan(1e-9);
    expect(Math.abs(Math.abs(bottom.y - top.y) - 20)).toBeLessThan(1e-9);
    expect(rebuildClosedContours(resolveEntities(edited.after.sketch)).contours).toHaveLength(1);
  });
});

describe("symmetric batches", () => {
  const axis: CommandPayload<"applySymmetricConstraint">["axis"] = {
    kind: "entity",
    entityId: unsafeBrandEntityId("axis"),
  };
  const pairs: CommandPayload<"applySymmetricConstraint">[] = Array.from(
    { length: 12 },
    (_, index) => ({
      first: { kind: "point", pointId: unsafeBrandPointId(`left-${index}`) },
      second: { kind: "point", pointId: unsafeBrandPointId(`right-${index}`) },
      axis,
    }),
  );
  const additions: AddGeometricConstraintInput[] = pairs.map(({ first, second, axis }) => ({
    type: "symmetric",
    targets: [first, second, axis],
  }));
  const documentWithPairs = (): ShapeDocument => ({
    ...documentWithLine(),
    sketch: {
      ...sketchFixture({
        entities: [
          {
            id: axis.entityId,
            kind: "line",
            construction: true,
            start: { x: 0, y: -10 },
            end: { x: 0, y: 50 },
          },
        ],
        constraints: [],
        dimensions: [],
      }),
      points: [
        { id: unsafeBrandPointId("axis:0:start"), x: 0, y: -10 },
        { id: unsafeBrandPointId("axis:0:end"), x: 0, y: 50 },
        ...pairs.flatMap(({ first, second }, index) => [
          { id: first.pointId, x: -2 - index / 10, y: index },
          { id: second.pointId, x: 2.2 + index / 10, y: index + 0.1 },
        ]),
      ],
    },
  });

  it("matches twelve single-pair commands with one solve", () => {
    const before = documentWithPairs();
    const batch = executeCommand(
      before,
      {
        type: "addGeometricConstraints",
        payload: { additions },
      },
      { commandId: "symmetric-batch", idSerialInitial: 100 },
    );
    expect(batch.status).toBe("committed");
    if (batch.status !== "committed") throw new Error(batch.message);
    expect(batch.solverRecords).toHaveLength(1);
    let sequential = before;
    for (const [index, payload] of pairs.entries()) {
      const result = executeCommand(
        sequential,
        { type: "applySymmetricConstraint", payload },
        { commandId: `symmetric-${index}`, idSerialInitial: 100 + index },
      );
      expect(result.status).toBe("committed");
      if (result.status !== "committed") throw new Error(result.message);
      sequential = result.after;
    }
    expect(batch.after.sketch.constraints).toEqual(sequential.sketch.constraints);
    for (const point of batch.after.sketch.points) {
      const single = sequential.sketch.points.find((candidate) => candidate.id === point.id);
      expect(single).toBeDefined();
      expect(point.x).toBeCloseTo(single?.x ?? Number.NaN, 7);
      expect(point.y).toBeCloseTo(single?.y ?? Number.NaN, 7);
    }
    expect(before).toEqual(documentWithPairs());
  });

  it("rejects a conflicting pair atomically and identifies its entry and targets", () => {
    const base = documentWithPairs();
    const pair = pairs[1];
    const before: ShapeDocument = {
      ...base,
      sketch: {
        ...base.sketch,
        constraints: [
          {
            id: unsafeBrandDimensionalConstraintId("distance"),
            type: "verticalDistance",
            mode: "driving",
            value: 0.1,
            targets: [pair.second, pair.first],
          },
        ],
        dimensions: [
          {
            id: unsafeBrandDimensionId("dimension"),
            constraintId: unsafeBrandDimensionalConstraintId("distance"),
          },
        ],
      },
    };
    const snapshot = cloneShapeDocument(before);
    const result = executeCommand(
      before,
      {
        type: "addGeometricConstraints",
        payload: { additions: additions.slice(0, 2) },
      },
      { commandId: "conflicting-batch", idSerialInitial: 100 },
    );
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") throw new Error("Conflict committed");
    expect(result.message).toContain("Entry 1");
    expect(result.message).toContain("left-1");
    expect(result.message).toContain("right-1");
    expect(result.message).toContain("axis");
    expect(result.transaction).toBeNull();
    expect(result.after).toEqual(snapshot);
    expect(before).toEqual(snapshot);
  });

  it("rejects a reversed duplicate pair instead of partially applying the batch", () => {
    const before = documentWithPairs();
    const { first, second } = pairs[0];
    const result = executeCommand(
      before,
      {
        type: "addGeometricConstraints",
        payload: {
          additions: [
            additions[0],
            {
              type: "symmetric",
              targets: [second, first, axis],
            },
          ],
        },
      },
      { commandId: "duplicate-batch", idSerialInitial: 100 },
    );
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") throw new Error("Duplicate committed");
    expect(result.message).toContain("Entry 1");
    expect(result.message).toContain("already applied");
    expect(result.after).toEqual(before);
    expect(result.transaction).toBeNull();
  });
});
