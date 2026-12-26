import { describe, expect, it } from "vitest";
import { unsafeBrandPointId } from "../../model/ids";
import type { ShapeDocument } from "../../model/shapeDocument";
import { defaultExportSettings, shapeDocumentVersion } from "../../model/shapeDocument";
import { makeIdSequencer } from "../idSequencer";
import { applyCreateCircle } from "./createCircleHandler";
import { applyCreateArc, applyCreateBezier } from "./createArcBezierHandlers";
import { applyCreateLine } from "./createLineHandler";
import { applyCreateRectangle } from "./createRectangleHandler";
import { applyCopyEntities } from "./copyEntitiesHandler";
import { applyPatchSet, invertPatchSet } from "../../transactions/patchApplier";

const p1 = unsafeBrandPointId("p1");
const p2 = unsafeBrandPointId("p2");
const p3 = unsafeBrandPointId("p3");
const p4 = unsafeBrandPointId("p4");

function documentWithCanonicalPoints(): ShapeDocument {
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: {
      constraints: [],
      dimensions: [],
      regions: [],
      entities: [],
      points: [
        { id: p1, x: 0, y: 0 },
        { id: p2, x: 5, y: 0 },
        { id: p3, x: 0, y: 5 },
        { id: p4, x: 10, y: 5 },
      ],
    },
    title: "Point placement",
    version: shapeDocumentVersion,
  };
}

const existing = (pointId: typeof p1) => ({
  kind: "existing" as const,
  pointId,
});

