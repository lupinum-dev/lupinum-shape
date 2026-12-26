import type { SketchEntity } from "../model/entity";

export type IntersectionEntityKind = SketchEntity["kind"];
export type IntersectionTargetStatus = "deferred" | "supported" | "unsupported";

export type IntersectionTargetMatrixEntry = {
  readonly first: IntersectionEntityKind;
  readonly reason: string;
  readonly second: IntersectionEntityKind;
  readonly status: IntersectionTargetStatus;
};

const deferredCurvePair =
  "Deferred from the first topology release; no adopted production curve-pair algorithm exists.";
const deferredEllipse =
  "Ellipse topology is deliberately deferred until an elliptical-arc representation is adopted.";

/**
 * Exhaustive unordered target matrix. Query through intersectionTargetEntry so
 * callers cannot accidentally make argument order part of support policy.
 */
export const intersectionTargetMatrix: readonly IntersectionTargetMatrixEntry[] = [
  {
    first: "line",
    reason:
      "Package-owned bounded segment intersection is implemented and metamorphically verified.",
    second: "line",
    status: "supported",
  },
  {
    first: "line",
    reason: "Bounded Line/Arc filtering is implemented and metamorphically verified.",
    second: "arc",
    status: "supported",
  },
  {
    first: "line",
    reason:
      "Package-owned bounded Line/Circle intersection is implemented and metamorphically verified.",
    second: "circle",
    status: "supported",
  },
  {
    first: "line",
    reason:
      "Package-owned bounded Bezier/Line intersection is implemented and metamorphically verified.",
    second: "bezier",
    status: "supported",
  },
  { first: "line", reason: deferredEllipse, second: "ellipse", status: "deferred" },
  {
    first: "arc",
    reason: "Bounded Arc/Arc filtering is implemented and metamorphically verified.",
    second: "arc",
    status: "supported",
  },
  {
    first: "arc",
    reason: "Bounded Circle/Arc filtering is implemented and metamorphically verified.",
    second: "circle",
    status: "supported",
  },
  { first: "arc", reason: deferredCurvePair, second: "bezier", status: "deferred" },
  { first: "arc", reason: deferredEllipse, second: "ellipse", status: "deferred" },
  {
    first: "circle",
    reason: "Package-owned Circle/Circle intersection is implemented and metamorphically verified.",
    second: "circle",
    status: "supported",
  },
  { first: "circle", reason: deferredCurvePair, second: "bezier", status: "deferred" },
  { first: "circle", reason: deferredEllipse, second: "ellipse", status: "deferred" },
  {
    first: "bezier",
    reason: "Bezier/Bezier topology is unsupported until its target cell is explicitly adopted.",
    second: "bezier",
    status: "unsupported",
  },
  { first: "bezier", reason: deferredEllipse, second: "ellipse", status: "deferred" },
  { first: "ellipse", reason: deferredEllipse, second: "ellipse", status: "deferred" },
];

export function intersectionTargetEntry(
  first: IntersectionEntityKind,
  second: IntersectionEntityKind,
): IntersectionTargetMatrixEntry {
  const entry = intersectionTargetMatrix.find(
    (candidate) =>
      (candidate.first === first && candidate.second === second) ||
      (candidate.first === second && candidate.second === first),
  );
  if (!entry) {
    throw new Error(`Missing intersection target matrix cell: ${first}/${second}`);
  }
  return entry;
}
