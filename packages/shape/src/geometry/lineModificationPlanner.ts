import type { EntityId } from "../model/ids";
import type { ResolvedLineEntity, ResolvedSketchEntity } from "../model/entity";
import type { SketchPoint } from "../model/point";
import { intersectInfiniteLineArc, intersectLineArc } from "./arcIntersections";
import {
  intersectCubicBezierInfiniteLine,
  intersectCubicBezierLine,
} from "./bezierLineIntersections";
import { intersectInfiniteLineCircle, intersectLineCircle } from "./circleIntersections";
import { modelAngularTolerance, modelParameterTolerance } from "./numericPolicy";
import { intersectLineSegments } from "./segmentIntersections";
import { cross, subtract } from "./vector";

export type LineModificationOperation = "extend" | "trim";

export type LineModificationCandidate = {
  readonly boundaryEntityId: EntityId;
  readonly point: SketchPoint;
  readonly targetParameter: number;
};

export type LineModificationPlan =
  | {
      readonly candidates: readonly LineModificationCandidate[];
      readonly kind: "trim";
      readonly removedRange: readonly [number, number];
      readonly retainedRanges: readonly (readonly [number, number])[];
    }
  | {
      readonly candidate: LineModificationCandidate;
      readonly endpoint: "end" | "start";
      readonly kind: "extend";
    };

export type LineModificationPlanResult =
  | { readonly kind: "planned"; readonly plan: LineModificationPlan }
  | { readonly kind: "rejected"; readonly message: string };

/**
 * Plans a Line modification from canonical resolved geometry. The planner owns
 * candidate ordering and ambiguity decisions; callers never provide a computed
 * intersection or replacement point.
 */
export function planLineModification(
  target: ResolvedLineEntity,
  boundaries: readonly ResolvedSketchEntity[],
  operation: LineModificationOperation,
  pickParameter: number,
): LineModificationPlanResult {
  if (!Number.isFinite(pickParameter)) {
    return rejected("Modification pick parameter must be finite");
  }
  if (pickParameter < 0 || pickParameter > 1) {
    return rejected("Modification pick parameter must be on the target Line");
  }

  return operation === "trim"
    ? planTrim(target, boundaries, pickParameter)
    : planExtend(target, boundaries, pickParameter);
}

function planTrim(
  target: ResolvedLineEntity,
  boundaries: readonly ResolvedSketchEntity[],
  pickParameter: number,
): LineModificationPlanResult {
  const intersections = collectBoundedIntersections(target, boundaries);
  if (intersections.kind === "rejected") return intersections;

  const candidates = deduplicateCandidates(intersections.candidates);
  if (candidates.length === 0) return rejected("Trim target has no cutting boundary");
  if (
    candidates.some(
      ({ targetParameter }) => Math.abs(targetParameter - pickParameter) <= modelParameterTolerance,
    )
  ) {
    return rejected("Trim pick is ambiguous at a cutting boundary");
  }

  const before = candidates.filter(({ targetParameter }) => targetParameter < pickParameter).at(-1);
  const after = candidates.find(({ targetParameter }) => targetParameter > pickParameter);
  const removedRange: readonly [number, number] = [
    before?.targetParameter ?? 0,
    after?.targetParameter ?? 1,
  ];
  if (removedRange[1] - removedRange[0] <= modelParameterTolerance) {
    return rejected("Trim would remove a degenerate interval");
  }

  const retainedRanges: (readonly [number, number])[] = [];
  if (removedRange[0] > modelParameterTolerance) retainedRanges.push([0, removedRange[0]]);
  if (removedRange[1] < 1 - modelParameterTolerance) retainedRanges.push([removedRange[1], 1]);
  return {
    kind: "planned",
    plan: { candidates, kind: "trim", removedRange, retainedRanges },
  };
}

function planExtend(
  target: ResolvedLineEntity,
  boundaries: readonly ResolvedSketchEntity[],
  pickParameter: number,
): LineModificationPlanResult {
  if (Math.abs(pickParameter - 0.5) <= modelParameterTolerance) {
    return rejected("Extend pick must identify the start or end side");
  }
  const endpoint = pickParameter < 0.5 ? "start" : "end";
  const candidates = boundaries
    .flatMap((boundary) => infiniteBoundaryCandidates(target, boundary))
    .filter(({ targetParameter }) =>
      endpoint === "start"
        ? targetParameter < -modelParameterTolerance
        : targetParameter > 1 + modelParameterTolerance,
    );
  const ordered = deduplicateCandidates(candidates).sort((first, second) => {
    const firstDistance = endpoint === "start" ? -first.targetParameter : first.targetParameter - 1;
    const secondDistance =
      endpoint === "start" ? -second.targetParameter : second.targetParameter - 1;
    return (
      firstDistance - secondDistance ||
      first.boundaryEntityId.localeCompare(second.boundaryEntityId)
    );
  });
  const candidate = ordered[0];
  if (!candidate) {
    return rejected("Extend target has no valid supported boundary on the selected side");
  }
  return { kind: "planned", plan: { candidate, endpoint, kind: "extend" } };
}

