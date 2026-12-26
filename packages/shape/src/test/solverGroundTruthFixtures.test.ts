import { describe, expect, it } from "vitest";
import { solverGroundTruthFixtures } from "./solverGroundTruthFixtures";
import { resolveEntity } from "../model/resolveEntity";

describe("solver ground-truth fixtures", () => {
  it("pre-registers five uniquely named hand-checked fixtures", () => {
    expect(solverGroundTruthFixtures).toHaveLength(5);
    expect(new Set(solverGroundTruthFixtures.map((fixture) => fixture.id)).size).toBe(5);
    expect(solverGroundTruthFixtures.every((fixture) => fixture.rationale.length > 20)).toBe(true);
  });

  it("keeps hand-counted degrees of freedom consistent with independent equation counts", () => {
    for (const fixture of solverGroundTruthFixtures) {
      const expected =
        fixture.expectation.status === "solvable"
          ? fixture.expectation.degreesOfFreedom
          : fixture.expectation.baselineDegreesOfFreedom;
      expect(fixture.scalarVariableCount - fixture.equationCountBeforeConflict, fixture.id).toBe(
        expected,
      );
    }
  });

  it("names only constraints present in each conflicting fixture", () => {
    for (const fixture of solverGroundTruthFixtures) {
      const ids = new Set(fixture.sketch.constraints.map((constraint) => constraint.id));
      for (const conflictId of fixture.expectation.minimalConflictConstraintIds) {
        expect(ids.has(conflictId), `${fixture.id}:${conflictId}`).toBe(true);
      }
      expect(fixture.expectation.status === "conflicting").toBe(
        fixture.expectation.minimalConflictConstraintIds.length > 0,
      );
    }
  });

  it("uses unique entity, constraint, and dimension ids within every fixture", () => {
    for (const fixture of solverGroundTruthFixtures) {
      expect(
        unique(fixture.sketch.entities.map((entity) => entity.id)),
        `${fixture.id}:entities`,
      ).toBe(true);
      expect(
        unique(fixture.sketch.constraints.map((constraint) => constraint.id)),
        `${fixture.id}:constraints`,
      ).toBe(true);
      expect(
        unique(fixture.sketch.dimensions.map((dimension) => dimension.id)),
        `${fixture.id}:dimensions`,
      ).toBe(true);
    }
  });

  it("serializes deterministically without non-finite ground-truth values", () => {
    const first = JSON.stringify(solverGroundTruthFixtures);
    const second = JSON.stringify(solverGroundTruthFixtures);
    expect(second).toBe(first);
    for (const fixture of solverGroundTruthFixtures) {
      expect(Number.isFinite(fixture.scalarVariableCount), fixture.id).toBe(true);
      expect(Number.isFinite(fixture.equationCountBeforeConflict), fixture.id).toBe(true);
      for (const entity of fixture.sketch.entities) {
        const resolved = resolveEntity(fixture.sketch, entity);
        if (resolved.kind === "line") {
          expect(Object.values(resolved.start).every(Number.isFinite), fixture.id).toBe(true);
          expect(Object.values(resolved.end).every(Number.isFinite), fixture.id).toBe(true);
        }
        if (resolved.kind === "circle") {
          expect(Object.values(resolved.center).every(Number.isFinite), fixture.id).toBe(true);
          expect(Number.isFinite(resolved.radius), fixture.id).toBe(true);
        }
      }
    }
  });
});

function unique(values: readonly string[]) {
  return new Set(values).size === values.length;
}
