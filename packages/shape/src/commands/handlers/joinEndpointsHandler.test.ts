import { describe, expect, it } from "vitest";
import { dimensionalConstraintId, entityId } from "../../test/idHelpers";
import { sketchFixture } from "../../test/sketchFixture";
import { createShapeDocument } from "../../model/shapeDocument";
import { getEntity, getPoint } from "../../model/sketch";
import { applyCoreTransaction } from "../../transactions/transactionApplier";
import { executeCommand } from "../executeCommand";

describe("joinEndpoints", () => {
  it("welds two open coincident endpoints with deterministic identity and exact inverse", () => {
    const before = document();
    const first = line(before, "first");
    const second = line(before, "second");
    const survivor = [first.endPointId, second.startPointId].sort()[0]!;
    const removed = survivor === first.endPointId ? second.startPointId : first.endPointId;
    const result = executeCommand(
      before,
      {
        payload: {
          first: { entityId: first.id, kind: "node", node: "end" },
          second: { entityId: second.id, kind: "node", node: "start" },
        },
        type: "joinEndpoints",
      },
      { commandId: "join-endpoints", idSerialInitial: 20 },
    );

    expect(result.status).toBe("committed");
    if (result.status !== "committed") return;
    expect(result.transaction.patches.map((patch) => patch.kind)).toEqual([
      "entityReplace",
      "pointRemove",
    ]);
    expect(getPoint(result.after.sketch, removed)).toBeUndefined();
    expect(line(result.after, "first").endPointId).toBe(survivor);
    expect(line(result.after, "second").startPointId).toBe(survivor);
    expect(result.selection).toEqual([
      { entityId: first.id, kind: "entity" },
      { entityId: second.id, kind: "entity" },
    ]);
    expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
    expect(applyCoreTransaction(before, result.transaction, "redo")).toEqual(result.after);
  });

  it("is payload-order deterministic", () => {
    const before = document();
    const firstCommand = command("first", "end", "second", "start");
    const secondCommand = command("second", "start", "first", "end");
    const first = executeCommand(before, firstCommand, { commandId: "first", idSerialInitial: 1 });
    const second = executeCommand(before, secondCommand, {
      commandId: "second",
      idSerialInitial: 1,
    });
    expect(first.status).toBe("committed");
    expect(second.status).toBe("committed");
    if (first.status !== "committed" || second.status !== "committed") return;
    expect(first.after).toEqual(second.after);
    expect(first.transaction.patches).toEqual(second.transaction.patches);
  });

  it("rejects gaps, closed incidences, unsupported nodes, locks, and durable point intent", () => {
    const base = document();
    const cases = [
      executeCommand(
        shiftedSecond(base),
        command("first", "end", "second", "start"),
        options("gap"),
      ),
      executeCommand(base, command("first", "midpoint", "second", "start"), options("node")),
      executeCommand(
        weldThird(base),
        command("first", "end", "second", "start"),
        options("degree"),
      ),
      executeCommand(lockFirst(base), command("first", "end", "second", "start"), options("lock")),
      executeCommand(
        constrainSecondStart(base),
        command("first", "end", "second", "start"),
        options("intent"),
      ),
    ];

    expect(cases.map((result) => result.status)).toEqual(Array(5).fill("rejected"));
    expect(cases.map((result) => (result.status === "rejected" ? result.message : null))).toEqual([
      "Join endpoints must coincide; move or extend them first",
      "Join target must be an entity endpoint",
      "Join requires two open endpoints",
      "Locked geometry cannot be joined",
      expect.stringContaining("Constraint join-intent references the endpoint"),
    ]);
  });
});

function document() {
  return createShapeDocument(
    sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [fixtureLine("first", 0, 0, 5, 0), fixtureLine("second", 5, 0, 10, 0)],
    }),
  );
}

function line(source: ReturnType<typeof document>, id: string) {
  const entity = getEntity(source.sketch, entityId(id));
  if (!entity || entity.kind !== "line") throw new Error(`Expected Line ${id}`);
  return entity;
}

function fixtureLine(id: string, x1: number, y1: number, x2: number, y2: number) {
  return {
    construction: false,
    end: { x: x2, y: y2 },
    id: entityId(id),
    kind: "line" as const,
    start: { x: x1, y: y1 },
  };
}

function command(
  firstId: string,
  firstNode: "end" | "midpoint" | "start",
  secondId: string,
  secondNode: "end" | "start",
) {
  return {
    payload: {
      first: { entityId: entityId(firstId), kind: "node" as const, node: firstNode },
      second: { entityId: entityId(secondId), kind: "node" as const, node: secondNode },
    },
    type: "joinEndpoints" as const,
  };
}

function options(commandId: string) {
  return { commandId, idSerialInitial: 1 };
}

function shiftedSecond(source: ReturnType<typeof document>) {
  const second = line(source, "second");
  return {
    ...source,
    sketch: {
      ...source.sketch,
      points: source.sketch.points.map((point) =>
        point.id === second.startPointId ? { ...point, x: point.x + 1 } : point,
      ),
    },
  };
}

function weldThird(source: ReturnType<typeof document>) {
  const first = line(source, "first");
  const third = fixtureLine("third", 5, 0, 5, 2);
  const sketch = sketchFixture({ constraints: [], dimensions: [], entities: [third] });
  const durableThird = sketch.entities[0];
  if (!durableThird || durableThird.kind !== "line") throw new Error("Expected third Line");
  return {
    ...source,
    sketch: {
      ...source.sketch,
      entities: [...source.sketch.entities, { ...durableThird, startPointId: first.endPointId }],
      points: [
        ...source.sketch.points,
        ...sketch.points.filter((point) => point.id !== durableThird.startPointId),
      ],
    },
  };
}

function lockFirst(source: ReturnType<typeof document>) {
  return {
    ...source,
    sketch: {
      ...source.sketch,
      entities: source.sketch.entities.map((entity) =>
        entity.id === "first" ? { ...entity, locked: true } : entity,
      ),
    },
  };
}

function constrainSecondStart(source: ReturnType<typeof document>): ReturnType<typeof document> {
  const second = line(source, "second");
  return {
    ...source,
    sketch: {
      ...source.sketch,
      constraints: [
        {
          id: dimensionalConstraintId("join-intent"),
          mode: "driving" as const,
          targets: [
            { kind: "point" as const, pointId: line(source, "first").startPointId },
            { kind: "point" as const, pointId: second.startPointId },
          ],
          type: "distance" as const,
          value: 5,
        },
      ],
    },
  };
}
