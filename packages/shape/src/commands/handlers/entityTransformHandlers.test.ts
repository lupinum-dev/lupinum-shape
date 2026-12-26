import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  defaultExportSettings,
  shapeDocumentVersion,
  type ShapeDocument,
} from "../../model/shapeDocument";
import { constraintId, entityId } from "../../test/idHelpers";
import { resolvedFixtureEntity, sketchFixture } from "../../test/sketchFixture";
import { executeCoreCommandEffect } from "../../test/executeCommandEffect";

describe("solver-maintained entity transforms", () => {
  it.effect("rotates a Line exactly around the explicit base point", () =>
    Effect.gen(function* () {
      const id = entityId("line");
      const before = document([
        { construction: false, end: { x: 12, y: 10 }, id, kind: "line", start: { x: 10, y: 10 } },
      ]);

      const result = yield* executeCoreCommandEffect(
        before,
        {
          type: "rotateEntities",
          payload: { angleRadians: Math.PI / 2, basePoint: { x: 10, y: 10 }, entityIds: [id] },
        },
        { commandId: "rotate-line", idSerialInitial: 1 },
      );

      expect(result.status).toBe("committed");
      if (result.status !== "committed") return;
      const line = resolvedFixtureEntity(result.after.sketch, id, "line");
      expect(line.start).toEqual({ x: 10, y: 10 });
      expect(line.end).toEqual({ x: 10, y: 12 });
      expect(result.transaction.patches.every((patch) => patch.kind === "pointReplace")).toBe(true);
    }),
  );

  it.effect("scales coordinates and intrinsic radii with one exact factor", () =>
    Effect.gen(function* () {
      const circleId = entityId("circle");
      const ellipseId = entityId("ellipse");
      const before = document([
        { center: { x: 3, y: 2 }, construction: false, id: circleId, kind: "circle", radius: 4 },
        {
          center: { x: -1, y: 4 },
          construction: false,
          id: ellipseId,
          kind: "ellipse",
          radiusX: 5,
          radiusY: 2,
        },
      ]);

      const result = yield* executeCoreCommandEffect(
        before,
        {
          type: "scaleEntities",
          payload: { basePoint: { x: 1, y: 2 }, entityIds: [circleId, ellipseId], factor: 2 },
        },
        { commandId: "scale-round", idSerialInitial: 1 },
      );

      expect(result.status).toBe("committed");
      if (result.status !== "committed") return;
      const circle = resolvedFixtureEntity(result.after.sketch, circleId, "circle");
      const ellipse = resolvedFixtureEntity(result.after.sketch, ellipseId, "ellipse");
      expect(circle).toMatchObject({ center: { x: 5, y: 2 }, radius: 8 });
      expect(ellipse).toMatchObject({ center: { x: -3, y: 6 }, radiusX: 10, radiusY: 4 });
    }),
  );

  it.effect("rejects locked, incompatible constrained, and collapsed transforms atomically", () =>
    Effect.gen(function* () {
      const lockedId = entityId("locked");
      const locked = document([
        {
          construction: false,
          end: { x: 4, y: 0 },
          id: lockedId,
          kind: "line",
          locked: true,
          start: { x: 0, y: 0 },
        },
      ]);
      const lockedResult = yield* executeCoreCommandEffect(
        locked,
        {
          type: "rotateEntities",
          payload: { angleRadians: 1, basePoint: { x: 0, y: 0 }, entityIds: [lockedId] },
        },
        { commandId: "rotate-locked", idSerialInitial: 1 },
      );
      expect(lockedResult).toMatchObject({
        diagnostics: [{ code: "fixed-geometry" }],
        status: "rejected",
      });
      expect(lockedResult.after).toEqual(locked);

      const horizontalId = entityId("horizontal");
      const horizontal = document(
        [
          {
            construction: false,
            end: { x: 4, y: 0 },
            id: horizontalId,
            kind: "line",
            start: { x: 0, y: 0 },
          },
        ],
        [
          {
            id: constraintId("horizontal"),
            targets: [{ entityId: horizontalId, kind: "entity" }],
            type: "horizontal",
          },
        ],
      );
      const conflict = yield* executeCoreCommandEffect(
        horizontal,
        {
          type: "rotateEntities",
          payload: {
            angleRadians: Math.PI / 2,
            basePoint: { x: 0, y: 0 },
            entityIds: [horizontalId],
          },
        },
        { commandId: "rotate-horizontal", idSerialInitial: 1 },
      );
      expect(conflict.status).toBe("rejected");
      expect(conflict.after).toEqual(horizontal);

      const tinyId = entityId("tiny");
      const normal = document([
        {
          construction: false,
          end: { x: 1, y: 0 },
          id: tinyId,
          kind: "line",
          start: { x: 0, y: 0 },
        },
      ]);
      const collapsed = yield* executeCoreCommandEffect(
        normal,
        {
          type: "scaleEntities",
          payload: { basePoint: { x: 0, y: 0 }, entityIds: [tinyId], factor: 1e-20 },
        },
        { commandId: "scale-collapse", idSerialInitial: 1 },
      );
      expect(collapsed.status).toBe("rejected");
      expect(collapsed.after).toEqual(normal);
    }),
  );
});

function document(
  entities: Parameters<typeof sketchFixture>[0]["entities"],
  constraints: Parameters<typeof sketchFixture>[0]["constraints"] = [],
): ShapeDocument {
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({ constraints, dimensions: [], entities }),
    title: "Transform test",
    version: shapeDocumentVersion,
  };
}
