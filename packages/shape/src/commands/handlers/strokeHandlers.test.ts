import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { executeCommand } from "../executeCommand";
import type { CoreCommand } from "../commandHandler";
import type { CommittedCoreResult } from "../coreResult";
import {
  createShapeDocument,
  serializeShapeDocument,
  type ShapeDocument,
} from "../../model/shapeDocument";
import { applyCoreTransaction } from "../../transactions/transactionApplier";
import { CoreTransactionSchema } from "../../schema/transaction";
import {
  unsafeBrandEntityId as eid,
  unsafeBrandPointId as pid,
  unsafeBrandStrokeId as sid,
  unsafeBrandDimensionId as did,
  unsafeBrandDimensionalConstraintId as cid,
} from "../../model/ids";
import { strokePath } from "../../geometry/strokePath";
import { exportSketchSvg } from "../../export/svgExport";
import type { SketchState } from "../../model/sketch";
import { cloneSketchState } from "../../model/sketch";
import { parseShapeDocumentEffect } from "../../schema/parseShapeDocumentEffect";
import { Effect } from "effect";

function document(): ShapeDocument {
  return createShapeDocument({
    constraints: [],
    dimensions: [],
    regions: [],
    points: [
      { id: pid("p1"), x: 0, y: 0 },
      { id: pid("p2"), x: 10, y: 0 },
      { id: pid("p3"), x: 10, y: 10 },
    ],
    entities: [
      {
        id: eid("a"),
        kind: "line",
        construction: false,
        startPointId: pid("p1"),
        endPointId: pid("p2"),
      },
      {
        id: eid("b"),
        kind: "line",
        construction: false,
        startPointId: pid("p2"),
        endPointId: pid("p3"),
      },
    ],
  });
}
function commit(before: ShapeDocument, command: CoreCommand): CommittedCoreResult {
  const result = executeCommand(before, command, { commandId: command.type, idSerialInitial: 100 });
  expect(result.status, result.status === "rejected" ? result.message : command.type).toBe(
    "committed",
  );
  if (result.status !== "committed") throw new Error("Command did not commit");
  // Detects omitted patches, lost optional arrays, wrong insertion order and unserializable undo evidence.
  const transaction = Schema.decodeUnknownSync(CoreTransactionSchema)(result.transaction);
  expect(applyCoreTransaction(result.after, transaction, "undo")).toEqual(before);
  expect(applyCoreTransaction(before, transaction, "redo")).toEqual(result.after);
  return result;
}
function withStroke(before = document()): ShapeDocument {
  return commit(before, { type: "createStroke", payload: { seedEntityId: eid("b"), width: 2 } })
    .after;
}

