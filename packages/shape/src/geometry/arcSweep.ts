import type { ResolvedArcEntity } from "../model/entity";
import { modelParameterTolerance } from "./numericPolicy";

export type ResolvedArcSweep = Pick<
  ResolvedArcEntity,
  "endAngle" | "startAngle" | "sweepDirection"
>;

const fullTurn = Math.PI * 2;

/** Returns the non-negative travel from start to end in the arc's declared direction. */
export function resolvedArcSpan(arc: ResolvedArcSweep): number {
  const raw =
    arc.sweepDirection === "positive"
      ? arc.endAngle - arc.startAngle
      : arc.startAngle - arc.endAngle;
  if (Math.abs(raw) >= fullTurn - modelParameterTolerance) return fullTurn;
  return positiveTurn(raw);
}

/** Returns the non-negative directional travel from an arc's start to an angle. */
export function resolvedArcTravel(arc: ResolvedArcSweep, angle: number): number {
  return positiveTurn(
    arc.sweepDirection === "positive" ? angle - arc.startAngle : arc.startAngle - angle,
  );
}

function positiveTurn(angle: number): number {
  const value = angle % fullTurn;
  return value < 0 ? value + fullTurn : value;
}
