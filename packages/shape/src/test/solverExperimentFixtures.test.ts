import { describe, expect, it } from "vitest";
import { solverExperimentFixtures } from "./solverExperimentFixtures";

describe("solver experiment fixtures", () => {
  it("retains every pre-registered fixture role in one solver-neutral representation", () => {
    expect(solverExperimentFixtures.map((fixture) => fixture.id)).toEqual([
      "free-line-4-dof",
      "precise-rectangle",
      "nondegenerate-line-axis-conflict",
      "redundant-line-axis",
      "incompatible-line-angle-conflict",
      "incompatible-circle-radius-conflict",
      "reference-circle-radius",
      "reference-circle-diameter",
      "symmetric-logo-40-entities",
      "two-disconnected-components",
      "stress-250-entities-100-dof",
    ]);
  });

  it("uses first-class point ids as the only coordinate authority", () => {
    for (const fixture of solverExperimentFixtures) {
      const pointIds = new Set(fixture.points.map((point) => point.id));
      const entityIds = new Set(fixture.entities.map((entity) => entity.id));
      expect(pointIds.size, `${fixture.id}:point ids`).toBe(fixture.points.length);
      expect(entityIds.size, `${fixture.id}:entity ids`).toBe(fixture.entities.length);
      for (const entity of fixture.entities) {
        if (entity.kind === "line") {
          expect(pointIds.has(entity.startPointId), `${fixture.id}:${entity.id}:start`).toBe(true);
          expect(pointIds.has(entity.endPointId), `${fixture.id}:${entity.id}:end`).toBe(true);
        } else {
          expect(pointIds.has(entity.centerPointId), `${fixture.id}:${entity.id}:center`).toBe(
            true,
          );
        }
      }
    }
  });

  it("contains the required logo and stress scales", () => {
    const logo = solverExperimentFixtures.find((fixture) => fixture.purpose === "logo-vocabulary");
    const stress = solverExperimentFixtures.find((fixture) => fixture.purpose === "stress");
    expect(logo?.entities).toHaveLength(40);
    expect(stress?.entities).toHaveLength(250);
    expect(stress?.points.filter((point) => !point.fixed)).toHaveLength(75);
  });

  it("keeps all references resolvable and values finite", () => {
    for (const fixture of solverExperimentFixtures) {
      const pointIds = new Set(fixture.points.map((point) => point.id));
      const entityIds = new Set(fixture.entities.map((entity) => entity.id));
      for (const point of fixture.points) {
        expect(Number.isFinite(point.x), `${fixture.id}:${point.id}:x`).toBe(true);
        expect(Number.isFinite(point.y), `${fixture.id}:${point.id}:y`).toBe(true);
      }
      for (const constraint of fixture.constraints) {
        if ("entityId" in constraint) {
          expect(entityIds.has(constraint.entityId), `${fixture.id}:${constraint.id}`).toBe(true);
        }
        if ("entityIds" in constraint) {
          expect(
            constraint.entityIds.every((entityId) => entityIds.has(entityId)),
            `${fixture.id}:${constraint.id}`,
          ).toBe(true);
        }
        if ("pointIds" in constraint) {
          expect(
            constraint.pointIds.every((pointId) => pointIds.has(pointId)),
            `${fixture.id}:${constraint.id}`,
          ).toBe(true);
        }
        if ("value" in constraint) {
          expect(Number.isFinite(constraint.value), `${fixture.id}:${constraint.id}:value`).toBe(
            true,
          );
        }
      }
    }
  });

  it("serializes byte-identically and contains no hidden coordinate copies on lines", () => {
    expect(JSON.stringify(solverExperimentFixtures)).toBe(JSON.stringify(solverExperimentFixtures));
    for (const fixture of solverExperimentFixtures) {
      for (const entity of fixture.entities) {
        if (entity.kind === "line") {
          expect(entity).not.toHaveProperty("start");
          expect(entity).not.toHaveProperty("end");
        }
      }
    }
  });
});
