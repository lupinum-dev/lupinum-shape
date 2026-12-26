import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { continuityDiagnostic } from "../../constraints/continuityDiagnostics";
import {
  defaultExportSettings,
  shapeDocumentVersion,
  type ShapeDocument,
} from "../../model/shapeDocument";
import { entityId } from "../../test/idHelpers";
import { executeCoreCommandEffect } from "../../test/executeCommandEffect";
import { sketchFixture } from "../../test/sketchFixture";
import { applyCoreTransaction } from "../../transactions/transactionApplier";
import { makeIdSequencer } from "../idSequencer";
import { applyContinuityConstraint } from "./applyContinuityConstraintHandler";

describe("applyContinuityConstraint", () => {
  it("accepts Arc endpoints and rejects unsupported Smooth pairs before mutation", () => {
    const document = mixedContourDocument();
    const tangent = applyContinuityConstraint(
      document,
      {
        continuity: "tangent",
        first: { entityId: entityId("line"), kind: "node", node: "end" },
        second: { entityId: entityId("arc"), kind: "node", node: "arcStart" },
      },
      makeIdSequencer(1),
    );
    expect(tangent.ok).toBe(true);
    expect(tangent.patches).toEqual([
      expect.objectContaining({
        kind: "constraintAdd",
        constraint: expect.objectContaining({ type: "tangent" }),
      }),
    ]);

    const rejected = applyContinuityConstraint(
      document,
      {
        continuity: "smooth",
        first: { entityId: entityId("line"), kind: "node", node: "end" },
        second: { entityId: entityId("arc"), kind: "node", node: "arcStart" },
      },
      makeIdSequencer(1),
    );
    expect(rejected).toMatchObject({ ok: false, patches: [] });
    expect(rejected.message).toContain("at least one Bezier");
  });

  it.effect("commits welded Line/Arc tangent and Arc/Bezier G2 with inverse evidence", () =>
    Effect.gen(function* () {
      const before = mixedContourDocument();
      const tangent = yield* executeCoreCommandEffect(
        before,
        {
          payload: {
            continuity: "tangent",
            first: { entityId: entityId("line"), kind: "node", node: "end" },
            second: { entityId: entityId("arc"), kind: "node", node: "arcStart" },
          },
          type: "applyContinuityConstraint",
        },
        { commandId: "gw08-tangent", idSerialInitial: 1 },
      );
      expect(tangent.status).toBe("committed");
      if (tangent.status !== "committed") return;
      const tangentConstraint = tangent.after.sketch.constraints[0];
      if (!tangentConstraint || tangentConstraint.type !== "tangent") return;
      expect(continuityDiagnostic(tangent.after.sketch, tangentConstraint)).toMatchObject({
        tangentMatched: true,
      });
      const smooth = yield* executeCoreCommandEffect(
        tangent.after,
        {
          payload: {
            continuity: "smooth",
            first: { entityId: entityId("arc"), kind: "node", node: "arcEnd" },
            second: { entityId: entityId("bezier"), kind: "node", node: "start" },
          },
          type: "applyContinuityConstraint",
        },
        { commandId: "gw08-smooth", idSerialInitial: 20 },
      );
      expect(smooth.status).toBe("committed");
      if (smooth.status !== "committed") return;
      expect(tangent.transaction.inversePatches).toHaveLength(tangent.transaction.patches.length);
      expect(smooth.transaction.inversePatches).toHaveLength(smooth.transaction.patches.length);
      expect(applyCoreTransaction(tangent.after, tangent.transaction, "undo")).toEqual(before);
      expect(applyCoreTransaction(before, tangent.transaction, "redo")).toEqual(tangent.after);
      expect(applyCoreTransaction(smooth.after, smooth.transaction, "undo")).toEqual(tangent.after);
      expect(applyCoreTransaction(tangent.after, smooth.transaction, "redo")).toEqual(smooth.after);
      expect(smooth.after.sketch.points).toHaveLength(before.sketch.points.length);
      expect(smooth.after.sketch.constraints.map((constraint) => constraint.type)).toEqual([
        "tangent",
        "smooth",
      ]);
      const smoothConstraint = smooth.after.sketch.constraints[1];
      if (!smoothConstraint || smoothConstraint.type !== "smooth") return;
      expect(continuityDiagnostic(smooth.after.sketch, smoothConstraint)).toMatchObject({
        curvatureMismatch: expect.closeTo(0, 8),
        curvatureMatched: true,
        tangentMismatchRadians: expect.closeTo(0, 8),
        tangentMatched: true,
      });
    }),
  );

  it.effect(
    "rejects an unsupported pair at the command boundary without evidence or ID churn",
    () =>
      Effect.gen(function* () {
        const before = mixedContourDocument();
        const result = yield* executeCoreCommandEffect(
          before,
          {
            payload: {
              continuity: "smooth",
              first: { entityId: entityId("line"), kind: "node", node: "end" },
              second: { entityId: entityId("arc"), kind: "node", node: "arcStart" },
            },
            type: "applyContinuityConstraint",
          },
          { commandId: "gw08-rejected", idSerialInitial: 77 },
        );

        expect(result).toMatchObject({
          after: before,
          before,
          status: "rejected",
          transaction: null,
        });
        expect(result.after).toBe(before);
        expect(result.solverRecords).toBeUndefined();
      }),
  );
});

function mixedContourDocument(): ShapeDocument {
  const sketch = sketchFixture({
    constraints: [],
    dimensions: [],
    entities: [
      {
        construction: false,
        end: { x: 0, y: -2 },
        id: entityId("line"),
        kind: "line",
        start: { x: -2, y: -2 },
      },
      {
        center: { x: 0, y: 0 },
        construction: false,
        endAngle: 0,
        id: entityId("arc"),
        kind: "arc",
        radius: 2,
        startAngle: -Math.PI / 2,
      },
      {
        construction: false,
        control1: { x: 2, y: 1 },
        control2: { x: 1.25, y: 2 },
        end: { x: 0, y: 3 },
        id: entityId("bezier"),
        kind: "bezier",
        start: { x: 2, y: 0 },
      },
    ],
  });
  const line = sketch.entities.find((entity) => entity.id === entityId("line"));
  const arc = sketch.entities.find((entity) => entity.id === entityId("arc"));
  const bezier = sketch.entities.find((entity) => entity.id === entityId("bezier"));
  if (
    !line ||
    line.kind !== "line" ||
    !arc ||
    arc.kind !== "arc" ||
    !bezier ||
    bezier.kind !== "bezier"
  )
    throw new Error("Expected mixed contour fixture");
  const replacedPointIds = new Set([arc.startPointId, bezier.startPointId]);
  sketch.entities = sketch.entities.map((entity) =>
    entity.id === arc.id
      ? { ...arc, startPointId: line.endPointId }
      : entity.id === bezier.id
        ? { ...bezier, startPointId: arc.endPointId }
        : entity,
  );
  sketch.points = sketch.points.filter((point) => !replacedPointIds.has(point.id));
  return {
    exportSettings: { ...defaultExportSettings },
    sketch,
    title: "GW-08 mixed contour",
    version: shapeDocumentVersion,
  };
}
