import { describe, expect, it } from "vitest";
import type { SketchPoint } from "../model/point";
import type { SketchState } from "../model/sketch";
import { resolveEntities } from "../model/resolveEntity";
import { unsafeBrandPointId } from "../model/ids";
import { entityId } from "../test/idHelpers";
import { intersectionMetamorphisms } from "../test/intersectionExperimentFixtures";
import { rebuildClosedContours } from "./connectivity";
import { serializeContourPath } from "./contourPaths";

const generatedRunCount = 32;
const format = (value: number) => value.toFixed(8);

describe("generated topology property battery", () => {
  it("rebuilds one canonical polygon across 32 seeded size/order/direction cases", () => {
    for (let run = 0; run < generatedRunCount; run += 1) {
      const seed = 0x6c75_7000 + run;
      const size = 3 + (run % 18);
      const baseline = polygon(size);
      const expected = evidence(baseline);
      const generated = permutePolygon(baseline, seed);
      const actual = evidence(generated);

      expect(connectivityIdentity(actual.result), seedLabel(seed)).toEqual(
        connectivityIdentity(expected.result),
      );
      expect(actual.path, seedLabel(seed)).toBe(expected.path);
      const contour = actual.result.contours[0];
      expect(contour?.kind, seedLabel(seed)).toBe("cycle");
      if (contour?.kind !== "cycle") continue;
      expect(contour.edges, seedLabel(seed)).toHaveLength(size);
      expect(new Set(contour.edges.map((edge) => edge.entityId)).size, seedLabel(seed)).toBe(size);
      expect(new Set(contour.entityIds).size, seedLabel(seed)).toBe(size);
    }
  });

  it("classifies generated open and branched mutations explicitly and deterministically", () => {
    for (let run = 0; run < generatedRunCount; run += 1) {
      const seed = 0x6f70_0000 + run;
      const base = polygon(3 + (run % 18));
      const open: SketchState = { ...base, entities: base.entities.slice(1) };
      const openResult = rebuildClosedContours(resolveEntities(permutePolygon(open, seed)));
      expect(openResult.contours, seedLabel(seed)).toEqual([]);
      expect(
        openResult.diagnostics.map((item) => item.code),
        seedLabel(seed),
      ).toEqual(["open"]);

      const branchPoint = unsafeBrandPointId(`branch-${run}`);
      const firstPoint = base.points[0];
      if (!firstPoint) throw new Error("Generated polygon has no first point");
      const branched: SketchState = {
        ...base,
        entities: [
          ...base.entities,
          {
            construction: false,
            endPointId: branchPoint,
            id: entityId(`branch-${run}`),
            kind: "line",
            startPointId: firstPoint.id,
          },
        ],
        points: [
          ...base.points,
          { id: branchPoint, x: firstPoint.x + 0.25, y: firstPoint.y + 0.5 },
        ],
      };
      const branchResult = rebuildClosedContours(resolveEntities(permutePolygon(branched, seed)));
      expect(branchResult.contours, seedLabel(seed)).toHaveLength(1);
      expect(branchResult.contours[0]?.entityIds, seedLabel(seed)).toEqual(
        base.entities.map((entity) => entity.id).sort(),
      );
      expect(
        branchResult.diagnostics.map((item) => item.code),
        seedLabel(seed),
      ).toEqual([]);
    }
  });

  it("keeps connectivity byte-identical and line paths covariant under adopted transforms", () => {
    const baseline = polygon(7);
    const baselineEvidence = evidence(baseline);
    const baselineContour = baselineEvidence.result.contours[0];
    if (baselineContour?.kind !== "cycle") throw new Error("Expected generated cycle");
    const pointById = new Map(baseline.points.map((point) => [point.id, point]));
    const baselineCoordinates = baselineContour.pointIds
      .slice(0, -1)
      .map((pointId) => pointById.get(pointId)!)
      .filter(Boolean);

    for (const scale of intersectionMetamorphisms.scales) {
      for (const rotation of intersectionMetamorphisms.rotations) {
        for (const reflection of intersectionMetamorphisms.reflections) {
          for (const translation of intersectionMetamorphisms.translations) {
            const transform = (point: SketchPoint) =>
              transformPoint(point, scale, rotation, reflection, translation);
            const transformed: SketchState = {
              ...baseline,
              points: baseline.points.map((point) => ({ ...point, ...transform(point) })),
            };
            const actual = evidence(transformed);
            expect(JSON.stringify(connectivityIdentity(actual.result))).toBe(
              JSON.stringify(connectivityIdentity(baselineEvidence.result)),
            );
            const actualCoordinates = pathCoordinates(actual.path);
            expect(actualCoordinates).toHaveLength(baselineCoordinates.length);
            for (const [index, coordinate] of actualCoordinates.entries()) {
              const expected = transform(baselineCoordinates[index]!);
              expect(coordinate.x).toBeCloseTo(expected.x, 6);
              expect(coordinate.y).toBeCloseTo(expected.y, 6);
            }
          }
        }
      }
    }
  });
});

