import { describe, expect, it } from "vitest";
import type { SketchState } from "../model/sketch";
import { unsafeBrandPointId } from "../model/ids";
import { resolveEntities } from "../model/resolveEntity";
import { entityId } from "../test/idHelpers";
import { rebuildClosedContours } from "./connectivity";
import { serializeContourPath } from "./contourPaths";
import { approximateClosedContour } from "./contourApproximation";
import { splitSquareFixture } from "../test/splitSquareFixture";

const p = (id: string) => unsafeBrandPointId(id);

function resolve(state: Pick<SketchState, "entities" | "points">) {
  return resolveEntities({ constraints: [], dimensions: [], regions: [], ...state });
}

function rectangle(order = ["l1", "l2", "l3", "l4"]) {
  const entities: SketchState["entities"] = [
    {
      id: entityId("l1"),
      kind: "line",
      startPointId: p("p1"),
      endPointId: p("p2"),
      construction: false,
    },
    {
      id: entityId("l2"),
      kind: "line",
      startPointId: p("p2"),
      endPointId: p("p3"),
      construction: false,
    },
    {
      id: entityId("l3"),
      kind: "line",
      startPointId: p("p3"),
      endPointId: p("p4"),
      construction: false,
    },
    {
      id: entityId("l4"),
      kind: "line",
      startPointId: p("p4"),
      endPointId: p("p1"),
      construction: false,
    },
  ];
  return resolve({
    entities: order.map((id) => entities.find((entity) => entity.id === id)!),
    points: [
      { id: p("p1"), x: 0, y: 0 },
      { id: p("p2"), x: 10, y: 0 },
      { id: p("p3"), x: 10, y: 10 },
      { id: p("p4"), x: 0, y: 10 },
    ],
  });
}

