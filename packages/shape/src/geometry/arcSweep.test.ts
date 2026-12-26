import { describe, expect, it } from "vitest";
import { resolvedArcSpan, resolvedArcTravel } from "./arcSweep";

describe("resolved arc sweep", () => {
  it.each([
    ["positive" as const, (20 * Math.PI) / 180, Math.PI / 18],
    ["negative" as const, (340 * Math.PI) / 180, (35 * Math.PI) / 18],
  ])("resolves a %s sweep across the ±π branch", (sweepDirection, span, travel) => {
    const arc = {
      endAngle: (-170 * Math.PI) / 180,
      startAngle: (170 * Math.PI) / 180,
      sweepDirection,
    };
    expect(resolvedArcSpan(arc)).toBeCloseTo(span, 12);
    expect(resolvedArcTravel(arc, Math.PI)).toBeCloseTo(travel, 12);
  });

  it("preserves span when storage direction is reversed", () => {
    const forward = {
      startAngle: (170 * Math.PI) / 180,
      endAngle: (-170 * Math.PI) / 180,
      sweepDirection: "negative" as const,
    };
    const reverse = {
      startAngle: forward.endAngle,
      endAngle: forward.startAngle,
      sweepDirection: "positive" as const,
    };
    expect(resolvedArcSpan(reverse)).toBeCloseTo(resolvedArcSpan(forward), 12);
  });
});
