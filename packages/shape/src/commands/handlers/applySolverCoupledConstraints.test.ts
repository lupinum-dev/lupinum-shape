import { resolvedFixtureEntity, sketchFixture } from "../../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { executeCoreCommandEffect } from "../../test/executeCommandEffect";
import type { ShapeDocument } from "../../model/shapeDocument";
import { defaultExportSettings, shapeDocumentVersion } from "../../model/shapeDocument";
import type {
  FixtureResolvedCircleEntity,
  FixtureResolvedLineEntity,
} from "../../test/sketchFixture";
import { unsafeBrandConstraintId, unsafeBrandEntityId } from "../../model/ids";
import type { SketchConstraint } from "../../model/constraint";
import type { PointSelectionRef } from "../../model/selection";

function line(
  id: string,
  start: { x: number; y: number },
  end: { x: number; y: number },
): FixtureResolvedLineEntity {
  return {
    id: unsafeBrandEntityId(id),
    kind: "line",
    start,
    end,
    construction: false,
  };
}

function circle(
  id: string,
  center: { x: number; y: number },
  radius: number,
): FixtureResolvedCircleEntity {
  return {
    id: unsafeBrandEntityId(id),
    kind: "circle",
    center,
    radius,
    construction: false,
  };
}

function documentWith(
  entities: ReadonlyArray<FixtureResolvedLineEntity | FixtureResolvedCircleEntity>,
  constraints: readonly SketchConstraint[] = [],
): ShapeDocument {
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({
      entities: [...entities],
      constraints: [...constraints],
      dimensions: [],
    }),
    title: "Constraint test",
    version: shapeDocumentVersion,
  };
}

function pointRef(
  document: ShapeDocument,
  entityId: string,
  node: "end" | "start",
): PointSelectionRef {
  const entity = document.sketch.entities.find((candidate) => candidate.id === entityId);
  if (!entity || entity.kind !== "line") throw new Error(`Expected line ${entityId}`);
  return { kind: "point", pointId: node === "start" ? entity.startPointId : entity.endPointId };
}

describe("applyLineAxisConstraint through executeCoreCommandEffect", () => {
  describe("direct command execution", () => {
    it.effect("snaps a non-axis-aligned line to horizontal and emits constraintAdd", () =>
      Effect.gen(function* () {
        const before = documentWith([line("e1", { x: 0, y: 0 }, { x: 10, y: 3 })]);
        const result = yield* executeCoreCommandEffect(
          before,
          {
            type: "applyLineAxisConstraint",
            payload: {
              axis: "horizontal",
              entityIds: [unsafeBrandEntityId("e1")],
            },
          },
          { commandId: "axis-1", idSerialInitial: 2 },
        );

        expect(result.status).toBe("committed");
        if (result.status === "committed") {
          const moved = resolvedFixtureEntity(
            result.after.sketch,
            unsafeBrandEntityId("e1"),
            "line",
          );
          expect(moved.end.y).toBe(0);
          const axisConstraint = result.after.sketch.constraints.find(
            (c) => !("value" in c) && c.type === "horizontal",
          );
          expect(axisConstraint).toBeDefined();
        }
      }),
    );

    it.effect("rejects the whole axis batch when a later line is blocked", () =>
      Effect.gen(function* () {
        const before = documentWith(
          [
            line("free", { x: 0, y: 0 }, { x: 10, y: 3 }),
            line("fixed", { x: 0, y: 10 }, { x: 10, y: 14 }),
          ],
          [
            {
              id: unsafeBrandConstraintId("c-fixed"),
              type: "fixed",
              targets: [{ kind: "entity", entityId: unsafeBrandEntityId("fixed") }],
            },
          ],
        );

        const result = yield* executeCoreCommandEffect(
          before,
          {
            type: "applyLineAxisConstraints",
            payload: {
              constraints: [
                { axis: "horizontal", entityId: unsafeBrandEntityId("free") },
                { axis: "horizontal", entityId: unsafeBrandEntityId("fixed") },
              ],
            },
          },
          { commandId: "axis-batch-blocked-1", idSerialInitial: 2 },
        );

        expect(result.status).toBe("rejected");
        expect(result.after).toEqual(before);
        expect(result.after.sketch.constraints).toEqual(before.sketch.constraints);
        expect(result.diagnostics).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              code: "fixed-geometry",
              severity: "error",
            }),
          ]),
        );
        expect(result.solverRecords).toBeUndefined();
      }),
    );

    it.effect("preserves planner diagnostics when a coincident command is blocked", () =>
      Effect.gen(function* () {
        const lockedFollower = {
          ...line("locked", { x: 0, y: 5 }, { x: 10, y: 5 }),
          locked: true,
        } satisfies FixtureResolvedLineEntity;
        const before = documentWith([
          line("anchor", { x: 0, y: 0 }, { x: 10, y: 0 }),
          lockedFollower,
        ]);

        const result = yield* executeCoreCommandEffect(
          before,
          {
            type: "applyCoincidentConstraint",
            payload: {
              first: pointRef(before, "anchor", "end"),
              second: pointRef(before, "locked", "start"),
            },
          },
          { commandId: "coincident-blocked-1", idSerialInitial: 3 },
        );

        expect(result.status).toBe("rejected");
        expect(result.after).toEqual(before);
        expect(result.diagnostics).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              code: "fixed-geometry",
              entityId: unsafeBrandEntityId("locked"),
              severity: "error",
            }),
          ]),
        );
        expect(result.solverRecords).toBeUndefined();
      }),
    );
  });
});

