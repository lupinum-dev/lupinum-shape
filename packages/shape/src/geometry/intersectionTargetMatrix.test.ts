import { describe, expect, it } from "vitest";
import {
  intersectionTargetEntry,
  intersectionTargetMatrix,
  type IntersectionEntityKind,
} from "./intersectionTargetMatrix";

const kinds = ["line", "arc", "circle", "bezier", "ellipse"] as const;

describe("intersection target matrix", () => {
  it("contains exactly one unordered cell for every entity-kind pair", () => {
    expect(intersectionTargetMatrix).toHaveLength((kinds.length * (kinds.length + 1)) / 2);
    const keys = intersectionTargetMatrix.map(({ first, second }) => canonicalKey(first, second));
    expect(new Set(keys).size).toBe(keys.length);

    for (const first of kinds) {
      for (const second of kinds) {
        expect(intersectionTargetEntry(first, second)).toBeDefined();
      }
    }
  });

  it("is symmetric for every ordered query", () => {
    for (const first of kinds) {
      for (const second of kinds) {
        expect(intersectionTargetEntry(first, second)).toBe(intersectionTargetEntry(second, first));
      }
    }
  });

  it("claims exactly the implemented closed-form primitives", () => {
    expect(intersectionTargetMatrix.filter((entry) => entry.status === "supported")).toEqual([
      expect.objectContaining({ first: "line", second: "line" }),
      expect.objectContaining({ first: "line", second: "arc" }),
      expect.objectContaining({ first: "line", second: "circle" }),
      expect.objectContaining({ first: "line", second: "bezier" }),
      expect.objectContaining({ first: "arc", second: "arc" }),
      expect.objectContaining({ first: "arc", second: "circle" }),
      expect.objectContaining({ first: "circle", second: "circle" }),
    ]);
    expect(intersectionTargetEntry("line", "circle").status).toBe("supported");
    expect(intersectionTargetEntry("circle", "circle").status).toBe("supported");
    expect(intersectionTargetEntry("bezier", "line").status).toBe("supported");
  });

  it("supports verified Arc filtering and marks explicitly unadopted Bezier pairs unsupported", () => {
    expect(intersectionTargetEntry("line", "arc")).toMatchObject({
      status: "supported",
    });
    expect(intersectionTargetEntry("circle", "arc")).toMatchObject({
      status: "supported",
    });
    expect(intersectionTargetEntry("arc", "arc")).toMatchObject({
      status: "supported",
    });
    expect(intersectionTargetEntry("bezier", "bezier")).toMatchObject({
      status: "unsupported",
    });
  });

  it("gives every non-supported cell an actionable non-empty reason", () => {
    for (const entry of intersectionTargetMatrix) {
      expect(entry.reason.trim(), canonicalKey(entry.first, entry.second)).not.toBe("");
    }
  });
});

function canonicalKey(first: IntersectionEntityKind, second: IntersectionEntityKind) {
  return [first, second].sort().join("/");
}