function infiniteBoundaryCandidates(
  target: ResolvedLineEntity,
  boundary: ResolvedSketchEntity,
): readonly LineModificationCandidate[] {
  if (boundary.id === target.id || boundary.kind === "ellipse") return [];
  if (boundary.kind === "line") {
    const candidate = intersectInfiniteTargetWithLine(target, boundary);
    return candidate ? [candidate] : [];
  }
  if (boundary.kind === "circle") {
    const result = intersectInfiniteLineCircle(target, boundary);
    if (result.kind === "tangent") {
      return [candidateFromHit(boundary.id, result.hit.segmentParameter, result.hit.point)];
    }
    return result.kind === "intersections"
      ? result.hits.map((hit) => candidateFromHit(boundary.id, hit.segmentParameter, hit.point))
      : [];
  }
  if (boundary.kind === "arc") {
    const result = intersectInfiniteLineArc(target, boundary);
    if (result.kind === "tangent") {
      return [candidateFromHit(boundary.id, result.hit.segmentParameter, result.hit.point)];
    }
    return result.kind === "intersections"
      ? result.hits.map((hit) => candidateFromHit(boundary.id, hit.segmentParameter, hit.point))
      : [];
  }
  const result = intersectCubicBezierInfiniteLine(boundary, target);
  if (result.kind !== "intersections" && result.kind !== "tangent") return [];
  return result.hits.map((hit) => candidateFromHit(boundary.id, hit.lineParameter, hit.point));
}

function candidateFromHit(
  boundaryEntityId: EntityId,
  targetParameter: number,
  point: SketchPoint,
): LineModificationCandidate {
  return { boundaryEntityId, point, targetParameter };
}

type CandidateCollection =
  | { readonly candidates: readonly LineModificationCandidate[]; readonly kind: "collected" }
  | { readonly kind: "rejected"; readonly message: string };

function collectBoundedIntersections(
  target: ResolvedLineEntity,
  boundaries: readonly ResolvedSketchEntity[],
): CandidateCollection {
  const candidates: LineModificationCandidate[] = [];
  for (const boundary of boundaries) {
    if (boundary.id === target.id || boundary.kind === "ellipse") continue;
    if (boundary.kind === "line") {
      const result = intersectLineSegments(target, boundary);
      if (result.kind === "overlap") {
        return rejected(`Boundary ${boundary.id} overlaps the Trim target`);
      }
      if (result.kind === "intersections") {
        candidates.push({
          boundaryEntityId: boundary.id,
          point: result.hits[0].point,
          targetParameter: result.hits[0].firstParameter,
        });
      }
      continue;
    }
    if (boundary.kind === "circle") {
      const result = intersectLineCircle(target, boundary);
      if (result.kind === "overlap") {
        return rejected(`Boundary ${boundary.id} overlaps the Trim target`);
      }
      if (result.kind === "intersections") {
        for (const hit of result.hits) {
          candidates.push({
            boundaryEntityId: boundary.id,
            point: hit.point,
            targetParameter: hit.segmentParameter,
          });
        }
      }
      continue;
    }
    if (boundary.kind === "arc") {
      const result = intersectLineArc(target, boundary);
      if (result.kind === "overlap") {
        return rejected(`Boundary ${boundary.id} overlaps the Trim target`);
      }
      if (result.kind === "intersections") {
        for (const hit of result.hits) {
          candidates.push({
            boundaryEntityId: boundary.id,
            point: hit.point,
            targetParameter: hit.segmentParameter,
          });
        }
      }
      continue;
    }
    const result = intersectCubicBezierLine(boundary, target);
    if (result.kind === "overlap") {
      return rejected(`Boundary ${boundary.id} overlaps the Trim target`);
    }
    if (result.kind === "intersections") {
      for (const hit of result.hits) {
        candidates.push({
          boundaryEntityId: boundary.id,
          point: hit.point,
          targetParameter: hit.lineParameter,
        });
      }
    }
  }
  return { candidates, kind: "collected" };
}

function intersectInfiniteTargetWithLine(
  target: ResolvedLineEntity,
  boundary: ResolvedLineEntity,
): LineModificationCandidate | null {
  const targetVector = subtract(target.end, target.start);
  const boundaryVector = subtract(boundary.end, boundary.start);
  const targetLength = Math.hypot(targetVector.x, targetVector.y);
  const boundaryLength = Math.hypot(boundaryVector.x, boundaryVector.y);
  const denominator = cross(targetVector, boundaryVector);
  const determinantTolerance =
    modelAngularTolerance(targetLength, boundaryLength, [
      target.start,
      target.end,
      boundary.start,
      boundary.end,
    ]) *
    targetLength *
    boundaryLength;
  if (Math.abs(denominator) <= determinantTolerance) return null;
  const offset = subtract(boundary.start, target.start);
  const targetParameter = cross(offset, boundaryVector) / denominator;
  const boundaryParameter = cross(offset, targetVector) / denominator;
  if (
    boundaryParameter < -modelParameterTolerance ||
    boundaryParameter > 1 + modelParameterTolerance
  ) {
    return null;
  }
  return {
    boundaryEntityId: boundary.id,
    point: {
      x: target.start.x + targetVector.x * targetParameter,
      y: target.start.y + targetVector.y * targetParameter,
    },
    targetParameter,
  };
}

function deduplicateCandidates(
  candidates: readonly LineModificationCandidate[],
): LineModificationCandidate[] {
  const ordered = [...candidates].sort(
    (first, second) =>
      first.targetParameter - second.targetParameter ||
      first.boundaryEntityId.localeCompare(second.boundaryEntityId),
  );
  return ordered.filter(
    (candidate, index) =>
      index === 0 ||
      Math.abs(candidate.targetParameter - ordered[index - 1]!.targetParameter) >
        modelParameterTolerance,
  );
}

function rejected(message: string): { readonly kind: "rejected"; readonly message: string } {
  return { kind: "rejected", message };
}
