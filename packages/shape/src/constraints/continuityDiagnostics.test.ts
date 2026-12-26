import { describe, expect, it } from "vitest";
import type { SketchConstraint } from "../model/constraint";
import { constraintId, entityId } from "../test/idHelpers";
import { setFixturePoint, sketchFixture } from "../test/sketchFixture";
import {
  continuityDiagnostic,
  continuityEndpointGeometry,
  continuityPairSupported,
  continuityTargetSupported,
} from "./continuityDiagnostics";
import { validateSketchStructure } from "./validate";

describe("continuity diagnostics", () => {
  it("reports canonical tangent and signed curvature for a Line/Arc/Bezier contour", () => {
    const lineId = entityId("line");
    const arcId = entityId("arc");
    const bezierId = entityId("bezier");
    const state = sketchFixture({
      constraints: [],
      dimensions: [],
      weldByCoordinate: true,
      entities: [
        {
          construction: false,
          end: { x: 0, y: -2 },
          id: lineId,
          kind: "line",
          start: { x: -2, y: -2 },
        },
        {
          center: { x: 0, y: 0 },
          construction: false,
          endAngle: 0,
          id: arcId,
          kind: "arc",
          radius: 2,
          startAngle: -Math.PI / 2,
        },
        {
          construction: false,
          control1: { x: 2, y: 1 },
          control2: { x: 1.25, y: 2 },
          end: { x: 0, y: 3 },
          id: bezierId,
          kind: "bezier",
          start: { x: 2, y: 0 },
        },
      ],
    });
    const tangent = relation("line-arc", "tangent", lineId, "end", arcId, "arcStart");
    const smooth = relation("arc-bezier", "smooth", arcId, "arcEnd", bezierId, "start");

    expect(continuityDiagnostic(state, tangent)).toMatchObject({
      curvatureMismatch: 0.5,
      tangentMismatchRadians: expect.closeTo(0, 12),
      type: "tangent",
    });
    const smoothDiagnostic = continuityDiagnostic(state, smooth);
    expect(smoothDiagnostic?.tangentMismatchRadians).toBeCloseTo(0, 12);
    expect(smoothDiagnostic?.endpoints.map((endpoint) => endpoint.curvature)).toEqual([0.5, 0.5]);
    expect(smoothDiagnostic?.curvatureMismatch).toBeCloseTo(0, 12);
  });

  it("owns the exhaustive supported-pair boundary", () => {
    const state = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: 1, y: 0 },
          id: entityId("line-a"),
          kind: "line",
          start: { x: 0, y: 0 },
        },
        {
          construction: false,
          end: { x: 3, y: 0 },
          id: entityId("line-b"),
          kind: "line",
          start: { x: 2, y: 0 },
        },
        {
          construction: false,
          control1: { x: 4, y: 0 },
          control2: { x: 5, y: 0 },
          end: { x: 6, y: 0 },
          id: entityId("bezier"),
          kind: "bezier",
          start: { x: 3, y: 0 },
        },
      ],
    });
    const firstLine = state.entities[0];
    expect(continuityTargetSupported(firstLine, "end")).toBe(true);
    expect(continuityTargetSupported(firstLine, "midpoint")).toBe(false);
    expect(
      continuityPairSupported(
        state,
        { entityId: entityId("line-a"), kind: "node", node: "end" },
        { entityId: entityId("line-b"), kind: "node", node: "start" },
        "smooth",
      ),
    ).toBe(false);
    expect(
      continuityPairSupported(
        state,
        { entityId: entityId("line-a"), kind: "node", node: "end" },
        { entityId: entityId("line-b"), kind: "node", node: "start" },
        "tangent",
      ),
    ).toBe(false);
    expect(
      continuityPairSupported(
        state,
        { entityId: entityId("line-b"), kind: "node", node: "end" },
        { entityId: entityId("bezier"), kind: "node", node: "start" },
        "smooth",
      ),
    ).toBe(true);

    const invalid = {
      ...state,
      constraints: [
        relation(
          "invalid-line-line",
          "tangent",
          entityId("line-a"),
          "end",
          entityId("line-b"),
          "start",
        ),
      ],
    };
    expect(validateSketchStructure(invalid)).toEqual([
      expect.objectContaining({
        code: "invalid-constraint-target",
        constraintId: constraintId("invalid-line-line"),
      }),
    ]);
  });

  it("preserves signed G2 curvature across a negative-sweep Arc join", () => {
    const arcId = entityId("negative-arc");
    const bezierId = entityId("negative-bezier");
    const state = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          center: { x: 0, y: 0 },
          construction: false,
          endAngle: -Math.PI / 2,
          id: arcId,
          kind: "arc",
          radius: 2,
          startAngle: 0,
        },
        {
          construction: false,
          control1: { x: -1, y: -2 },
          control2: { x: -2, y: -1.25 },
          end: { x: -3, y: 0 },
          id: bezierId,
          kind: "bezier",
          start: { x: 0, y: -2 },
        },
      ],
    });
    const diagnostic = continuityDiagnostic(
      state,
      relation("negative-g2", "smooth", arcId, "arcEnd", bezierId, "start"),
    );

    expect(diagnostic?.endpoints.map((endpoint) => endpoint.curvature)).toEqual([-0.5, -0.5]);
    expect(diagnostic?.tangentMismatchRadians).toBeCloseTo(0, 12);
    expect(diagnostic?.curvatureMismatch).toBeCloseTo(0, 12);
    expect(diagnostic?.curvatureMatched).toBe(true);
  });

  it("measures an Arc endpoint from its selected radius in malformed and degenerate states", () => {
    const arcId = entityId("unequal-arc");
    const state = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          center: { x: 0, y: 0 },
          construction: false,
          endAngle: Math.PI / 2,
          id: arcId,
          kind: "arc",
          radius: 2,
          startAngle: 0,
        },
      ],
    });
    setFixturePoint(state, arcId, "end", { x: 0, y: 3 });
    expect(
      continuityEndpointGeometry(state, { entityId: arcId, kind: "node", node: "arcEnd" }),
    ).toMatchObject({ curvature: 1 / 3, featureScale: 3 });

    setFixturePoint(state, arcId, "end", { x: 0, y: 0 });
    expect(
      continuityEndpointGeometry(state, { entityId: arcId, kind: "node", node: "arcEnd" }),
    ).toBeNull();
  });
});

function relation(
  id: string,
  type: "smooth" | "tangent",
  firstId: ReturnType<typeof entityId>,
  firstNode: "arcEnd" | "arcStart" | "end" | "start",
  secondId: ReturnType<typeof entityId>,
  secondNode: "arcEnd" | "arcStart" | "end" | "start",
): Extract<SketchConstraint, { readonly type: "smooth" | "tangent" }> {
  return {
    id: constraintId(id),
    targets: [
      { entityId: firstId, kind: "node", node: firstNode },
      { entityId: secondId, kind: "node", node: secondNode },
    ],
    type,
  };
}
