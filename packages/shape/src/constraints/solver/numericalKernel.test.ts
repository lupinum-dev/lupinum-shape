import { describe, expect, it } from "vitest";
import {
  modelCoordinateEnvelope,
  modelGeometryDegeneracyTolerance,
} from "../../geometry/numericPolicy";
import type { SolverParameter } from "../solverMapping";
import { constraintId, entityId, pointId } from "../../test/idHelpers";
import { solveNumericalLeastSquares, type SolverEditGoal } from "./numericalKernel";
import { solverParametersInCanonicalDomain } from "./parameterDomain";
import type { SolverEquation, SolverParameterId } from "./types";

describe("canonical deterministic numerical solver", () => {
  it("solves canonical linear equations in sorted parameter order", () => {
    const x = pointParameter("x", 0);
    const y = pointParameter("y", 0);
    const result = solveNumericalLeastSquares(
      [y, x],
      [
        equation("sum", [x.id, y.id], (value) => value(x.id) + value(y.id) - 3),
        equation("difference", [x.id, y.id], (value) => value(x.id) - value(y.id) - 1),
      ],
    );

    expect(result.status).toBe("solved");
    expect(parameterValue(result.parameters, x.id)).toBeCloseTo(2, 8);
    expect(parameterValue(result.parameters, y.id)).toBeCloseTo(1, 8);
    expect(result.parameters.map(({ id }) => id)).toEqual([x.id, y.id].sort());
  });

  it("solves a nonlinear canonical equation with the shared Jacobian", () => {
    const x = pointParameter("nonlinear", 3);
    const result = solveNumericalLeastSquares(
      [x],
      [equation("square", [x.id], (value) => value(x.id) ** 2 - 4)],
    );

    expect(result.status).toBe("solved");
    expect(parameterValue(result.parameters, x.id)).toBeCloseTo(2, 8);
  });

  it("keeps fixed parameters byte-identical and proves an unsatisfied fixed system inconsistent", () => {
    const fixed = pointParameter("fixed", 3, true);
    const satisfied = solveNumericalLeastSquares(
      [fixed],
      [equation("fixed-ok", [fixed.id], (value) => value(fixed.id) - 3)],
    );
    const inconsistent = solveNumericalLeastSquares(
      [fixed],
      [equation("fixed-bad", [fixed.id], (value) => value(fixed.id) - 4)],
    );

    expect(satisfied).toMatchObject({ reason: "satisfied", status: "solved" });
    expect(satisfied.parameters[0]).toEqual(fixed);
    expect(inconsistent).toMatchObject({
      reason: "no-free-parameters",
      status: "proven-inconsistent",
      violatedEquationIds: ["constraint:fixed-bad:value"],
    });
    expect(inconsistent.parameters[0]).toEqual(fixed);
  });

  it("separates a contradictory finite optimum from numerical failure", () => {
    const x = pointParameter("conflict", 0);
    const result = solveNumericalLeastSquares(
      [x],
      [
        equation("zero", [x.id], (value) => value(x.id)),
        equation("one", [x.id], (value) => value(x.id) - 1),
      ],
    );

    expect(result).toMatchObject({ reason: "stationary-point", status: "indeterminate" });
    if (result.status === "indeterminate") {
      expect(result.violatedEquationIds).toEqual(["constraint:one:value", "constraint:zero:value"]);
    }
  });

  it("uses per-row raw tolerances rather than aggregate residual count", () => {
    const x = pointParameter("scaled", 1.05);
    const equations = Array.from({ length: 20 }, (_, index) =>
      equation(`scaled-${index}`, [x.id], (value) => value(x.id) - 1, {
        acceptanceTolerance: 0.1,
        objectiveScale: 10,
        quantity: "length",
      }),
    );
    const result = solveNumericalLeastSquares([x], equations);

    expect(result).toMatchObject({ iterations: 0, status: "solved" });
  });

  it("drives required edit goals and deterministically keeps unedited freedom near its origin", () => {
    const x = pointParameter("edit-x", 0);
    const y = pointParameter("stay-y", 7);
    const result = solveNumericalLeastSquares([y, x], [], [editGoal("move-x", x, 5)]);

    expect(result.status).toBe("solved");
    expect(parameterValue(result.parameters, x.id)).toBeCloseTo(5, 8);
    expect(parameterValue(result.parameters, y.id)).toBe(7);
  });

  it("uses edit goals to choose the nullspace while satisfying a changed distance", () => {
    const startX = pointParameter("distance-start-x", 0);
    const startY = pointParameter("distance-start-y", 0);
    const endX = pointParameter("distance-end-x", 10);
    const endY = pointParameter("distance-end-y", 0);
    const result = solveNumericalLeastSquares(
      [startX, startY, endX, endY],
      [
        equation(
          "changed-distance",
          [startX.id, startY.id, endX.id, endY.id],
          (value) =>
            Math.hypot(value(endX.id) - value(startX.id), value(endY.id) - value(startY.id)) - 16,
        ),
      ],
      [editGoal("move-distance-end-x", endX, 16), editGoal("move-distance-end-y", endY, 0)],
    );

    expect(result.status).toBe("solved");
    expect(parameterValue(result.parameters, startX.id)).toBeCloseTo(0, 8);
    expect(parameterValue(result.parameters, startY.id)).toBeCloseTo(0, 8);
    expect(parameterValue(result.parameters, endX.id)).toBeCloseTo(16, 8);
    expect(parameterValue(result.parameters, endY.id)).toBeCloseTo(0, 8);
  });

  it("leaves an impossible edit indeterminate without compromising durable equations", () => {
    const x = pointParameter("blocked-edit", 0);
    const result = solveNumericalLeastSquares(
      [x],
      [equation("hold-zero", [x.id], (value) => value(x.id))],
      [editGoal("move-constrained", x, 2)],
    );

    expect(result.status).toBe("indeterminate");
    if (result.status === "indeterminate") {
      expect(result.violatedEquationIds).toEqual([]);
      expect(result.violatedGoalIds).toEqual(["move-constrained"]);
      expect(Math.abs(parameterValue(result.parameters, x.id))).toBeLessThanOrEqual(1e-8);
    }
  });

  it("reports a bounded finite max-iteration result as indeterminate", () => {
    const x = pointParameter("iteration-bound", 0);
    const result = solveNumericalLeastSquares(
      [x],
      [equation("far-target", [x.id], (value) => value(x.id) - 100)],
      [],
      { maxIterations: 1 },
    );

    expect(result).toMatchObject({ reason: "max-iterations", status: "indeterminate" });
  });

  it("uses stay-near gradients to resolve coupled underconstrained freedom", () => {
    const x = pointParameter("coupled-x", 0);
    const y = pointParameter("coupled-y", 1);
    const z = pointParameter("coupled-z", 9);
    const result = solveNumericalLeastSquares(
      [z, x, y],
      [
        equation(
          "coupled-sum",
          [x.id, y.id, z.id],
          (value) => value(x.id) + value(y.id) + value(z.id) - 10,
        ),
      ],
      [editGoal("coupled-edit", x, 6)],
      { stayNearWeight: 1e-8 },
    );

    expect(result.status).toBe("solved");
    expect(parameterValue(result.parameters, x.id)).toBeCloseTo(6, 7);
    expect(parameterValue(result.parameters, y.id)).toBeGreaterThan(0.5);
    expect(parameterValue(result.parameters, z.id)).toBeLessThan(3.5);
  });

  it("backtracks non-finite trial evaluations instead of failing immediately", () => {
    const x = pointParameter("exponential", 0);
    const target = Math.exp(10);
    const result = solveNumericalLeastSquares(
      [x],
      [equation("exponential", [x.id], (value) => Math.exp(value(x.id)) - target)],
    );

    expect(result.status).toBe("solved");
    expect(parameterValue(result.parameters, x.id)).toBeCloseTo(10, 6);
    expect(result.domainRejectedTrials).toBeGreaterThan(0);
  });

  it("enforces coordinate and positive-scalar candidate bounds", () => {
    const coordinate = pointParameter("coordinate", modelCoordinateEnvelope);
    const radius = scalarParameter("radius", modelGeometryDegeneracyTolerance * 2);

    expect(solverParametersInCanonicalDomain([coordinate, radius])).toBe(true);
    expect(
      solverParametersInCanonicalDomain([{ ...coordinate, value: modelCoordinateEnvelope + 1 }]),
    ).toBe(false);
    expect(
      solverParametersInCanonicalDomain([{ ...radius, value: modelGeometryDegeneracyTolerance }]),
    ).toBe(false);
  });

  it("keeps the shared central Jacobian inside the positive scalar domain", () => {
    const radius = scalarParameter("small-radius", modelGeometryDegeneracyTolerance * 1.1);
    const result = solveNumericalLeastSquares(
      [radius],
      [],
      [editGoal("grow-radius", radius, modelGeometryDegeneracyTolerance * 10)],
    );

    expect(result.status).toBe("solved");
    expect(
      Math.abs(
        parameterValue(result.parameters, radius.id) - modelGeometryDegeneracyTolerance * 10,
      ),
    ).toBeLessThanOrEqual(1e-8);
  });

  it("fails explicitly after bounded all-domain-rejected line searches", () => {
    const x = pointParameter("domain-exhaustion", 0);
    const result = solveNumericalLeastSquares(
      [x],
      [equation("outside-envelope", [x.id], (value) => value(x.id) - modelCoordinateEnvelope * 2)],
      [],
      { maxDomainRejectedIterations: 2, maxLineSearchSteps: 1 },
    );

    expect(result).toMatchObject({
      domainRejectedTrials: 2,
      reason: "candidate-domain-exhausted",
      status: "failed",
    });
  });

  it("composes a document-domain callback through accepted solver candidates", () => {
    const x = pointParameter("callback-domain", 0);
    const result = solveNumericalLeastSquares(
      [x],
      [equation("callback-exponential", [x.id], (value) => Math.exp(value(x.id)) - Math.exp(5))],
      [],
      {
        candidateDomain: (parameters) => parameters.every((parameter) => parameter.value <= 6),
      },
    );

    expect(result.status).toBe("solved");
    expect(parameterValue(result.parameters, x.id)).toBeCloseTo(5, 6);
    expect(result.domainRejectedTrials).toBeGreaterThan(0);
  });

  it("solves only RHS-active algebraic blocks without changing disconnected coordinates", () => {
    const pairs = Array.from({ length: 50 }, (_, index) => {
      const first = pointParameter(`block-${index}-a`, index);
      const second = pointParameter(`block-${index}-b`, index);
      return { first, second };
    });
    const parameters = pairs.flatMap(({ first, second }) => [first, second]);
    const equations = pairs.map(({ first, second }, index) =>
      equation(
        `block-${index}`,
        [first.id, second.id],
        (value) => value(second.id) - value(first.id),
      ),
    );
    const editedPair = pairs.at(-1);
    if (!editedPair) throw new Error("Expected block fixture");
    const result = solveNumericalLeastSquares(
      parameters,
      equations,
      [editGoal("move-last-block", editedPair.second, 100)],
      { stayNearWeight: 1e-8 },
    );

    expect(result.status).toBe("solved");
    expect(parameterValue(result.parameters, editedPair.second.id)).toBe(100);
    expect(parameterValue(result.parameters, editedPair.first.id)).toBeCloseTo(100, 7);
    for (const pair of pairs.slice(0, -1)) {
      expect(parameterValue(result.parameters, pair.first.id)).toBe(pair.first.value);
      expect(parameterValue(result.parameters, pair.second.id)).toBe(pair.second.value);
    }
    expect(
      JSON.stringify(
        solveNumericalLeastSquares(
          parameters,
          equations,
          [editGoal("move-last-block", editedPair.second, 100)],
          { stayNearWeight: 1e-8 },
        ),
      ),
    ).toBe(JSON.stringify(result));
  });

  it("rejects malformed canonical dependencies and remains byte deterministic", () => {
    const x = pointParameter("repeat", 8);
    const missing = pointParameter("missing", 0);
    const malformed = solveNumericalLeastSquares([x], [equation("missing", [missing.id], () => 0)]);
    expect(malformed).toMatchObject({ reason: "system-evaluation-failed", status: "failed" });

    const equations = [equation("target", [x.id], (value) => value(x.id) - 2)];
    const first = JSON.stringify(solveNumericalLeastSquares([x], equations));
    const second = JSON.stringify(solveNumericalLeastSquares([x], equations));
    expect(second).toBe(first);
  });
});