describe("derived contour connectivity", () => {
  it("finds the two faces of a square split at x=4 independently of edge order and direction", () => {
    const entities = resolveEntities(splitSquareFixture());
    const result = rebuildClosedContours(entities);
    expect(result.diagnostics).toEqual([]);
    expect(result.contours.map((contour) => contour.entityIds)).toEqual([
      ["bottom-left", "left", "middle", "top-left"],
      ["bottom-right", "middle", "right", "top-right"],
    ]);
    const byId = new Map(entities.map((entity) => [entity.id, entity]));
    expect(
      result.contours.map((contour) => {
        const approximation = approximateClosedContour(contour, byId);
        if (!approximation.ok) throw new Error(approximation.reason);
        return Math.abs(approximation.value.signedArea);
      }),
    ).toEqual([40, 60]);
    expect(rebuildClosedContours([...entities].reverse())).toEqual(result);
    const reversed = entities.map((entity) => {
      if (entity.kind !== "line") return entity;
      return {
        ...entity,
        start: entity.end,
        end: entity.start,
        startPointId: entity.endPointId,
        endPointId: entity.startPointId,
      };
    });
    expect(
      rebuildClosedContours(reversed).contours.map(({ entityIds, id, pointIds }) => ({
        entityIds,
        id,
        pointIds,
      })),
    ).toEqual(result.contours.map(({ entityIds, id, pointIds }) => ({ entityIds, id, pointIds })));
  });

  it("ignores a dangling T branch from the middle of a split square", () => {
    const state = splitSquareFixture();
    state.points.push({ id: p("m"), x: 4, y: 5 }, { id: p("tip"), x: 2, y: 5 });
    state.entities = state.entities.filter((entity) => entity.id !== "middle");
    state.entities.push(
      line("middle-top", "b", "m"),
      line("middle-bottom", "m", "e"),
      line("dangling", "m", "tip"),
    );
    const entities = resolveEntities(state);
    const result = rebuildClosedContours(entities);
    expect(result.diagnostics).toEqual([]);
    expect(result.contours.map((contour) => contour.entityIds)).toEqual([
      ["bottom-left", "left", "middle-bottom", "middle-top", "top-left"],
      ["bottom-right", "middle-bottom", "middle-top", "right", "top-right"],
    ]);
    const byId = new Map(entities.map((entity) => [entity.id, entity]));
    expect(
      result.contours.map((contour) => {
        const approximation = approximateClosedContour(contour, byId);
        if (!approximation.ok) throw new Error(approximation.reason);
        return Math.abs(approximation.value.signedArea);
      }),
    ).toEqual([40, 60]);
  });

  it("finds both faces of a lens formed by two arcs and a chord", () => {
    const entities = resolve({
      points: [
        { id: p("a"), x: -5, y: 0 },
        { id: p("b"), x: 5, y: 0 },
        { id: p("center"), x: 0, y: 0 },
      ],
      entities: [
        {
          id: entityId("upper"),
          kind: "arc",
          startPointId: p("a"),
          endPointId: p("b"),
          centerPointId: p("center"),
          sweepDirection: "positive",
          construction: false,
        },
        {
          id: entityId("lower"),
          kind: "arc",
          startPointId: p("a"),
          endPointId: p("b"),
          centerPointId: p("center"),
          sweepDirection: "negative",
          construction: false,
        },
        line("chord", "a", "b"),
      ],
    });
    const result = rebuildClosedContours(entities);
    expect(result.diagnostics).toEqual([]);
    expect(result.contours.map((contour) => contour.entityIds)).toEqual([
      ["chord", "lower"],
      ["chord", "upper"],
    ]);
    expect(
      result.contours.map(
        (contour) => contour.edges.find((edge) => edge.entityId === "chord")?.direction,
      ),
    ).toEqual(["reverse", "forward"]);
  });

  it("orders tangent Bezier branches on opposite sides of a straight chord", () => {
    const entities = resolve({
      points: [
        { id: p("a"), x: -5, y: 0 },
        { id: p("b"), x: 5, y: 0 },
        { id: p("tangent"), x: -3, y: 0 },
        { id: p("upper-control"), x: 3, y: -4 },
        { id: p("lower-control"), x: 3, y: 4 },
      ],
      entities: [
        {
          id: entityId("upper"),
          kind: "bezier",
          startPointId: p("a"),
          endPointId: p("b"),
          control1PointId: p("tangent"),
          control2PointId: p("upper-control"),
          construction: false,
        },
        {
          id: entityId("lower"),
          kind: "bezier",
          startPointId: p("a"),
          endPointId: p("b"),
          control1PointId: p("tangent"),
          control2PointId: p("lower-control"),
          construction: false,
        },
        line("chord", "a", "b"),
      ],
    });
    const result = rebuildClosedContours(entities);
    expect(result.diagnostics).toEqual([]);
    expect(result.contours.map((contour) => contour.entityIds)).toEqual([
      ["chord", "lower"],
      ["chord", "upper"],
    ]);
    expect(
      result.contours.map(
        (contour) => contour.edges.find((edge) => edge.entityId === "chord")?.direction,
      ),
    ).toEqual(["reverse", "forward"]);
  });

  it("is independent of entity array permutation", () => {
    const permutations = permute(["l1", "l2", "l3", "l4"]);
    const results = permutations.map((order) => {
      const entities = rectangle(order);
      const result = rebuildClosedContours(entities);
      return { result, path: serializeContourPath(result.contours[0]!, entities) };
    });
    expect(new Set(results.map(({ result }) => JSON.stringify(result))).size).toBe(1);
    expect(new Set(results.map(({ path }) => path)).size).toBe(1);
  });

  it("is independent of every rectangle edge direction combination", () => {
    const baselineEntities = rectangle();
    const baseline = rebuildClosedContours(baselineEntities);
    const baselinePath = serializeContourPath(baseline.contours[0]!, baselineEntities);
    for (let mask = 0; mask < 16; mask += 1) {
      const entities = baselineEntities.map((entity, index) => {
        if (entity.kind !== "line" || (mask & (1 << index)) === 0) return entity;
        return {
          ...entity,
          start: entity.end,
          startPointId: entity.endPointId,
          end: entity.start,
          endPointId: entity.startPointId,
        };
      });
      const result = rebuildClosedContours(entities);
      expect(
        result.contours.map(({ entityIds, id, kind, pointIds }) => ({
          entityIds,
          id,
          kind,
          pointIds,
        })),
      ).toEqual(
        baseline.contours.map(({ entityIds, id, kind, pointIds }) => ({
          entityIds,
          id,
          kind,
          pointIds,
        })),
      );
      expect(serializeContourPath(result.contours[0]!, entities)).toBe(baselinePath);
    }
  });

  it("serializes reversed Arc and Bezier traversal correctly", () => {
    const entities = resolve({
      entities: [
        {
          id: entityId("a"),
          kind: "arc",
          centerPointId: p("c"),
          startPointId: p("p1"),
          endPointId: p("p2"),
          sweepDirection: "positive",
          construction: false,
        },
        {
          id: entityId("b"),
          kind: "bezier",
          startPointId: p("p3"),
          control1PointId: p("c1"),
          control2PointId: p("c2"),
          endPointId: p("p2"),
          construction: false,
        },
        {
          id: entityId("l"),
          kind: "line",
          startPointId: p("p3"),
          endPointId: p("p1"),
          construction: false,
        },
      ],
      points: [
        { id: p("p1"), x: 1, y: 0 },
        { id: p("p2"), x: 0, y: 1 },
        { id: p("p3"), x: -1, y: 0 },
        { id: p("c"), x: 0, y: 0 },
        { id: p("c1"), x: 0, y: 2 },
        { id: p("c2"), x: -1, y: 2 },
      ],
    });
    const result = rebuildClosedContours(entities);
    expect(result.diagnostics).toEqual([]);
    expect(serializeContourPath(result.contours[0]!, entities)).toBe(
      "M 1 0 A 1 1 0 0 1 0 1 C -1 2 0 2 -1 0 Z",
    );

    const reversed = resolve({
      entities: [
        {
          id: entityId("a"),
          kind: "arc",
          centerPointId: p("c"),
          startPointId: p("p2"),
          endPointId: p("p1"),
          sweepDirection: "negative",
          construction: false,
        },
        {
          id: entityId("b"),
          kind: "bezier",
          startPointId: p("p2"),
          control1PointId: p("c2"),
          control2PointId: p("c1"),
          endPointId: p("p3"),
          construction: false,
        },
        line("l", "p1", "p3"),
      ],
      points: [
        { id: p("p1"), x: 1, y: 0 },
        { id: p("p2"), x: 0, y: 1 },
        { id: p("p3"), x: -1, y: 0 },
        { id: p("c"), x: 0, y: 0 },
        { id: p("c1"), x: 0, y: 2 },
        { id: p("c2"), x: -1, y: 2 },
      ],
    });
    const reversedResult = rebuildClosedContours(reversed);
    expect(
      reversedResult.contours.map(({ entityIds, id, kind, pointIds }) => ({
        entityIds,
        id,
        kind,
        pointIds,
      })),
    ).toEqual(
      result.contours.map(({ entityIds, id, kind, pointIds }) => ({
        entityIds,
        id,
        kind,
        pointIds,
      })),
    );
    expect(serializeContourPath(reversedResult.contours[0]!, reversed)).toBe(
      serializeContourPath(result.contours[0]!, entities),
    );
  });

  it.each([
    { code: "open", entities: [line("l1", "p1", "p2"), line("l2", "p2", "p3")] },
    {
      code: "branched",
      entities: [line("l1", "p1", "p2"), line("l2", "p2", "p3"), line("l3", "p2", "p4")],
    },
    { code: "duplicate-edge", entities: [line("l1", "p1", "p2"), line("l2", "p2", "p1")] },
  ])("reports $code components", ({ code, entities }) => {
    const resolved = resolve({ entities, points: points("p1", "p2", "p3", "p4") });
    expect(
      rebuildClosedContours(resolved).diagnostics.map((diagnostic) => diagnostic.code),
    ).toContain(code);
  });

  it("keeps coordinate-coincident distinct PointIds disconnected", () => {
    const entities = resolve({
      entities: [line("l1", "p1", "p2"), line("l2", "p3", "p4")],
      points: [
        { id: p("p1"), x: 0, y: 0 },
        { id: p("p2"), x: 1, y: 0 },
        { id: p("p3"), x: 1, y: 0 },
        { id: p("p4"), x: 0, y: 0 },
      ],
    });
    const result = rebuildClosedContours(entities);
    expect(result.contours).toEqual([]);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(["open", "open"]);
  });

  it("returns disjoint cycles deterministically", () => {
    const entities = resolve({
      entities: [
        line("b1", "p4", "p5"),
        line("a2", "p2", "p3"),
        line("b2", "p5", "p6"),
        line("a1", "p1", "p2"),
        line("b3", "p6", "p4"),
        line("a3", "p3", "p1"),
      ],
      points: points("p1", "p2", "p3", "p4", "p5", "p6"),
    });
    expect(rebuildClosedContours(entities).contours.map((contour) => contour.entityIds)).toEqual([
      [entityId("a1"), entityId("a2"), entityId("a3")],
      [entityId("b1"), entityId("b2"), entityId("b3")],
    ]);
  });

  it("models Circle intrinsically and diagnoses Ellipse explicitly", () => {
    const entities = resolve({
      entities: [
        {
          id: entityId("c1"),
          kind: "circle",
          centerPointId: p("center"),
          radius: 2,
          construction: false,
        },
        {
          id: entityId("e1"),
          kind: "ellipse",
          centerPointId: p("center"),
          radiusX: 3,
          radiusY: 2,
          construction: false,
        },
      ],
      points: [{ id: p("center"), x: 0, y: 0 }],
    });
    const result = rebuildClosedContours(entities);
    expect(result.contours).toHaveLength(1);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(["unsupported"]);
    expect(serializeContourPath(result.contours[0]!, entities)).toBe(
      "M 2 0 A 2 2 0 0 1 -2 0 A 2 2 0 0 1 2 0 Z",
    );
  });

  it("rejects a single self-loop Line as degenerate", () => {
    const entities = resolve({
      entities: [line("loop", "p1", "p1")],
      points: [{ id: p("p1"), x: 0, y: 0 }],
    });
    const result = rebuildClosedContours(entities);
    expect(result.contours).toEqual([]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: "unsupported", entityIds: [entityId("loop")] }),
    ]);
  });
});

function line(id: string, start: string, end: string): SketchState["entities"][number] {
  return {
    id: entityId(id),
    kind: "line",
    startPointId: p(start),
    endPointId: p(end),
    construction: false,
  };
}

function points(...ids: string[]): SketchState["points"] {
  return ids.map((id, index) => ({ id: p(id), x: index, y: index % 2 }));
}

function permute<T>(values: readonly T[]): T[][] {
  if (values.length < 2) return [values.slice()];
  return values.flatMap((value, index) =>
    permute([...values.slice(0, index), ...values.slice(index + 1)]).map((rest) => [
      value,
      ...rest,
    ]),
  );
}