function polygon(size: number): SketchState {
  const points = Array.from({ length: size }, (_, index) => {
    const angle = (Math.PI * 2 * index) / size;
    return {
      id: unsafeBrandPointId(`poly-p${String(index).padStart(2, "0")}`),
      x: Math.cos(angle) * 10,
      y: Math.sin(angle) * 10,
    };
  });
  return {
    constraints: [],
    dimensions: [],
    regions: [],
    entities: points.map((point, index) => ({
      construction: false,
      endPointId: points[(index + 1) % size]!.id,
      id: entityId(`poly-e${String(index).padStart(2, "0")}`),
      kind: "line" as const,
      startPointId: point.id,
    })),
    points,
  };
}

function permutePolygon(sketch: SketchState, seed: number): SketchState {
  const random = seededRandom(seed);
  const entities = sketch.entities.map((entity) => {
    if (entity.kind !== "line" || random() < 0.5) return entity;
    return { ...entity, endPointId: entity.startPointId, startPointId: entity.endPointId };
  });
  return {
    ...sketch,
    entities: shuffle(entities, random),
    points: shuffle(sketch.points, random),
  };
}

function evidence(sketch: SketchState) {
  const entities = resolveEntities(sketch);
  const result = rebuildClosedContours(entities);
  const contour = result.contours[0];
  return { path: contour ? serializeContourPath(contour, entities, format) : null, result };
}

function pathCoordinates(path: string | null): SketchPoint[] {
  if (!path) return [];
  const values = [...path.matchAll(/[ML]\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g)];
  return values.map((match) => ({ x: Number(match[1]), y: Number(match[2]) }));
}

function connectivityIdentity(result: ReturnType<typeof rebuildClosedContours>) {
  return {
    contours: result.contours.map(({ entityIds, id, kind, pointIds }) => ({
      entityIds,
      id,
      kind,
      pointIds,
    })),
    diagnostics: result.diagnostics,
  };
}

function transformPoint(
  point: SketchPoint,
  scale: number,
  rotation: number,
  reflection: "x" | "y",
  translation: SketchPoint,
) {
  const reflected = reflection === "x" ? { x: point.x, y: -point.y } : { x: -point.x, y: point.y };
  const x = reflected.x * scale;
  const y = reflected.y * scale;
  const cosine = Math.cos(rotation);
  const sine = Math.sin(rotation);
  return {
    x: x * cosine - y * sine + translation.x,
    y: x * sine + y * cosine + translation.y,
  };
}

function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function shuffle<T>(values: readonly T[], random: () => number): T[] {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const target = Math.floor(random() * (index + 1));
    [result[index], result[target]] = [result[target]!, result[index]!];
  }
  return result;
}

function seedLabel(seed: number) {
  return `topology seed 0x${seed.toString(16)}`;
}
