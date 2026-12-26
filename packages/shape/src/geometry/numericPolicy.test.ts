import { describe, expect, it } from "vitest";
import {
  modelAngularTolerance,
  modelCoordinateEnvelope,
  modelCoordinateTolerance,
  modelCoordinateToleranceFloor,
  modelMinimumIntentionalFeature,
  modelParameterTolerance,
  modelPointsCoincide,
  modelScalarsDiffer,
} from "./numericPolicy";

describe("model numeric policy", () => {
  it("pins the adopted coordinate envelope, feature boundary, and parameter band", () => {
    expect(modelCoordinateEnvelope).toBe(1e6);
    expect(modelMinimumIntentionalFeature).toBe(1e-4);
    expect(modelParameterTolerance).toBe(1e-10);
  });

  it("combines an absolute floor, local scale, and coordinate ULP allowance", () => {
    expect(modelCoordinateTolerance([{ x: 0, y: 0 }], 1)).toBe(modelCoordinateToleranceFloor);
    expect(modelCoordinateTolerance([{ x: 1e6, y: -1e6 }], 1e-4)).toBeGreaterThan(1e-9);
    expect(modelCoordinateTolerance([{ x: 0, y: 0 }], 1e6)).toBe(1e-6);
  });

  it("keeps point classification stable at translated envelope corners", () => {
    const delta = 1e-9;
    expect(modelPointsCoincide({ x: 0, y: 0 }, { x: delta, y: -delta })).toBe(true);
    expect(
      modelPointsCoincide(
        { x: modelCoordinateEnvelope, y: -modelCoordinateEnvelope },
        { x: modelCoordinateEnvelope + delta, y: -modelCoordinateEnvelope - delta },
      ),
    ).toBe(true);
  });

  it("keeps intentional minimum-size features distinct", () => {
    expect(
      modelPointsCoincide(
        { x: modelCoordinateEnvelope, y: modelCoordinateEnvelope },
        {
          x: modelCoordinateEnvelope + modelMinimumIntentionalFeature,
          y: modelCoordinateEnvelope,
        },
      ),
    ).toBe(false);
    expect(modelScalarsDiffer(0, modelMinimumIntentionalFeature)).toBe(true);
  });

  it("derives angular tolerance from coordinate uncertainty and feature length", () => {
    expect(modelAngularTolerance(1, 1, [{ x: 0, y: 0 }])).toBeGreaterThanOrEqual(1e-12);
    expect(modelAngularTolerance(0, 1, [])).toBe(Number.POSITIVE_INFINITY);
  });
});
