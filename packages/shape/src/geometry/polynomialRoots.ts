import { modelParameterTolerance } from "./numericPolicy";

/** Power coefficients, constant first, of a cubic given by its four Bezier ordinates. */
export function powerCoefficients(ordinates: readonly number[]): number[] {
  const [a = 0, b = 0, c = 0, d = 0] = ordinates;
  return [a, 3 * (b - a), 3 * (a - 2 * b + c), d - a + 3 * (b - c)];
}

export function derivativeCoefficients(coefficients: readonly number[]): number[] {
  return coefficients.slice(1).map((value, index) => value * (index + 1));
}

export function polynomialValue(coefficients: readonly number[], t: number): number {
  return coefficients.reduceRight((value, coefficient) => value * t + coefficient, 0);
}

/**
 * Subdivide at derivative roots into monotone intervals, then use safeguarded
 * Newton refinement. Critical points retain even-multiplicity (touching) roots.
 */
export function boundedPolynomialRoots(input: readonly number[], valueTolerance = 0): number[] {
  const coefficients = [...input];
  const scale = Math.max(...coefficients.map(Math.abs));
  if (scale === 0) return [];
  while (coefficients.length > 1 && Math.abs(coefficients.at(-1)!) <= scale * Number.EPSILON * 8)
    coefficients.pop();
  if (coefficients.length === 1) return [];
  const derivative = derivativeCoefficients(coefficients);
  const critical = boundedPolynomialRoots(derivative);
  const boundaries = [0, ...critical.filter((t) => t > 0 && t < 1), 1];
  const tolerance = Math.max(valueTolerance, scale * Number.EPSILON * 32);
  const roots = boundaries.filter((t) => Math.abs(polynomialValue(coefficients, t)) <= tolerance);
  for (let i = 1; i < boundaries.length; i++) {
    let lo = boundaries[i - 1]!,
      hi = boundaries[i]!;
    let flo = polynomialValue(coefficients, lo);
    const fhi = polynomialValue(coefficients, hi);
    // A critical point classified as a touch must not also yield two near roots.
    if (Math.abs(flo) <= tolerance || Math.abs(fhi) <= tolerance || flo * fhi >= 0) continue;
    let t = (lo + hi) / 2;
    for (let iteration = 0; iteration < 80; iteration++) {
      const value = polynomialValue(coefficients, t);
      if (value === 0 || hi - lo <= 2e-15) break;
      if (value * flo > 0) {
        lo = t;
        flo = value;
      } else hi = t;
      const next = t - value / polynomialValue(derivative, t);
      t = Number.isFinite(next) && next > lo && next < hi ? next : (lo + hi) / 2;
    }
    roots.push(t);
  }
  return uniqueParameters(roots);
}

function uniqueParameters(parameters: readonly number[]) {
  return [...parameters]
    .sort((a, b) => a - b)
    .filter((t, i, all) => i === 0 || t - all[i - 1]! > modelParameterTolerance);
}