describe("stroke intent commands", () => {
  it.each([false, true])(
    "creates, updates and deletes with exact undo (empty table=%s)",
    (empty) => {
      const original = document();
      const before = empty
        ? { ...original, sketch: { ...original.sketch, strokes: [] } }
        : original;
      const created = commit(before, {
        type: "createStroke",
        payload: { seedEntityId: eid("b"), width: 4 },
      });
      expect(created.after.sketch.strokes).toEqual([
        {
          id: "s100",
          seedEntityId: "b",
          width: 4,
          cap: "round",
          join: "round",
          paint: "currentColor",
        },
      ]);
      const updated = commit(created.after, {
        type: "setStroke",
        payload: { strokeId: sid("s100"), width: 8, cap: "butt", join: "bevel", paint: "#ABCDEF" },
      });
      expect(updated.after.sketch.strokes?.[0]).toMatchObject({
        width: 8,
        cap: "butt",
        join: "bevel",
        paint: "#abcdef",
      });
      const deleted = commit(updated.after, {
        type: "deleteStroke",
        payload: { strokeId: sid("s100") },
      });
      expect(deleted.after.sketch.strokes).toEqual([]);
    },
  );

  it("restores the order when deleting the first of multiple strokes", () => {
    const first = withStroke();
    const second = executeCommand(
      first,
      { type: "createStroke", payload: { seedEntityId: eid("a"), width: 4 } },
      { commandId: "second", idSerialInitial: 200 },
    );
    expect(second.status).toBe("committed");
    const deleted = commit(second.after, {
      type: "deleteStroke",
      payload: { strokeId: sid("s100") },
    });
    expect(deleted.after.sketch.strokes?.map((stroke) => stroke.id)).toEqual(["s200"]);
  });

  it("follows parameter edits, rejects broken formulas, and clears a formula explicitly", () => {
    const parameterized = commit(document(), {
      type: "setParameter",
      payload: { name: "stroke", expression: "3" },
    }).after;
    const created = commit(parameterized, {
      type: "createStroke",
      payload: { seedEntityId: eid("b"), width: 1, expression: "stroke * 2" },
    }).after;
    expect(created.sketch.strokes?.[0]?.width).toBe(6);
    const changed = commit(created, {
      type: "setParameter",
      payload: { name: "stroke", expression: "5" },
    }).after;
    expect(changed.sketch.strokes?.[0]).toMatchObject({ width: 10, expression: "stroke * 2" });
    const set = commit(changed, {
      type: "setStroke",
      payload: { strokeId: sid("s100"), expression: "stroke + 2" },
    }).after;
    expect(set.sketch.strokes?.[0]?.width).toBe(7);
    const cleared = commit(set, {
      type: "setStroke",
      payload: { strokeId: sid("s100"), expression: null, width: 9 },
    }).after;
    expect(cleared.sketch.strokes?.[0]).not.toHaveProperty("expression");
    expect(cleared.sketch.strokes?.[0]?.width).toBe(9);
    const removedParameter = executeCommand(
      changed,
      {
        type: "setParameter",
        payload: { name: "stroke", expression: null },
      },
      { commandId: "reject", idSerialInitial: 200 },
    );
    expect(removedParameter.status).toBe("rejected");
    expect(removedParameter.after).toEqual(changed);
  });

  it.each([
    { expression: "unknown * 2", message: "There is no parameter named “unknown”" },
    { expression: "1 / 0", message: "The formula divides by zero" },
    { expression: "-2", message: "A stroke width must be finite and above 0; -2 gives -2" },
    { expression: "stroke +", message: "The formula ends too early" },
  ])(
    "rejects a failed width formula $expression with its formula message",
    ({ expression, message }) => {
      const before = withStroke();
      for (const command of [
        {
          type: "createStroke" as const,
          payload: { seedEntityId: eid("b"), width: 2, expression },
        },
        { type: "setStroke" as const, payload: { strokeId: sid("s100"), expression } },
      ]) {
        const result = executeCommand(before, command, {
          commandId: "reject",
          idSerialInitial: 200,
        });
        expect(result.status).toBe("rejected");
        expect(result.after).toEqual(before);
        expect(result.transaction).toBeNull();
        if (result.status === "rejected") expect(result.message).toBe(message);
      }
    },
  );

  it("rederives from a named driving dimension and keeps the centerline intact", () => {
    const original = document();
    const dimensioned: SketchState = {
      ...original.sketch,
      constraints: [
        {
          id: cid("c1"),
          type: "distance",
          mode: "driving",
          value: 10,
          targets: [
            { kind: "point", pointId: pid("p1") },
            { kind: "point", pointId: pid("p2") },
          ],
        },
      ],
      dimensions: [{ id: did("d1"), constraintId: cid("c1"), name: "unit" }],
    };
    const created = commit(createShapeDocument(dimensioned), {
      type: "createStroke",
      payload: { seedEntityId: eid("b"), width: 1, expression: "unit * 2" },
    }).after;
    const changed = commit(created, {
      type: "setDimensionParameter",
      payload: { dimensionId: did("d1"), expression: "12" },
    }).after;
    expect(changed.sketch.strokes?.[0]?.width).toBe(24);
    expect(changed.sketch.entities).toEqual(created.sketch.entities);
  });

  it("deleting the seed removes its stroke in the same undoable command", () => {
    const before = withStroke();
    const deleted = commit(before, {
      type: "deleteSelection",
      payload: { selection: [{ kind: "entity", entityId: eid("b") }] },
    });
    expect(deleted.after.sketch.strokes).toEqual([]);
    expect(deleted.transaction.patches.map((patch) => patch.kind)).toContain("strokeRemove");
  });

  it("splitting the seed remaps its stroke across both halves and the connected edge", () => {
    const before = withStroke();
    const split = commit(before, {
      type: "splitEdge",
      payload: { entityId: eid("b"), parameter: 0.5 },
    }).after;
    const stroke = split.sketch.strokes?.[0];
    if (!stroke) throw new Error("Split lost stroke");
    expect(stroke.seedEntityId).not.toBe("b");
    expect(strokePath(split.sketch, stroke).path?.entityIds).toHaveLength(3);
    expect(exportSketchSvg(split.sketch).svgObjectCount).toBe(1);
  });

  it.each(["copy", "mirror"] as const)(
    "remaps strokes only for fully selected chains on %s",
    (operation) => {
      const original = withStroke();
      const before = {
        ...original,
        sketch: {
          ...original.sketch,
          points: [
            ...original.sketch.points,
            { id: pid("axis1"), x: 20, y: 0 },
            { id: pid("axis2"), x: 20, y: 10 },
          ],
          entities: [
            ...original.sketch.entities,
            {
              id: eid("axis"),
              kind: "line" as const,
              construction: true,
              startPointId: pid("axis1"),
              endPointId: pid("axis2"),
            },
          ],
        },
      };
      const command = (entityIds: readonly ReturnType<typeof eid>[]): CoreCommand =>
        operation === "copy"
          ? {
              type: "copyEntities",
              payload: { entityIds, basePoint: { x: 0, y: 0 }, targetPoint: { x: 30, y: 0 } },
            }
          : {
              type: "mirrorEntities",
              payload: { sourceEntityIds: entityIds, axisEntityId: eid("axis") },
            };
      const result = commit(before, command([eid("a"), eid("b")]));
      expect(result.after.sketch.strokes).toHaveLength(2);
      const cloned = result.after.sketch.strokes?.[1];
      if (!cloned) throw new Error("Missing cloned stroke");
      expect(cloned.seedEntityId).not.toBe("b");
      expect(cloned.width).toBe(2);
      expect(strokePath(result.after.sketch, cloned).path?.entityIds).toHaveLength(2);
      const partial = commit(before, command([eid("b")]));
      expect(partial.after.sketch.strokes).toHaveLength(1);
    },
  );

  it.each(["circle", "ellipse"] as const)(
    "allows %s creation but rejects construction and missing seeds",
    (kind) => {
      const before = document();
      const entity =
        kind === "circle"
          ? { id: eid("closed"), kind, construction: false, centerPointId: pid("p1"), radius: 5 }
          : {
              id: eid("closed"),
              kind,
              construction: false,
              centerPointId: pid("p1"),
              radiusX: 5,
              radiusY: 3,
            };
      const source = {
        ...before,
        sketch: { ...before.sketch, entities: [...before.sketch.entities, entity] },
      };
      commit(source, { type: "createStroke", payload: { seedEntityId: eid("closed"), width: 2 } });
      for (const document of [
        before,
        {
          ...source,
          sketch: {
            ...source.sketch,
            entities: source.sketch.entities.map((entity) => ({ ...entity, construction: true })),
          },
        },
      ]) {
        const result = executeCommand(
          document,
          {
            type: "createStroke",
            payload: { seedEntityId: eid("closed"), width: 2 },
          },
          { commandId: "reject", idSerialInitial: 200 },
        );
        expect(result.status).toBe("rejected");
        expect(result.after).toEqual(document);
      }
    },
  );

  it.effect("roundtrips durable stroke paint and clones its gradient stops independently", () =>
    Effect.gen(function* () {
      const before = withStroke();
      const updated = commit(before, {
        type: "setStroke",
        payload: {
          strokeId: sid("s100"),
          paint: {
            type: "linear",
            angle: 90,
            stops: [
              { offset: 1, color: "#ABCDEF" },
              { offset: 0, color: "#FF0000" },
            ],
          },
        },
      }).after;
      const parsed = yield* parseShapeDocumentEffect(serializeShapeDocument(updated));
      expect(parsed).toEqual(updated);
      expect(updated.sketch.strokes?.[0]?.paint).toEqual({
        type: "linear",
        angle: 90,
        stops: [
          { offset: 0, color: "#ff0000" },
          { offset: 1, color: "#abcdef" },
        ],
      });
      expect(cloneSketchState(updated.sketch).strokes?.[0]?.paint).not.toBe(
        updated.sketch.strokes?.[0]?.paint,
      );
    }),
  );
});