describe("applyLineRelationConstraint through executeCoreCommandEffect", () => {
  describe("direct command execution", () => {
    it.effect("makes the second line parallel to the first", () =>
      Effect.gen(function* () {
        const before = documentWith([
          line("e1", { x: 0, y: 0 }, { x: 10, y: 0 }),
          line("e2", { x: 0, y: 5 }, { x: 7, y: 8 }),
        ]);
        const result = yield* executeCoreCommandEffect(
          before,
          {
            type: "applyLineRelationConstraint",
            payload: {
              relation: "parallel",
              firstLineId: unsafeBrandEntityId("e1"),
              secondLineId: unsafeBrandEntityId("e2"),
            },
          },
          { commandId: "rel-1", idSerialInitial: 3 },
        );

        expect(result.status).toBe("committed");
        if (result.status === "committed") {
          const constraint = result.after.sketch.constraints[0];
          if (!constraint || "value" in constraint) throw new Error("Expected parallel");
          expect(constraint.type).toBe("parallel");
        }
      }),
    );
  });
});

describe("applyLineRelationConstraint keeps a line drawn the other way round", () => {
  it.effect("does not swing an opposite, nearly parallel line around", () =>
    Effect.gen(function* () {
      // The second line runs right to left, 1° off parallel.
      const before = documentWith([
        line("e1", { x: 0, y: 0 }, { x: 10, y: 0 }),
        line("e2", { x: 10, y: 5 }, { x: 0, y: 5.1745 }),
      ]);
      const result = yield* executeCoreCommandEffect(
        before,
        {
          type: "applyLineRelationConstraint",
          payload: {
            relation: "parallel",
            firstLineId: unsafeBrandEntityId("e1"),
            secondLineId: unsafeBrandEntityId("e2"),
          },
        },
        { commandId: "rel-2", idSerialInitial: 3 },
      );
      expect(result.status).toBe("committed");
      if (result.status !== "committed") return;
      const moved = result.after.sketch.points.find(
        (point) => point.id.startsWith("e2") && point.x < 5,
      );
      // Its end stays on the left, near where it was.
      expect(moved?.x).toBeCloseTo(0, 1);
    }),
  );
});

