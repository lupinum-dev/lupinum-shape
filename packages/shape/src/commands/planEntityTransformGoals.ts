import type { ConstraintDiagnostic } from "../constraints/diagnostics";
import { normalizeAngle } from "../geometry/transforms";
import { entityPointIds } from "../model/entity";
import type { EntityId } from "../model/ids";
import type { SketchPoint } from "../model/point";
import { getEntity, getPoint, type SketchState } from "../model/sketch";
import { planSolverGoals, pointTargets, type SolverGoalPlan } from "./solverGoalPlanning";

export type EntityTransform =
  | { readonly angleRadians: number; readonly basePoint: SketchPoint; readonly kind: "rotate" }
  | { readonly basePoint: SketchPoint; readonly factor: number; readonly kind: "scale" };

/** Converts one rigid/uniform entity transform into deterministic solver goals. */
export function planEntityTransformGoals(
  state: SketchState,
  entityIds: readonly EntityId[],
  transform: EntityTransform,
): SolverGoalPlan {
  if (entityIds.length === 0) return rejected("Select geometry to transform");
  if (transform.kind === "scale" && transform.factor <= 0)
    return rejected("Scale factor must be greater than 0");

  const entities = entityIds.map((entityId) => getEntity(state, entityId));
  if (entities.some((entity) => entity === undefined))
    return rejected("Transform target does not exist", "invalid-constraint-target");
  if (transform.kind === "rotate" && entities.some((entity) => entity?.kind === "ellipse"))
    return rejected("Ellipse rotation needs rotated-ellipse support");

  const uniquePointIds = new Set(
    entities.flatMap((entity) => (entity ? entityPointIds(entity) : [])),
  );
  const targets = [...uniquePointIds].flatMap((pointId) => {
    const point = getPoint(state, pointId);
    return point ? pointTargets(pointId, transformPoint(point, transform)) : [];
  });

  if (transform.kind === "scale") {
    for (const entity of entities) {
      if (entity?.kind === "circle") {
        targets.push({
          parameterId: `entity:${entity.id}:radius`,
          target: entity.radius * transform.factor,
        });
      }
      if (entity?.kind === "ellipse") {
        targets.push(
          {
            parameterId: `entity:${entity.id}:radiusX`,
            target: entity.radiusX * transform.factor,
          },
          {
            parameterId: `entity:${entity.id}:radiusY`,
            target: entity.radiusY * transform.factor,
          },
        );
      }
    }
  }

  return planSolverGoals(state, transform.kind, targets);
}

export function transformPoint(point: SketchPoint, transform: EntityTransform): SketchPoint {
  const relative = {
    x: point.x - transform.basePoint.x,
    y: point.y - transform.basePoint.y,
  };
  if (transform.kind === "scale") {
    return {
      x: transform.basePoint.x + relative.x * transform.factor,
      y: transform.basePoint.y + relative.y * transform.factor,
    };
  }
  const { cosine, sine } = canonicalSinCos(transform.angleRadians);
  return {
    x: transform.basePoint.x + relative.x * cosine - relative.y * sine,
    y: transform.basePoint.y + relative.x * sine + relative.y * cosine,
  };
}

function canonicalSinCos(angleRadians: number): { readonly cosine: number; readonly sine: number } {
  const normalized = normalizeAngle(angleRadians);
  const quarterTurns = normalized / (Math.PI / 2);
  const nearestQuarterTurn = Math.round(quarterTurns);
  if (Math.abs(quarterTurns - nearestQuarterTurn) <= Number.EPSILON * 8) {
    switch (((nearestQuarterTurn % 4) + 4) % 4) {
      case 0:
        return { cosine: 1, sine: 0 };
      case 1:
        return { cosine: 0, sine: 1 };
      case 2:
        return { cosine: -1, sine: 0 };
      case 3:
        return { cosine: 0, sine: -1 };
    }
  }
  return { cosine: Math.cos(normalized), sine: Math.sin(normalized) };
}

function rejected(
  message: string,
  code: ConstraintDiagnostic["code"] = "edit-blocked",
): SolverGoalPlan {
  return { diagnostics: [{ code, message, severity: "error" }], goals: [], ok: false };
}
