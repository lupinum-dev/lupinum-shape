import { describe, expect, it } from "vitest";
import type { SolverParameter } from "../solverMapping";
import { constraintId, entityId, pointId } from "../../test/idHelpers";
import {
  analyzeSolvedEquationComponents,
  extractBoundedMinimalConflict,
  partitionEquationComponents,
  type ConsistencyResult,
} from "./systemAnalysis";
import type { SolverEquation, SolverParameterId } from "./types";

describe("solved solver system analysis", () => {
  it("partitions atomic sources, isolated freedom, and referenced fixed parameters", () => {
    const result = partitionEquationComponents(
      [parameter("z", 9), parameter("b", 0), parameter("a", 0), parameter("fixed", 4, true)],
      [
        differenceEquation("pair", "x", "a", "fixed", -4),
        differenceEquation("pair", "y", "b", "fixed", -4),
      ],
    );

    expect(result).toMatchObject({
      components: [
        {
          equations: [{ id: "constraint:pair:x" }, { id: "constraint:pair:y" }],
          id: "point:a:x",
          parameters: [{ id: "point:a:x" }, { id: "point:b:x" }, { id: "point:fixed:x" }],
        },
        { equations: [], id: "point:z:x", parameters: [{ id: "point:z:x" }] },
      ],
      ok: true,
    });
  });

  it("connects parameters coupled only by a package-domain invariant", () => {
    const a = parameter("a", 0);
    const b = parameter("b", 1);
    const result = partitionEquationComponents([a, b, parameter("z", 9)], [], [[a.id, b.id]]);

    expect(result).toMatchObject({
      components: [
        {
          equations: [],
          id: "point:a:x",
          parameters: [{ id: "point:a:x" }, { id: "point:b:x" }],
        },
        { equations: [], id: "point:z:x", parameters: [{ id: "point:z:x" }] },
      ],
      ok: true,
    });
  });

  it("keeps fixed-only source rows atomic and returns structured validation issues", () => {
    const fixedOnly = partitionEquationComponents(
      [parameter("fixed", 2, true)],
      [valueEquation("fixed-pair", "a", "fixed", 2), valueEquation("fixed-pair", "b", "fixed", 3)],
    );
    expect(fixedOnly).toMatchObject({
      components: [
        {
          equations: [{ id: "constraint:fixed-pair:a" }, { id: "constraint:fixed-pair:b" }],
          id: "constraint:fixed-pair",
          parameters: [{ id: "point:fixed:x" }],
        },
      ],
      ok: true,
    });

    expect(
      partitionEquationComponents(
        [parameter("known", 0)],
        [valueEquation("missing", "x", "absent", 0)],
      ),
    ).toMatchObject({
      issues: [{ code: "missing-parameter", parameterId: "point:absent:x" }],
      ok: false,
    });
  });

  it("retains an isolated free scalar and excludes fixed variables from DoF", () => {
    const result = analyzeSolvedEquationComponents(
      [parameter("free", 3), parameter("fixed", 8, true)],
      [],
    );
    expect(result).toMatchObject({
      components: [{ degreesOfFreedom: 1, id: "point:free:x", rank: 0, status: "solvable" }],
      ok: true,
    });
  });

  it("groups every row of one structured source into one disconnected component", () => {
    const result = analyzeSolvedEquationComponents(
      [parameter("a", 0), parameter("b", 0), parameter("z", 2)],
      [valueEquation("pair", "x", "a", 0), valueEquation("pair", "y", "b", 0)],
    );
    expect(result).toMatchObject({
      components: [
        { degreesOfFreedom: 0, id: "point:a:x", rank: 2 },
        { degreesOfFreedom: 1, id: "point:z:x", rank: 0 },
      ],
      ok: true,
    });
  });

  it("reports duplicate constraint groups locally redundant while retaining intrinsic rows", () => {
    const result = analyzeSolvedEquationComponents(
      [parameter("x", 4)],
      [
        valueEquation("a", "value", "x", 4),
        valueEquation("b", "value", "x", 4),
        intrinsicEquation("guard", "x", 4),
      ],
    );
    expect(result).toMatchObject({
      components: [
        {
          degreesOfFreedom: 0,
          locallyRedundantConstraintIds: [constraintId("a"), constraintId("b")],
          rank: 1,
        },
      ],
      ok: true,
    });
  });

  it("evaluates fixed-only groups and reports violated solved values as conflicting", () => {
    const result = analyzeSolvedEquationComponents(
      [parameter("fixed", 2, true)],
      [valueEquation("fixed-value", "x", "fixed", 3)],
    );
    expect(result).toMatchObject({
      components: [
        {
          degreesOfFreedom: null,
          id: "constraint:fixed-value",
          maximumResidual: 1,
          status: "conflicting",
        },
      ],
      ok: true,
    });
  });

  it("extracts decisive conflicts but propagates indeterminate answers and caps", () => {
    const consistency = (active: readonly string[]): ConsistencyResult =>
      active.includes("x=0") && active.includes("x=1") ? "inconsistent" : "consistent";
    expect(extractBoundedMinimalConflict(["other", "x=1", "x=0"], consistency)).toEqual({
      checks: 4,
      groupIds: ["x=0", "x=1"],
      minimal: true,
      status: "conflicting",
    });
    expect(extractBoundedMinimalConflict(["x=1", "x=0"], consistency, 1)).toEqual({
      checks: 1,
      groupIds: ["x=0", "x=1"],
      status: "indeterminate",
    });
    expect(extractBoundedMinimalConflict(["x"], () => "indeterminate")).toEqual({
      checks: 1,
      groupIds: ["x"],
      status: "indeterminate",
    });
  });
});

