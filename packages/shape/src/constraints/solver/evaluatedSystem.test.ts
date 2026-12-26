import { describe, expect, it } from "vitest";
import type { SolverParameter } from "../solverMapping";
import { constraintId, pointId } from "../../test/idHelpers";
import { evaluateSolverSystem } from "./evaluatedSystem";
import type { SolverEquation, SolverParameterId } from "./types";

describe("evaluated solver system", () => {
  it("uses only free columns and produces shared residual/rank evidence", () => {
    const result = evaluateSolverSystem(
      [parameter("a", 2), parameter("fixed", 3, true)],
      [differenceEquation("difference", "a", "fixed", -1)],
    );
    expect(result).toMatchObject({
      ok: true,
      system: { maximumResidual: 0, rank: 1, satisfied: true },
    });
    if (result.ok) expect(result.system.jacobian).toEqual([[expect.closeTo(1, 8)]]);
  });

  it("rejects duplicate IDs, missing dependencies, and non-finite values", () => {
    const duplicate = parameter("same", 1);
    const missingId = `point:${pointId("missing")}:x` satisfies SolverParameterId;
    const equation = equationWithIds("bad", [missingId, missingId], () => 0);
    const result = evaluateSolverSystem(
      [duplicate, duplicate, parameter("infinite", Number.POSITIVE_INFINITY)],
      [equation, equation],
    );
    expect(result).toMatchObject({ ok: false });
    if (!result.ok)
      expect(result.issues.map((issue) => issue.code)).toEqual(
        expect.arrayContaining([
          "duplicate-equation-id",
          "duplicate-parameter-id",
          "duplicate-parameter-reference",
          "missing-parameter",
          "non-finite-parameter",
        ]),
      );
  });

  it("scales the objective and Jacobian while gating satisfaction with each raw tolerance", () => {
    const id = `point:${pointId("scaled")}:x` satisfies SolverParameterId;
    const equation = equationWithIds("scaled", [id], (value) => value(id) - 1, {
      acceptanceTolerance: 0.1,
      objectiveScale: 10,
      quantity: "length",
    });
    const result = evaluateSolverSystem([parameter("scaled", 1.5)], [equation]);

    expect(result).toMatchObject({
      ok: true,
      system: {
        maximumResidual: 0.5,
        maximumScaledResidual: 0.05,
        objectiveResiduals: [0.05],
        rawResiduals: [0.5],
        satisfied: false,
      },
    });
    if (result.ok) expect(result.system.jacobian).toEqual([[expect.closeTo(0.1, 8)]]);
  });

  it("uses an exact derivative without sampling candidate-domain perturbations", () => {
    const id = `point:${pointId("analytic")}:x` satisfies SolverParameterId;
    let candidateChecks = 0;
    const equation = {
      ...equationWithIds("analytic", [id], (value) => value(id) - 2),
      derivative: (parameterId: SolverParameterId) => (parameterId === id ? 1 : undefined),
    };
    const result = evaluateSolverSystem([parameter("analytic", 2)], [equation], {
      candidateIsValid: () => {
        candidateChecks += 1;
        return true;
      },
    });

    expect(result).toMatchObject({ ok: true, system: { jacobian: [[1]] } });
    expect(candidateChecks).toBe(0);
  });

  it("rejects undefined initial domains and uses a one-sided boundary derivative", () => {
    const id = `point:${pointId("domain")}:x` satisfies SolverParameterId;
    const undefinedInitial = equationWithIds("initial-domain", [id], () => 0);
    const initial = evaluateSolverSystem(
      [parameter("domain", 0)],
      [{ ...undefinedInitial, isDefined: () => false }],
    );
    expect(initial).toEqual({
      issues: [{ code: "undefined-equation-domain", equationId: undefinedInitial.id }],
      ok: false,
    });

    const candidate = equationWithIds("candidate-domain", [id], (value) => value(id));
    const crossed = evaluateSolverSystem(
      [parameter("domain", 1e-7)],
      [{ ...candidate, isDefined: (value) => value(id) > 0 }],
    );
    expect(crossed).toMatchObject({ ok: true, system: { jacobian: [[expect.closeTo(1, 8)]] } });
  });
});

function parameter(id: string, value: number, fixed = false): SolverParameter {
  const canonicalPointId = pointId(id);
  return {
    axis: "x",
    fixedBy: fixed ? [{ kind: "pointLock", pointId: canonicalPointId }] : [],
    id: `point:${canonicalPointId}:x`,
    kind: "pointCoordinate",
    pointId: canonicalPointId,
    value,
  };
}

function differenceEquation(
  sourceId: string,
  first: string,
  second: string,
  expected: number,
): SolverEquation {
  const firstId = `point:${pointId(first)}:x` satisfies SolverParameterId;
  const secondId = `point:${pointId(second)}:x` satisfies SolverParameterId;
  return equationWithIds(
    sourceId,
    [firstId, secondId],
    (value) => value(firstId) - value(secondId) - expected,
  );
}

function equationWithIds(
  sourceId: string,
  parameterIds: readonly SolverParameterId[],
  evaluate: SolverEquation["evaluate"],
  metric: SolverEquation["metric"] = {
    acceptanceTolerance: 1e-9,
    objectiveScale: 1,
    quantity: "length",
  },
): SolverEquation {
  return {
    evaluate,
    id: `constraint:${sourceId}:value`,
    isDefined: () => true,
    metric,
    parameterIds,
    source: { constraintId: constraintId(sourceId), kind: "constraint" },
  };
}