function pointParameter(id: string, value: number, fixed = false): SolverParameter {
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

function scalarParameter(id: string, value: number): SolverParameter {
  const canonicalEntityId = entityId(id);
  return {
    entityId: canonicalEntityId,
    fixedBy: [],
    id: `entity:${canonicalEntityId}:radius`,
    kind: "entityScalar",
    scalar: "radius",
    value,
  };
}

function equation(
  id: string,
  parameterIds: readonly SolverParameterId[],
  evaluate: SolverEquation["evaluate"],
  metric: SolverEquation["metric"] = {
    acceptanceTolerance: 1e-8,
    objectiveScale: 1,
    quantity: "length",
  },
): SolverEquation {
  return {
    evaluate,
    id: `constraint:${id}:value`,
    isDefined: () => true,
    metric,
    parameterIds,
    source: { constraintId: constraintId(id), kind: "constraint" },
  };
}

function editGoal(id: string, parameter: SolverParameter, target: number): SolverEditGoal {
  return {
    acceptanceTolerance: 1e-8,
    id,
    objectiveScale: 1,
    parameterId: parameter.id,
    target,
  };
}

function parameterValue(parameters: readonly SolverParameter[], id: SolverParameterId): number {
  return parameters.find((parameter) => parameter.id === id)?.value ?? Number.NaN;
}
