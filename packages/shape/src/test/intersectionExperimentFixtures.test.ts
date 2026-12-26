import { describe, expect, it } from "vitest";
import {
  intersectionExperimentFixtures,
  intersectionMetamorphisms,
} from "./intersectionExperimentFixtures";

describe("intersection experiment fixtures", () => {
  it("retains the full closed-form, numerical, degeneracy, and logo fixture matrix", () => {
    expect(intersectionExperimentFixtures).toHaveLength(17);
    expect(new Set(intersectionExperimentFixtures.map((fixture) => fixture.id)).size).toBe(17);
    expect(new Set(intersectionExperimentFixtures.map((fixture) => fixture.kind))).toEqual(
      new Set(["line-line", "line-circle", "circle-circle", "bezier-line"]),
    );
    expect(
      intersectionExperimentFixtures.filter((fixture) => fixture.id.startsWith("logo-")),
    ).toHaveLength(2);
  });

  it("pins the provisional envelope and minimum intentional feature scale", () => {
    expect(intersectionMetamorphisms.translations).toContainEqual({ x: -1e6, y: -1e6 });
    expect(intersectionMetamorphisms.translations).toContainEqual({ x: 1e6, y: 1e6 });
    expect(intersectionMetamorphisms.scales[0]).toBe(1e-4);
  });

  it("keeps every coordinate, radius, angle, and registered root finite", () => {
    const serialized = JSON.stringify(intersectionExperimentFixtures);
    expect(serialized).not.toContain("null");
    for (const fixture of intersectionExperimentFixtures) {
      if (fixture.kind === "bezier-line") {
        expect(fixture.roots.every(Number.isFinite), fixture.id).toBe(true);
      }
      if (fixture.kind === "line-circle") {
        expect(fixture.circle.radius, fixture.id).toBeGreaterThan(0);
      }
      if (fixture.kind === "circle-circle") {
        expect(fixture.first.radius, fixture.id).toBeGreaterThan(0);
        expect(fixture.second.radius, fixture.id).toBeGreaterThan(0);
      }
    }
  });
});
