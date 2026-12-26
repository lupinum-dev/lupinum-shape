import {
  modelAngularTolerance,
  modelCoordinateTolerance,
  modelGeometryDegeneracyTolerance,
  modelMinimumIntentionalFeature,
} from "../geometry/numericPolicy";
import type { NodeConstraintTarget, SketchConstraint } from "../model/constraint";
import type { NodeKind, ResolvedSketchEntity, SketchEntity } from "../model/entity";
import type { SketchPoint } from "../model/point";
import { getEntity, type SketchState } from "../model/sketch";
import { resolveEntity } from "../model/resolveEntity";

export type ContinuityEndpointGeometry = {
  readonly curvature: number;
  readonly curvatureSupport: readonly SketchPoint[];
  readonly direction: SketchPoint;
  readonly featureScale: number;
  readonly point: SketchPoint;
  readonly tangentSupport: readonly SketchPoint[];
  readonly target: NodeConstraintTarget;
};

export type ContinuityDiagnostic = {
  readonly canonicalDirectionMismatchRadians: number;
  readonly constraintId: Extract<SketchConstraint, { readonly type: "smooth" | "tangent" }>["id"];
  readonly curvatureMismatch: number;
  readonly curvatureMatched: boolean;
  readonly curvatureTolerance: number;
  readonly endpoints: readonly [ContinuityEndpointGeometry, ContinuityEndpointGeometry];
  readonly joint: SketchPoint;
  readonly tangentMismatchRadians: number;
  readonly tangentMatched: boolean;
  readonly tangentToleranceRadians: number;
  readonly type: "smooth" | "tangent";
};

/**
 * Resolves the package-owned continuity vocabulary to measurable geometry.
 * Tangent supports Line, Arc, and cubic Bezier endpoints. Smooth is the
 * adopted G2 relation between opposite endpoints when at least one curve is a
 * cubic Bezier.
 */
export function continuityEndpointGeometry(
  state: SketchState,
  target: NodeConstraintTarget,
): ContinuityEndpointGeometry | null {
  const entity = getEntity(state, target.entityId);
  if (!entity) return null;
  const resolved = resolveEntity(state, entity);
  if (!continuityTargetSupported(entity, target.node)) return null;
  return endpointGeometry(resolved, target);
}

export function continuityTargetSupported(
  entity: Pick<SketchEntity, "kind"> | undefined,
  node: NodeKind,
): boolean {
  if (!entity) return false;
  if (entity.kind === "line") return node === "start" || node === "end";
  if (entity.kind === "arc") return node === "arcStart" || node === "arcEnd";
  if (entity.kind !== "bezier") return false;
  return node === "start" || node === "end";
}

export function continuityPairSupported(
  state: SketchState,
  first: NodeConstraintTarget,
  second: NodeConstraintTarget,
  type: "smooth" | "tangent",
): boolean {
  const firstEntity = getEntity(state, first.entityId);
  const secondEntity = getEntity(state, second.entityId);
  return continuityKindsPairSupported(
    firstEntity,
    first.node,
    secondEntity,
    second.node,
    type,
    first.entityId === second.entityId,
  );
}

export function continuityKindsPairSupported(
  firstEntity: Pick<SketchEntity, "kind"> | undefined,
  firstNode: NodeKind,
  secondEntity: Pick<SketchEntity, "kind"> | undefined,
  secondNode: NodeKind,
  type: "smooth" | "tangent",
  sameEntity = false,
): boolean {
  if (
    sameEntity ||
    !continuityTargetSupported(firstEntity, firstNode) ||
    !continuityTargetSupported(secondEntity, secondNode)
  )
    return false;
  if (type === "tangent") return firstEntity?.kind !== "line" || secondEntity?.kind !== "line";
  return (
    (firstEntity?.kind === "bezier" || secondEntity?.kind === "bezier") &&
    endpointSide(firstNode) !== endpointSide(secondNode)
  );
}

