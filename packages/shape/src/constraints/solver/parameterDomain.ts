import {
  modelCoordinateEnvelope,
  modelGeometryDegeneracyTolerance,
} from "../../geometry/numericPolicy";
import type { SolverParameter } from "../solverMapping";

/** One canonical scalar-domain authority shared by orchestration and kernel trials. */
export function solverParametersInCanonicalDomain(parameters: readonly SolverParameter[]): boolean {
  return parameters.every((parameter) => {
    if (!Number.isFinite(parameter.value)) return false;
    if (parameter.kind === "pointCoordinate")
      return Math.abs(parameter.value) <= modelCoordinateEnvelope;
    return (
      parameter.value > modelGeometryDegeneracyTolerance &&
      parameter.value <= modelCoordinateEnvelope
    );
  });
}
