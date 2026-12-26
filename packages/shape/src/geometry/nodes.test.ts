import { describe, expect, it } from "vitest";
import { entityId } from "../test/idHelpers";
import { resolvedFixture } from "../test/sketchFixture";
import { getNodePoint } from "./nodes";

describe("entity nodes", () => {
  it("finds the midpoint of a line and refuses a node the line does not have", () => {
    const line = resolvedFixture({
      id: entityId("l1"),
      kind: "line" as const,
      construction: false,
      start: { x: 0, y: 0 },
      end: { x: 10, y: 0 },
    });
    expect(getNodePoint(line, "midpoint")).toEqual({ x: 5, y: 0 });
    expect(getNodePoint(line, "center")).toBeNull();
  });
});
