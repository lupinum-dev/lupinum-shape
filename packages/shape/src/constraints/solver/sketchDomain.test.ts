import { describe, expect, it } from "vitest";
import {
  modelCoordinateEnvelope,
  modelGeometryDegeneracyTolerance,
} from "../../geometry/numericPolicy";
import { entityId, pointId } from "../../test/idHelpers";
import { unsafeBrandRegionId } from "../../model/ids";
import type { SketchState } from "../../model/sketch";
import { mapSketchSolverParameters } from "../solverMapping";
import { sketchCandidateDomain, sketchDomainParameterGroups } from "./sketchDomain";

describe("sketchCandidateDomain", () => {
  it("rejects a collapsed free Line even when no equation references it", () => {
    const state = lineState();
    const parameters = mapSketchSolverParameters(state).map((parameter) =>
      parameter.id === `point:${pointId("end")}:x` ? { ...parameter, value: 0 } : parameter,
    );

    expect(sketchCandidateDomain(state, mapSketchSolverParameters(state))).toBe(true);
    expect(sketchCandidateDomain(state, parameters)).toBe(false);
  });

  it("rejects Arc candidates with a collapsed radius", () => {
    const state: SketchState = {
      constraints: [],
      dimensions: [],
      entities: [
        {
          centerPointId: pointId("center"),
          construction: false,
          endPointId: pointId("end"),
          id: entityId("arc"),
          kind: "arc",
          startPointId: pointId("start"),
          sweepDirection: "positive",
        },
      ],
      points: [
        { id: pointId("center"), x: 0, y: 0 },
        { id: pointId("start"), x: 2, y: 0 },
        { id: pointId("end"), x: 0, y: 2 },
      ],
      regions: [],
    };
    const parameters = mapSketchSolverParameters(state).map((parameter) =>
      parameter.id === `point:${pointId("start")}:x` ? { ...parameter, value: 0 } : parameter,
    );

    expect(sketchCandidateDomain(state, parameters)).toBe(false);
    expect(sketchDomainParameterGroups(state)).toEqual([
      [
        `point:${pointId("center")}:x`,
        `point:${pointId("center")}:y`,
        `point:${pointId("start")}:x`,
        `point:${pointId("start")}:y`,
        `point:${pointId("end")}:x`,
        `point:${pointId("end")}:y`,
      ],
    ]);
  });

  it("declares both Line endpoints as one domain-owned solve group", () => {
    expect(sketchDomainParameterGroups(lineState())).toEqual([
      [
        `point:${pointId("start")}:x`,
        `point:${pointId("start")}:y`,
        `point:${pointId("end")}:x`,
        `point:${pointId("end")}:y`,
      ],
    ]);
  });

  it("enforces the canonical lower and upper bounds for entity scalars", () => {
    const state: SketchState = {
      constraints: [],
      dimensions: [],
      entities: [
        {
          centerPointId: pointId("circle-center"),
          construction: false,
          id: entityId("circle"),
          kind: "circle",
          radius: 2,
        },
      ],
      points: [{ id: pointId("circle-center"), x: 0, y: 0 }],
      regions: [],
    };
    const parameters = mapSketchSolverParameters(state);
    const withRadius = (value: number) =>
      parameters.map((parameter) =>
        parameter.kind === "entityScalar" ? { ...parameter, value } : parameter,
      );

    expect(sketchCandidateDomain(state, withRadius(modelGeometryDegeneracyTolerance))).toBe(false);
    expect(sketchCandidateDomain(state, withRadius(modelCoordinateEnvelope + 1))).toBe(false);
    expect(sketchCandidateDomain(state, withRadius(2))).toBe(true);
  });

  it("couples every outer and hole parameter participating in durable Region validity", () => {
    const outerId = entityId("outer-circle");
    const holeId = entityId("hole-circle");
    const state: SketchState = {
      constraints: [],
      dimensions: [],
      entities: [
        {
          centerPointId: pointId("outer-center"),
          construction: false,
          id: outerId,
          kind: "circle",
          radius: 10,
        },
        {
          centerPointId: pointId("hole-center"),
          construction: false,
          id: holeId,
          kind: "circle",
          radius: 2,
        },
      ],
      points: [
        { id: pointId("outer-center"), x: 0, y: 0 },
        { id: pointId("hole-center"), x: 0, y: 0 },
      ],
      regions: [
        {
          fill: "currentColor",
          fillRule: "evenodd",
          holeSeedEntityIds: [holeId],
          id: unsafeBrandRegionId("ring"),
          outerSeedEntityId: outerId,
        },
      ],
    };

    expect(sketchCandidateDomain(state, mapSketchSolverParameters(state))).toBe(true);
    expect(sketchDomainParameterGroups(state)).toContainEqual([
      `point:${pointId("hole-center")}:x`,
      `point:${pointId("hole-center")}:y`,
      `entity:${holeId}:radius`,
      `point:${pointId("outer-center")}:x`,
      `point:${pointId("outer-center")}:y`,
      `entity:${outerId}:radius`,
    ]);
  });
});

function lineState(): SketchState {
  return {
    constraints: [],
    dimensions: [],
    entities: [
      {
        construction: false,
        endPointId: pointId("end"),
        id: entityId("line"),
        kind: "line",
        startPointId: pointId("start"),
      },
    ],
    points: [
      { id: pointId("start"), x: 0, y: 0 },
      { id: pointId("end"), x: 4, y: 0 },
    ],
    regions: [],
  };
}