export function continuityDiagnostic(
  state: SketchState,
  constraint: Extract<SketchConstraint, { readonly type: "smooth" | "tangent" }>,
): ContinuityDiagnostic | null {
  if (
    !continuityPairSupported(state, constraint.targets[0], constraint.targets[1], constraint.type)
  )
    return null;
  const first = continuityEndpointGeometry(state, constraint.targets[0]);
  const second = continuityEndpointGeometry(state, constraint.targets[1]);
  if (!first || !second) return null;
  const dot = first.direction.x * second.direction.x + first.direction.y * second.direction.y;
  const cross = first.direction.x * second.direction.y - first.direction.y * second.direction.x;
  const canonicalAngle = Math.atan2(cross, dot);
  const canonicalDirectionMismatchRadians = Math.abs(canonicalAngle);
  const tangentMismatchRadians =
    constraint.type === "tangent"
      ? Math.abs(Math.atan2(Math.sin(canonicalAngle * 2), Math.cos(canonicalAngle * 2)) / 2)
      : canonicalDirectionMismatchRadians;
  const tangentSupport = [...first.tangentSupport, ...second.tangentSupport];
  const curvatureSupport = [...first.curvatureSupport, ...second.curvatureSupport];
  const featureScale = Math.max(modelMinimumIntentionalFeature, pointSpan(curvatureSupport));
  const tangentToleranceRadians = modelAngularTolerance(
    first.featureScale,
    second.featureScale,
    tangentSupport,
  );
  const curvatureTolerance =
    modelCoordinateTolerance(curvatureSupport, featureScale) / featureScale ** 2;
  const curvatureMismatch = Math.abs(first.curvature - second.curvature);
  return {
    canonicalDirectionMismatchRadians,
    constraintId: constraint.id,
    curvatureMismatch,
    curvatureMatched: curvatureMismatch <= curvatureTolerance,
    curvatureTolerance,
    endpoints: [first, second],
    joint: {
      x: (first.point.x + second.point.x) / 2,
      y: (first.point.y + second.point.y) / 2,
    },
    tangentMismatchRadians,
    tangentMatched: tangentMismatchRadians <= tangentToleranceRadians,
    tangentToleranceRadians,
    type: constraint.type,
  };
}

function endpointGeometry(
  entity: ResolvedSketchEntity,
  target: NodeConstraintTarget,
): ContinuityEndpointGeometry | null {
  if (entity.kind === "line" && (target.node === "start" || target.node === "end")) {
    const direction = normalized({
      x: entity.end.x - entity.start.x,
      y: entity.end.y - entity.start.y,
    });
    if (!direction) return null;
    return {
      curvature: 0,
      curvatureSupport: [entity.start, entity.end],
      direction,
      featureScale: Math.hypot(entity.end.x - entity.start.x, entity.end.y - entity.start.y),
      point: target.node === "start" ? entity.start : entity.end,
      tangentSupport: [entity.start, entity.end],
      target,
    };
  }
  if (entity.kind === "arc" && (target.node === "arcStart" || target.node === "arcEnd")) {
    const point = target.node === "arcStart" ? entity.start : entity.end;
    const radialVector = { x: point.x - entity.center.x, y: point.y - entity.center.y };
    const radius = Math.hypot(radialVector.x, radialVector.y);
    const radial = normalized(radialVector);
    if (!radial || radius <= modelGeometryDegeneracyTolerance) return null;
    const sweepSign = entity.sweepDirection === "positive" ? 1 : -1;
    return {
      curvature: sweepSign / radius,
      curvatureSupport: [entity.center, point],
      direction: { x: -radial.y * sweepSign, y: radial.x * sweepSign },
      featureScale: radius,
      point,
      tangentSupport: [entity.center, point],
      target,
    };
  }
  if (entity.kind !== "bezier" || (target.node !== "start" && target.node !== "end")) {
    return null;
  }
  const atStart = target.node === "start";
  const point = atStart ? entity.start : entity.end;
  const firstDerivative = atStart
    ? { x: 3 * (entity.control1.x - entity.start.x), y: 3 * (entity.control1.y - entity.start.y) }
    : { x: 3 * (entity.end.x - entity.control2.x), y: 3 * (entity.end.y - entity.control2.y) };
  const secondDerivative = atStart
    ? {
        x: 6 * (entity.start.x - 2 * entity.control1.x + entity.control2.x),
        y: 6 * (entity.start.y - 2 * entity.control1.y + entity.control2.y),
      }
    : {
        x: 6 * (entity.end.x - 2 * entity.control2.x + entity.control1.x),
        y: 6 * (entity.end.y - 2 * entity.control2.y + entity.control1.y),
      };
  const direction = normalized(firstDerivative);
  const speed = Math.hypot(firstDerivative.x, firstDerivative.y);
  if (!direction || speed <= modelGeometryDegeneracyTolerance) return null;
  return {
    curvature:
      (firstDerivative.x * secondDerivative.y - firstDerivative.y * secondDerivative.x) /
      speed ** 3,
    curvatureSupport: [
      point,
      atStart ? entity.control1 : entity.control2,
      atStart ? entity.control2 : entity.control1,
    ],
    direction,
    featureScale: speed / 3,
    point,
    tangentSupport: [point, atStart ? entity.control1 : entity.control2],
    target,
  };
}

function normalized(point: SketchPoint): SketchPoint | null {
  const length = Math.hypot(point.x, point.y);
  return length <= modelGeometryDegeneracyTolerance
    ? null
    : { x: point.x / length, y: point.y / length };
}

function pointSpan(points: readonly SketchPoint[]): number {
  if (points.length < 2) return 0;
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  return Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
}

function endpointSide(node: NodeKind): "end" | "start" | null {
  if (node === "start" || node === "arcStart") return "start";
  if (node === "end" || node === "arcEnd") return "end";
  return null;
}
