import { sketchFixture } from "../../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  applyCreateArc,
  applyCreateBezier,
  type CreateArcPayload,
  type CreateBezierPayload,
} from "./createArcBezierHandlers";
import { executeCoreCommandEffect } from "../../test/executeCommandEffect";
import { makeIdSequencer } from "../idSequencer";
import type { ShapeDocument } from "../../model/shapeDocument";
import { defaultExportSettings, shapeDocumentVersion } from "../../model/shapeDocument";
import { resolveEntity } from "../../model/resolveEntity";
import { applyCoreTransaction } from "../../transactions/transactionApplier";
function emptyDocument(): ShapeDocument {
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({ entities: [], constraints: [], dimensions: [] }),
    title: "Shapes test",
    version: shapeDocumentVersion,
  };
}

describe("applyCreateArc (pure handler)", () => {
  it("rejects endpoints with inconsistent radii", () => {
    const sequencer = makeIdSequencer(1);
    const outcome = applyCreateArc(
      emptyDocument(),
      {
        center: { kind: "new", point: { x: 0, y: 0 } },
        start: { kind: "new", point: { x: 5, y: 0 } },
        end: { kind: "new", point: { x: 0, y: 4 } },
        sweepDirection: "positive",
        construction: false,
      },
      sequencer,
    );
    expect(outcome.ok).toBe(false);
  });

  it("emits an entityAdd for a valid arc", () => {
    const sequencer = makeIdSequencer(1);
    const outcome = applyCreateArc(
      emptyDocument(),
      {
        center: { kind: "new", point: { x: 0, y: 0 } },
        start: { kind: "new", point: { x: 5, y: 0 } },
        end: { kind: "new", point: { x: -5, y: 0 } },
        sweepDirection: "positive",
        construction: false,
      },
      sequencer,
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.patches.map((patch) => patch.kind)).toEqual([
      "pointAdd",
      "pointAdd",
      "pointAdd",
      "entityAdd",
    ]);
    const entityPatch = outcome.patches.find((patch) => patch.kind === "entityAdd");
    expect(
      entityPatch?.kind === "entityAdd" && entityPatch.entity.kind === "arc"
        ? entityPatch.entity.sweepDirection
        : null,
    ).toBe("positive");
  });
});

describe("applyCreateBezier (pure handler)", () => {
  it("rejects when any control point is non-finite", () => {
    const sequencer = makeIdSequencer(1);
    const outcome = applyCreateBezier(
      emptyDocument(),
      {
        start: { kind: "new", point: { x: 0, y: 0 } },
        control1: { kind: "new", point: { x: Number.NaN, y: 1 } },
        control2: { kind: "new", point: { x: 2, y: 1 } },
        end: { kind: "new", point: { x: 3, y: 0 } },
        construction: false,
      },
      sequencer,
    );
    expect(outcome.ok).toBe(false);
  });

  it("emits an entityAdd for a valid bezier", () => {
    const sequencer = makeIdSequencer(1);
    const outcome = applyCreateBezier(
      emptyDocument(),
      {
        start: { kind: "new", point: { x: 0, y: 0 } },
        control1: { kind: "new", point: { x: 1, y: 1 } },
        control2: { kind: "new", point: { x: 2, y: 1 } },
        end: { kind: "new", point: { x: 3, y: 0 } },
        construction: false,
      },
      sequencer,
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.patches.map((patch) => patch.kind)).toEqual([
      "pointAdd",
      "pointAdd",
      "pointAdd",
      "pointAdd",
      "entityAdd",
    ]);
  });
});

describe("end-to-end through executeCoreCommandEffect", () => {
  describe("direct command execution", () => {
    it.effect("createArc produces a committed result", () =>
      Effect.gen(function* () {
        const before = emptyDocument();
        const result = yield* executeCoreCommandEffect(
          before,
          {
            type: "createArc",
            payload: {
              center: { kind: "new", point: { x: 0, y: 0 } },
              start: { kind: "new", point: { x: 5, y: 0 } },
              end: { kind: "new", point: { x: 0, y: -5 } },
              sweepDirection: "negative",
              construction: false,
            } satisfies CreateArcPayload,
          },
          { commandId: "arc-1", idSerialInitial: 1 },
        );
        expect(result.status).toBe("committed");
        if (result.status === "committed") {
          const entity = result.after.sketch.entities[0];
          expect(entity?.kind).toBe("arc");
          if (!entity || entity.kind !== "arc") throw new Error("Expected durable arc");
          expect(entity.sweepDirection).toBe("negative");
          expect(new Set([entity.centerPointId, entity.startPointId, entity.endPointId]).size).toBe(
            3,
          );
          const resolved = resolveEntity(result.after.sketch, entity);
          expect(resolved.kind).toBe("arc");
          if (resolved.kind !== "arc") throw new Error("Expected resolved arc");
          expect(resolved.radius).toBeCloseTo(5, 12);
          expect(resolved.start).toEqual({ x: 5, y: 0 });
          expect(resolved.end.x).toBeCloseTo(0, 12);
          expect(resolved.end.y).toBeCloseTo(-5, 12);
          expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
          expect(applyCoreTransaction(before, result.transaction, "redo").sketch).toEqual(
            result.after.sketch,
          );
        }
      }),
    );

    it.effect("createArc preserves a positive major sweep", () =>
      Effect.gen(function* () {
        const result = yield* executeCoreCommandEffect(
          emptyDocument(),
          {
            type: "createArc",
            payload: {
              center: { kind: "new", point: { x: 0, y: 0 } },
              start: { kind: "new", point: { x: 5, y: 0 } },
              end: { kind: "new", point: { x: 0, y: -5 } },
              sweepDirection: "positive",
              construction: false,
            } satisfies CreateArcPayload,
          },
          { commandId: "major-arc", idSerialInitial: 1 },
        );

        expect(result.status).toBe("committed");
        if (result.status !== "committed") return;
        const entity = result.after.sketch.entities[0];
        if (!entity || entity.kind !== "arc") throw new Error("Expected durable arc");
        expect(entity.sweepDirection).toBe("positive");
        const resolved = resolveEntity(result.after.sketch, entity);
        if (resolved.kind !== "arc") throw new Error("Expected resolved arc");
        expect(resolved.endAngle - resolved.startAngle).toBeCloseTo((Math.PI * 3) / 2, 12);
      }),
    );

    it.effect("createBezier produces a committed result", () =>
      Effect.gen(function* () {
        const result = yield* executeCoreCommandEffect(
          emptyDocument(),
          {
            type: "createBezier",
            payload: {
              start: { kind: "new", point: { x: 0, y: 0 } },
              control1: { kind: "new", point: { x: 1, y: 1 } },
              control2: { kind: "new", point: { x: 2, y: 1 } },
              end: { kind: "new", point: { x: 3, y: 0 } },
              construction: false,
            } satisfies CreateBezierPayload,
          },
          { commandId: "bezier-1", idSerialInitial: 1 },
        );
        expect(result.status).toBe("committed");
      }),
    );
  });
});
