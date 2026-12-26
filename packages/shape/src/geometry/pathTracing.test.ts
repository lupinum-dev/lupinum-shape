import { describe, expect, it } from "vitest";
import { entityId } from "../test/idHelpers";
import { resolveEntities } from "../model/resolveEntity";
import { sketchFixture, type FixtureResolvedLineEntity } from "../test/sketchFixture";
import { tracePathComponent } from "./pathTracing";

describe("tracePathComponent", () => {
  it("traces an open Line chain deterministically and reports the seed storage direction", () => {
    const entities = resolved([
      line("middle", { x: 4, y: 0 }, { x: 8, y: 2 }),
      line("last", { x: 12, y: 2 }, { x: 8, y: 2 }),
      line("first", { x: 4, y: 0 }, { x: 0, y: 0 }),
    ]);
    const result = tracePathComponent(entities, entityId("middle"));
    expect(result).toMatchObject({
      ok: true,
      path: {
        edges: [
          { direction: "reverse", entityId: "first" },
          { direction: "forward", entityId: "middle" },
          { direction: "reverse", entityId: "last" },
        ],
        kind: "open",
        seedDirection: "forward",
      },
    });
  });

  it("anchors a closed trace at the seed authored start and visits every edge once", () => {
    const entities = resolved([
      line("left", { x: 0, y: 4 }, { x: 0, y: 0 }),
      line("top", { x: 4, y: 4 }, { x: 0, y: 4 }),
      line("seed", { x: 0, y: 0 }, { x: 4, y: 0 }),
      line("right", { x: 4, y: 0 }, { x: 4, y: 4 }),
    ]);
    const result = tracePathComponent(entities, entityId("seed"));
    expect(result).toMatchObject({
      ok: true,
      path: {
        edges: [
          { direction: "forward", entityId: "seed" },
          { direction: "forward", entityId: "right" },
          { direction: "forward", entityId: "top" },
          { direction: "forward", entityId: "left" },
        ],
        kind: "closed",
        seedDirection: "forward",
      },
    });
    if (result.ok) expect(result.path.endPointId).toBe(result.path.startPointId);
  });

  it("rejects branches, degenerate edges, and unsupported seeds actionably", () => {
    const branched = resolved([
      line("a", { x: 0, y: 0 }, { x: 4, y: 0 }),
      line("b", { x: 4, y: 0 }, { x: 8, y: 0 }),
      line("c", { x: 4, y: 0 }, { x: 4, y: 4 }),
    ]);
    expect(tracePathComponent(branched, entityId("a"))).toMatchObject({
      message: expect.stringContaining("branches"),
      ok: false,
    });

    const degenerateState = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [line("same", { x: 0, y: 0 }, { x: 1, y: 0 })],
    });
    const same = degenerateState.entities[0];
    if (!same || same.kind !== "line") throw new Error("Expected Line");
    const degenerate = resolveEntities({
      ...degenerateState,
      entities: [{ ...same, endPointId: same.startPointId }],
    });
    expect(tracePathComponent(degenerate, same.id)).toMatchObject({
      message: expect.stringContaining("same start and end"),
      ok: false,
    });
    expect(tracePathComponent(branched, entityId("missing"))).toEqual({
      message: "Offset seed missing is not a path entity",
      ok: false,
    });
  });
});

function resolved(lines: FixtureResolvedLineEntity[]) {
  return resolveEntities(
    sketchFixture({ constraints: [], dimensions: [], entities: lines, weldByCoordinate: true }),
  );
}

function line(
  id: string,
  start: { x: number; y: number },
  end: { x: number; y: number },
): FixtureResolvedLineEntity {
  return { construction: false, end, id: entityId(id), kind: "line", start };
}