function parameter(id: string, value: number, fixed = false): SolverParameter {
  const canonicalId: SolverParameterId = `point:${pointId(id)}:x`;
  return {
    axis: "x",
    fixedBy: fixed ? [{ kind: "pointLock", pointId: pointId(id) }] : [],
    id: canonicalId,
    kind: "pointCoordinate",
    pointId: pointId(id),
    value,
  };
}

function valueEquation(
  sourceId: string,
  slot: string,
  parameterId: string,
  expected: number,
): SolverEquation {
  const id = `point:${pointId(parameterId)}:x` satisfies SolverParameterId;
  return {
    evaluate: (value) => value(id) - expected,
    id: `constraint:${sourceId}:${slot}`,
    isDefined: () => true,
    metric: { acceptanceTolerance: 1e-9, objectiveScale: 1, quantity: "length" },
    parameterIds: [id],
    source: { constraintId: constraintId(sourceId), kind: "constraint" },
  };
}

function intrinsicEquation(slot: string, parameterId: string, expected: number): SolverEquation {
  const id = `point:${pointId(parameterId)}:x` satisfies SolverParameterId;
  return {
    evaluate: (value) => value(id) - expected,
    id: `entityInvariant:guard:${slot}`,
    isDefined: () => true,
    metric: { acceptanceTolerance: 1e-9, objectiveScale: 1, quantity: "length" },
    parameterIds: [id],
    source: { entityId: entityId("guard"), kind: "entityInvariant" },
  };
}

function differenceEquation(
  sourceId: string,
  slot: string,
  firstParameterId: string,
  secondParameterId: string,
  expected: number,
): SolverEquation {
  const firstId = `point:${pointId(firstParameterId)}:x` satisfies SolverParameterId;
  const secondId = `point:${pointId(secondParameterId)}:x` satisfies SolverParameterId;
  return {
    evaluate: (value) => value(firstId) - value(secondId) - expected,
    id: `constraint:${sourceId}:${slot}`,
    isDefined: () => true,
    metric: { acceptanceTolerance: 1e-9, objectiveScale: 1, quantity: "length" },
    parameterIds: [firstId, secondId],
    source: { constraintId: constraintId(sourceId), kind: "constraint" },
  };
}
