import { describe, expect, it } from "vitest";
import { createShapeDocument } from "../../model/shapeDocument";
import { unsafeBrandPointId } from "../../model/ids";
import { resolveEntities } from "../../model/resolveEntity";
import { sketchFixture } from "../../test/sketchFixture";
import { applyCoreTransaction } from "../../transactions/transactionApplier";
import { executeCommand } from "../executeCommand";
import { makeIdSequencer } from "../idSequencer";
import { applySplitEdge } from "./splitEdgeHandler";
import { constraintId, entityId } from "../../test/idHelpers";
import type { SketchConstraint } from "../../model/constraint";

describe("splitEdge", () => {
  it("replaces one Line with two fresh ordered entities and exact inverse evidence", () => {
    const before = document();
    const result = executeCommand(
      before,
      { payload: { entityId: entityId("source"), parameter: 0.375 }, type: "splitEdge" },
      { commandId: "split-line", idSerialInitial: 10 },
    );

    expect(result.status).toBe("committed");
    if (result.status !== "committed") return;
    expect(result.transaction.patches.map((patch) => patch.kind)).toEqual([
      "pointAdd",
      "entityRemove",
      "entityAdd",
      "entityAdd",
    ]);
    expect(result.transaction.changedEntityIds).toEqual([
      entityId("source"),
      entityId("e11"),
      entityId("e12"),
    ]);
    expect(result.transaction.changedPointIds).toEqual([unsafeBrandPointId("p10")]);
    expect(result.selection).toEqual([
      { entityId: entityId("e11"), kind: "entity" },
      { entityId: entityId("e12"), kind: "entity" },
    ]);
    expect(result.after.sketch.entities.map((entity) => entity.id)).toEqual([
      entityId("before"),
      entityId("e11"),
      entityId("e12"),
      entityId("after"),
    ]);
    const [prefix, suffix] = resolveEntities(result.after.sketch).filter(
      (entity) => entity.id === "e11" || entity.id === "e12",
    );
    expect(prefix).toMatchObject({
      appearance: { stroke: "currentColor", strokeWidth: 2 },
      construction: true,
      end: { x: 3, y: 0 },
      endPointId: "p10",
      exportRole: "source",
      hidden: true,
      label: "Original label",
      start: { x: 0, y: 0 },
    });
    expect(suffix).toMatchObject({
      appearance: { stroke: "currentColor", strokeWidth: 2 },
      construction: true,
      end: { x: 8, y: 0 },
      exportRole: "source",
      hidden: true,
      start: { x: 3, y: 0 },
      startPointId: "p10",
    });
    expect(suffix).not.toHaveProperty("label");
    expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
    expect(applyCoreTransaction(before, result.transaction, "redo")).toEqual(result.after);
  });

  it("reuses only an explicitly supplied matching point", () => {
    const base = document();
    const splitPointId = unsafeBrandPointId("existing-split");
    const before = withSketch(base, {
      points: [...base.sketch.points, { id: splitPointId, x: 3, y: 0 }],
    });
    const outcome = applySplitEdge(
      before,
      { entityId: entityId("source"), parameter: 0.375, splitPointId },
      makeIdSequencer(20),
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.patches.map((patch) => patch.kind)).toEqual([
      "entityRemove",
      "entityAdd",
      "entityAdd",
    ]);
    if (!outcome.ok) return;
    const lines = resolveEntities(outcome.nextDocument.sketch).filter(
      (entity) => entity.id === "e20" || entity.id === "e21",
    );
    expect(lines.map((line) => (line.kind === "line" ? line.endPointId : null))).toContain(
      splitPointId,
    );
    expect(lines.map((line) => (line.kind === "line" ? line.startPointId : null))).toContain(
      splitPointId,
    );
  });

  it("preserves point-only relations and repairs one-entity axis constraints", () => {
    const pointOnlyBase = document();
    const source = pointOnlyBase.sketch.entities.find((entity) => entity.id === "source");
    if (!source || source.kind !== "line") throw new Error("Expected source Line");
    const pointOnly = withSketch(pointOnlyBase, {
      constraints: [
        {
          id: constraintId("distance"),
          targets: [
            { kind: "point", pointId: source.startPointId },
            { kind: "point", pointId: source.endPointId },
          ],
          mode: "driving",
          type: "distance",
          value: 8,
        },
      ],
    });
    expect(
      applySplitEdge(
        pointOnly,
        { entityId: entityId("source"), parameter: 0.5 },
        makeIdSequencer(30),
      ).ok,
    ).toBe(true);

    const entityTargetBase = document();
    const entityTarget = withSketch(entityTargetBase, {
      constraints: [
        {
          id: constraintId("horizontal"),
          targets: [{ entityId: entityId("source"), kind: "entity" }],
          type: "horizontal",
        },
      ],
    });
    const repaired = executeCommand(
      entityTarget,
      { payload: { entityId: entityId("source"), parameter: 0.5 }, type: "splitEdge" },
      { commandId: "split-axis", idSerialInitial: 30 },
    );
    expect(repaired.status).toBe("committed");
    if (repaired.status !== "committed") return;
    expect(repaired.transaction.patches.map((patch) => patch.kind)).toEqual([
      "pointAdd",
      "entityRemove",
      "entityAdd",
      "entityAdd",
      "constraintReplace",
      "constraintAdd",
    ]);
    expect(repaired.transaction.changedConstraintIds).toEqual([
      constraintId("horizontal"),
      constraintId("c33"),
    ]);
    expect(repaired.after.sketch.constraints).toEqual([
      {
        id: constraintId("horizontal"),
        targets: [{ entityId: entityId("e31"), kind: "entity" }],
        type: "horizontal",
      },
      {
        id: constraintId("c33"),
        targets: [{ entityId: entityId("e32"), kind: "entity" }],
        type: "horizontal",
      },
    ]);
    expect(applyCoreTransaction(repaired.after, repaired.transaction, "undo")).toEqual(
      entityTarget,
    );
    expect(applyCoreTransaction(entityTarget, repaired.transaction, "redo")).toEqual(
      repaired.after,
    );
  });

  it("repairs exact line relations for both fresh children with deterministic ids", () => {
    for (const type of ["parallel", "perpendicular"] as const) {
      const base = document();
      const beforeLine = base.sketch.entities.find((entity) => entity.id === "before");
      if (!beforeLine || beforeLine.kind !== "line") throw new Error("Expected before Line");
      const before = withSketch(base, {
        constraints: [
          {
            id: constraintId(type),
            targets: [
              { entityId: entityId("before"), kind: "entity" },
              { entityId: entityId("source"), kind: "entity" },
            ],
            type,
          },
        ],
        points:
          type === "perpendicular"
            ? base.sketch.points.map((point) =>
                point.id === beforeLine.endPointId ? { ...point, x: -2, y: 1 } : point,
              )
            : base.sketch.points,
      });
      const result = executeCommand(
        before,
        { payload: { entityId: entityId("source"), parameter: 0.5 }, type: "splitEdge" },
        { commandId: `split-${type}`, idSerialInitial: 40 },
      );
      expect(result.status).toBe("committed");
      if (result.status !== "committed") continue;
      expect(result.after.sketch.constraints).toEqual([
        {
          id: constraintId(type),
          targets: [
            { entityId: entityId("before"), kind: "entity" },
            { entityId: entityId("e41"), kind: "entity" },
          ],
          type,
        },
        {
          id: constraintId("c43"),
          targets: [
            { entityId: entityId("before"), kind: "entity" },
            { entityId: entityId("e42"), kind: "entity" },
          ],
          type,
        },
      ]);
      expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
    }
  });

  it("remaps tangent endpoint incidence while preserving the constraint id", () => {
    for (const node of ["start", "end"] as const) {
      const before = createShapeDocument(
        sketchFixture({
          constraints: [
            {
              id: constraintId(`tangent-${node}`),
              targets: [
                { entityId: entityId("source"), kind: "node", node },
                {
                  entityId: entityId("curve"),
                  kind: "node",
                  node: node === "start" ? "end" : "start",
                },
              ],
              type: "tangent",
            },
          ],
          dimensions: [],
          entities: [
            line("source", 0, 0, 8, 0),
            {
              construction: false,
              control1: node === "start" ? { x: -2, y: 0 } : { x: 9, y: 0 },
              control2: node === "start" ? { x: -1, y: 0 } : { x: 10, y: 0 },
              end: node === "start" ? { x: 0, y: 0 } : { x: 11, y: 0 },
              id: entityId("curve"),
              kind: "bezier",
              start: node === "start" ? { x: -3, y: 0 } : { x: 8, y: 0 },
            },
          ],
          weldByCoordinate: true,
        }),
      );
      const result = executeCommand(
        before,
        { payload: { entityId: entityId("source"), parameter: 0.5 }, type: "splitEdge" },
        { commandId: `split-tangent-${node}`, idSerialInitial: 50 },
      );
      expect(result.status).toBe("committed");
      if (result.status !== "committed") continue;
      expect(result.transaction.changedConstraintIds).toEqual([constraintId(`tangent-${node}`)]);
      expect(result.after.sketch.constraints[0]).toMatchObject({
        id: constraintId(`tangent-${node}`),
        targets: [
          {
            entityId: node === "start" ? entityId("e51") : entityId("e52"),
            kind: "node",
            node,
          },
          {
            entityId: entityId("curve"),
            kind: "node",
            node: node === "start" ? "end" : "start",
          },
        ],
      });
      expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
    }
  });

  it("rejects ambiguous or malformed source-target repairs without mutation", () => {
    const cases: SketchConstraint[] = [
      {
        id: constraintId("equal"),
        targets: [
          { entityId: entityId("source"), kind: "entity" as const },
          { entityId: entityId("before"), kind: "entity" as const },
        ],
        type: "equal" as const,
      },
      {
        id: constraintId("fixed"),
        targets: [{ entityId: entityId("source"), kind: "entity" as const }],
        type: "fixed" as const,
      },
      {
        axis: { entityId: entityId("after"), kind: "entity" as const },
        counterparts: [
          { entityId: entityId("source"), kind: "entity" as const },
          { entityId: entityId("before"), kind: "entity" as const },
        ],
        id: constraintId("mirror"),
        type: "mirror" as const,
      },
      {
        id: constraintId("angle"),
        targets: [
          { entityId: entityId("source"), kind: "entity" as const },
          { entityId: entityId("before"), kind: "entity" as const },
        ],
        mode: "driving" as const,
        type: "angle" as const,
        value: 0,
      },
      {
        id: constraintId("malformed-tangent"),
        targets: [
          { entityId: entityId("source"), kind: "node" as const, node: "midpoint" as const },
          { entityId: entityId("before"), kind: "node" as const, node: "end" as const },
        ],
        type: "tangent" as const,
      },
      {
        id: constraintId("multiple-source"),
        targets: [
          { entityId: entityId("source"), kind: "entity" as const },
          { entityId: entityId("source"), kind: "entity" as const },
        ],
        type: "parallel" as const,
      },
    ];

    for (const constraint of cases) {
      const before = withSketch(document(), { constraints: [constraint] });
      const sequencer = makeIdSequencer(60);
      const result = applySplitEdge(
        before,
        { entityId: entityId("source"), parameter: 0.5 },
        sequencer,
      );
      expect(result, constraint.id).toMatchObject({ ok: false, patches: [] });
      expect(sequencer.snapshot(), constraint.id).toEqual({ next: 60 });
      expect(
        before.sketch.entities.map((entity) => entity.id),
        constraint.id,
      ).toContain(entityId("source"));
    }
  });

  it("rejects locks, endpoint/minimum-feature splits, and mismatched existing points", () => {
    const lockedBase = document();
    const locked = withSketch(lockedBase, {
      entities: lockedBase.sketch.entities.map((entity) =>
        entity.id === "source" ? { ...entity, locked: true } : entity,
      ),
    });
    const lockedResult = applySplitEdge(
      locked,
      { entityId: entityId("source"), parameter: 0.5 },
      makeIdSequencer(1),
    );
    expect(lockedResult).toMatchObject({ ok: false, patches: [] });
    expect(lockedResult.diagnostics[0]).toMatchObject({
      _tag: "edit.blocked_by_lock",
      code: "edit.blocked_by_lock",
      entityId: entityId("source"),
    });

    for (const parameter of [Number.NaN, 0, 1, 1e-8]) {
      expect(
        applySplitEdge(document(), { entityId: entityId("source"), parameter }, makeIdSequencer(1)),
      ).toMatchObject({ ok: false, patches: [] });
    }

    const degenerateBase = document();
    const source = degenerateBase.sketch.entities.find((entity) => entity.id === "source");
    if (!source || source.kind !== "line") throw new Error("Expected source Line");
    const start = degenerateBase.sketch.points.find((point) => point.id === source.startPointId);
    if (!start) throw new Error("Expected source start point");
    const degenerate = withSketch(degenerateBase, {
      points: degenerateBase.sketch.points.map((point) =>
        point.id === source.endPointId ? { ...point, x: start.x, y: start.y } : point,
      ),
    });
    expect(
      applySplitEdge(
        degenerate,
        { entityId: entityId("source"), parameter: 0.5 },
        makeIdSequencer(1),
      ),
    ).toMatchObject({ ok: false, patches: [] });

    const mismatchedBase = document();
    const pointId = unsafeBrandPointId("off-line");
    const mismatched = withSketch(mismatchedBase, {
      points: [...mismatchedBase.sketch.points, { id: pointId, x: 4, y: 1 }],
    });
    expect(
      applySplitEdge(
        mismatched,
        { entityId: entityId("source"), parameter: 0.5, splitPointId: pointId },
        makeIdSequencer(1),
      ),
    ).toMatchObject({ ok: false, patches: [] });
  });
});

function document() {
  return createShapeDocument(
    sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        line("before", -2, 0, -1, 0),
        {
          ...line("source", 0, 0, 8, 0),
          appearance: { stroke: "currentColor", strokeWidth: 2 },
          construction: true,
          exportRole: "source",
          hidden: true,
          label: "Original label",
        },
        line("after", 9, 0, 10, 0),
      ],
    }),
  );
}

function withSketch(
  source: ReturnType<typeof document>,
  sketch: Partial<ReturnType<typeof document>["sketch"]>,
) {
  return { ...source, sketch: { ...source.sketch, ...sketch } };
}

function line(id: string, startX: number, startY: number, endX: number, endY: number) {
  return {
    construction: false,
    end: { x: endX, y: endY },
    id: entityId(id),
    kind: "line" as const,
    start: { x: startX, y: startY },
  };
}