describe("applyEqualLineConstraint through executeCoreCommandEffect", () => {
  describe("direct command execution", () => {
    it.effect("matches the second line's length to the first and emits equal", () =>
      Effect.gen(function* () {
        const before = documentWith([
          line("e1", { x: 0, y: 0 }, { x: 10, y: 0 }),
          line("e2", { x: 0, y: 5 }, { x: 3, y: 5 }),
        ]);
        const result = yield* executeCoreCommandEffect(
          before,
          {
            type: "applyEqualLineConstraint",
            payload: {
              firstLineId: unsafeBrandEntityId("e1"),
              secondLineId: unsafeBrandEntityId("e2"),
            },
          },
          { commandId: "eq-1", idSerialInitial: 3 },
        );

        expect(result.status).toBe("committed");
        if (result.status === "committed") {
          const second = resolvedFixtureEntity(
            result.after.sketch,
            unsafeBrandEntityId("e2"),
            "line",
          );
          expect(
            Math.hypot(second.end.x - second.start.x, second.end.y - second.start.y),
          ).toBeCloseTo(10);
        }
      }),
    );
  });
});

describe("applyCoincidentConstraint through executeCoreCommandEffect", () => {
  describe("direct command execution", () => {
    it.effect("moves the second node to the first and emits coincident", () =>
      Effect.gen(function* () {
        const before = documentWith([
          line("e1", { x: 0, y: 0 }, { x: 10, y: 0 }),
          line("e2", { x: 5, y: 5 }, { x: 15, y: 5 }),
        ]);
        const result = yield* executeCoreCommandEffect(
          before,
          {
            type: "applyCoincidentConstraint",
            payload: {
              first: pointRef(before, "e1", "end"),
              second: pointRef(before, "e2", "start"),
            },
          },
          { commandId: "coinc-1", idSerialInitial: 3 },
        );

        expect(result.status).toBe("committed");
        if (result.status === "committed") {
          const second = resolvedFixtureEntity(
            result.after.sketch,
            unsafeBrandEntityId("e2"),
            "line",
          );
          expect(second.start).toEqual({ x: 10, y: 0 });
        }
      }),
    );
  });
});

describe("applyConcentricConstraint through executeCoreCommandEffect", () => {
  describe("direct command execution", () => {
    it.effect("moves follower circles' centers to the anchor and emits concentric", () =>
      Effect.gen(function* () {
        const before = documentWith([
          circle("e1", { x: 0, y: 0 }, 5),
          circle("e2", { x: 10, y: 10 }, 3),
        ]);
        const result = yield* executeCoreCommandEffect(
          before,
          {
            type: "applyConcentricConstraint",
            payload: {
              entityIds: [unsafeBrandEntityId("e1"), unsafeBrandEntityId("e2")],
            },
          },
          { commandId: "conc-1", idSerialInitial: 3 },
        );

        expect(result.status).toBe("committed");
        if (result.status === "committed") {
          const follower = resolvedFixtureEntity(
            result.after.sketch,
            unsafeBrandEntityId("e2"),
            "circle",
          );
          expect(follower.center).toEqual({ x: 0, y: 0 });
          const constraint = result.after.sketch.constraints[0];
          if (!constraint || "value" in constraint) throw new Error("Expected concentric");
          expect(constraint.type).toBe("concentric");
        }
      }),
    );
  });
});

describe("constraint conflict evidence", () => {
  it.effect("retains exact participant ids in diagnostics and solver support evidence", () =>
    Effect.gen(function* () {
      const horizontalId = unsafeBrandConstraintId("horizontal-existing");
      const before = documentWith(
        [line("e1", { x: 0, y: 0 }, { x: 10, y: 0 })],
        [
          {
            id: horizontalId,
            targets: [{ entityId: unsafeBrandEntityId("e1"), kind: "entity" }],
            type: "horizontal",
          },
        ],
      );
      const result = yield* executeCoreCommandEffect(
        before,
        {
          type: "applyLineAxisConstraint",
          payload: { axis: "vertical", entityIds: [unsafeBrandEntityId("e1")] },
        },
        { commandId: "axis-conflict", idSerialInitial: 3 },
      );

      expect(result.status).toBe("rejected");
      expect(result.after).toBe(before);
      expect(result.diagnostics.map((diagnostic) => diagnostic.constraintId)).toContain(
        horizontalId,
      );
      expect(result.solverRecords?.[0]?.conflictConstraintIds).toContain(horizontalId);
    }),
  );
});