describe("canonical construction point placement", () => {
  it("reuses existing points without emitting duplicate point records", () => {
    const document = documentWithCanonicalPoints();
    const cases = [
      applyCreateLine(
        document,
        { construction: false, start: existing(p1), end: existing(p2) },
        makeIdSequencer(20),
      ),
      applyCreateCircle(
        document,
        { center: existing(p1), construction: false, radius: 3 },
        makeIdSequencer(20),
      ),
      applyCreateArc(
        document,
        {
          center: existing(p1),
          construction: false,
          start: existing(p2),
          end: existing(p3),
          sweepDirection: "positive",
        },
        makeIdSequencer(20),
      ),
      applyCreateBezier(
        document,
        {
          construction: false,
          start: existing(p1),
          control1: existing(p2),
          control2: existing(p3),
          end: existing(p4),
        },
        makeIdSequencer(20),
      ),
    ];

    for (const outcome of cases) {
      expect(outcome.ok).toBe(true);
      expect(outcome.patches.filter((patch) => patch.kind === "pointAdd")).toEqual([]);
    }
  });

  it("reuses the acquired rectangle diagonal and allocates only derived corners", () => {
    const outcome = applyCreateRectangle(
      documentWithCanonicalPoints(),
      { construction: false, first: existing(p1), second: existing(p4) },
      makeIdSequencer(20),
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.patches.filter((patch) => patch.kind === "pointAdd")).toHaveLength(2);
    if (!outcome.ok) return;
    const lines = outcome.nextDocument.sketch.entities.filter((entity) => entity.kind === "line");
    const endpointIds = lines.flatMap((line) => [line.startPointId, line.endPointId]);
    const endpointDegree = new Map(
      [...new Set(endpointIds)].map((pointId) => [
        pointId,
        endpointIds.filter((candidate) => candidate === pointId).length,
      ]),
    );
    expect(lines).toHaveLength(4);
    expect(new Set(endpointIds)).toHaveLength(4);
    expect([...endpointDegree.values()]).toEqual([2, 2, 2, 2]);
    expect(lines.some((line) => line.startPointId === p1 || line.endPointId === p1)).toBe(true);
    expect(lines.some((line) => line.startPointId === p4 || line.endPointId === p4)).toBe(true);
  });

  it("closes a three-line chain by reusing canonical endpoint identity", () => {
    const first = applyCreateLine(
      documentWithCanonicalPoints(),
      { construction: false, start: existing(p1), end: existing(p2) },
      makeIdSequencer(20),
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = applyCreateLine(
      first.nextDocument,
      { construction: false, start: existing(p2), end: existing(p3) },
      makeIdSequencer(30),
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    const third = applyCreateLine(
      second.nextDocument,
      { construction: false, start: existing(p3), end: existing(p1) },
      makeIdSequencer(40),
    );
    expect(third.ok).toBe(true);
    if (!third.ok) return;

    const lines = third.nextDocument.sketch.entities.filter((entity) => entity.kind === "line");
    const endpointIds = lines.flatMap((line) => [line.startPointId, line.endPointId]);
    expect(lines).toHaveLength(3);
    expect(new Set(endpointIds)).toEqual(new Set([p1, p2, p3]));
    for (const pointId of [p1, p2, p3]) {
      expect(endpointIds.filter((candidate) => candidate === pointId)).toHaveLength(2);
    }
    expect(third.nextDocument.sketch.points).toHaveLength(4);
  });

  it("duplicates a welded rectangle with one copied point per canonical corner", () => {
    const rectangle = applyCreateRectangle(
      documentWithCanonicalPoints(),
      { construction: false, first: existing(p1), second: existing(p4) },
      makeIdSequencer(20),
    );
    expect(rectangle.ok).toBe(true);
    if (!rectangle.ok) return;
    const sourceIds = rectangle.nextDocument.sketch.entities.map((entity) => entity.id);
    const duplicated = applyCopyEntities(
      rectangle.nextDocument,
      {
        basePoint: { x: 0, y: 0 },
        entityIds: sourceIds,
        targetPoint: { x: 20, y: 10 },
      },
      makeIdSequencer(50),
    );
    expect(duplicated.ok).toBe(true);
    expect(duplicated.patches.filter((patch) => patch.kind === "pointAdd")).toHaveLength(4);
    expect(duplicated.patches.filter((patch) => patch.kind === "entityAdd")).toHaveLength(4);
    if (!duplicated.ok) return;
    const copies = duplicated.nextDocument.sketch.entities.filter((entity) =>
      duplicated.selection?.some(
        (selection) => selection.kind === "entity" && selection.entityId === entity.id,
      ),
    );
    const copiedEndpointIds = copies.flatMap((entity) =>
      entity.kind === "line" ? [entity.startPointId, entity.endPointId] : [],
    );
    expect(new Set(copiedEndpointIds)).toHaveLength(4);
    for (const pointId of new Set(copiedEndpointIds)) {
      expect(copiedEndpointIds.filter((candidate) => candidate === pointId)).toHaveLength(2);
    }
  });

  it("round-trips a generated point-owning history walk through exact inverse patches", () => {
    const initial = documentWithCanonicalPoints();
    let document = initial;
    const history: Array<{
      before: ShapeDocument["sketch"];
      patches: ReturnType<typeof applyCreateLine>["patches"];
    }> = [];

    for (let index = 0; index < 10; index += 1) {
      const before = document.sketch;
      const outcome = applyCreateLine(
        document,
        {
          construction: false,
          start: { kind: "new", point: { x: index * 2, y: index } },
          end: { kind: "new", point: { x: index * 2 + 1, y: index + 0.5 } },
        },
        makeIdSequencer(100 + index * 10),
      );
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.patches.filter((patch) => patch.kind === "pointAdd")).toHaveLength(2);
      history.push({ before, patches: outcome.patches });
      document = outcome.nextDocument;
    }

    let walking = document.sketch;
    for (const entry of history.toReversed()) {
      walking = applyPatchSet(walking, invertPatchSet(entry.before, entry.patches));
    }
    expect(walking).toEqual(initial.sketch);
  });

  it("rejects missing existing point ids and inconsistent canonical arc radii", () => {
    const document = documentWithCanonicalPoints();
    expect(
      applyCreateCircle(
        document,
        {
          center: { kind: "existing", pointId: unsafeBrandPointId("missing") },
          construction: false,
          radius: 2,
        },
        makeIdSequencer(20),
      ).ok,
    ).toBe(false);
    expect(
      applyCreateArc(
        document,
        {
          center: existing(p1),
          construction: false,
          start: existing(p2),
          end: existing(p4),
          sweepDirection: "positive",
        },
        makeIdSequencer(20),
      ).ok,
    ).toBe(false);
  });

  it("rejects arcs with identical or coincident endpoints", () => {
    const document = documentWithCanonicalPoints();
    const samePointOutcome = applyCreateArc(
      document,
      {
        center: existing(p1),
        construction: false,
        start: existing(p2),
        end: existing(p2),
        sweepDirection: "positive",
      },
      makeIdSequencer(20),
    );
    const coincidentCoordinateOutcome = applyCreateArc(
      document,
      {
        center: existing(p1),
        construction: false,
        start: existing(p2),
        end: { kind: "new", point: { x: 5, y: 0 } },
        sweepDirection: "positive",
      },
      makeIdSequencer(20),
    );

    expect(samePointOutcome.ok).toBe(false);
    expect(samePointOutcome.message).toContain("use Circle");
    expect(coincidentCoordinateOutcome.ok).toBe(false);
    expect(coincidentCoordinateOutcome.message).toContain("use Circle");
  });
});
