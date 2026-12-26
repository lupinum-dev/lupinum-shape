import { regionSeedEntityIds } from "../model/region";
import {
  entityPointIds,
  type ArcEntity,
  type CircleEntity,
  type SketchEntity,
} from "../model/entity";
import { constraintTargets, type SketchConstraint } from "../model/constraint";
import { getConstraint, getEntity, type SketchState } from "../model/sketch";
import { resolveEntities, resolveEntity } from "../model/resolveEntity";
import { distance } from "../geometry/vector";
import { getDimensionConstraint, linearDimensionMode } from "./dimensions";
import type { ConstraintDiagnostic } from "./diagnostics";
import { targetResolves } from "./constraintQueries";
import { constraintTolerance as tolerance } from "./definitions";
import { strokePath } from "../geometry/strokePath";
import { rebuildRegions } from "../geometry/regions";
import { compileSolverEquations } from "./solver/compileEquations";
import { evaluateSolverSystem } from "./solver/evaluatedSystem";
import { mapSketchSolverParameters } from "./solverMapping";
import { continuityPairSupported } from "./continuityDiagnostics";
import type { SketchDimension } from "../model/dimension";
import {
  dimensionParameterName,
  evaluateParameterExpression,
  evaluateParameterTable,
  orderParameterExpressions,
  parseParameterExpression,
} from "../model/parameters";

export function validateSketchState(
  state: SketchState,
  _reference?: SketchState,
): ConstraintDiagnostic[] {
  return [
    ...validateSketchStructure(state),
    ...validateSketchIntrinsicResiduals(state),
    ...validateCompiledConstraintResiduals(state),
  ];
}

/** Validates canonical structure and domain without asserting relation satisfaction. */
export function validateSketchStructure(state: SketchState): ConstraintDiagnostic[] {
  return [
    ...validateSketchIdentity(state),
    ...validateSketchGeometry(state),
    ...validateConstraintTargets(state),
    ...validateDimensions(state),
    ...validateParameters(state),
    ...validateRegions(state),
    ...validateAnnotations(state),
  ];
}

function validateAnnotations(state: SketchState): ConstraintDiagnostic[] {
  const diagnostics: ConstraintDiagnostic[] = [];
  const ids = new Set<string>();
  for (const annotation of state.annotations ?? []) {
    if (ids.has(annotation.id))
      diagnostics.push({
        code: "duplicate-annotation-id",
        message: `Annotation ${annotation.id} is duplicated`,
        severity: "error",
      });
    ids.add(annotation.id);
    if (!state.points.some((point) => point.id === annotation.target))
      diagnostics.push({
        code: "invalid-annotation",
        message: `Annotation ${annotation.id} references missing point ${annotation.target}`,
        pointId: annotation.target,
        severity: "error",
      });
  }
  return diagnostics;
}

function validateRegions(state: SketchState): ConstraintDiagnostic[] {
  const diagnostics: ConstraintDiagnostic[] = [];
  const ids = new Set<string>();
  for (const region of state.regions) {
    if (ids.has(region.id))
      diagnostics.push({
        code: "duplicate-region-id",
        message: `Region id "${region.id}" is duplicated`,
        regionId: region.id,
        severity: "error",
      });
    ids.add(region.id);
    const seeds = regionSeedEntityIds(region);
    if (
      !region.area &&
      (new Set(region.holeSeedEntityIds).size !== region.holeSeedEntityIds.length ||
        region.holeSeedEntityIds.includes(region.outerSeedEntityId))
    )
      diagnostics.push({
        code: "invalid-region",
        message: `Region ${region.id} has duplicate seed roles`,
        regionId: region.id,
        severity: "error",
      });
    const missing = seeds.find((seed) => !getEntity(state, seed));
    if (missing)
      diagnostics.push({
        code: "invalid-region",
        entityId: missing,
        message: `Region ${region.id} references missing seed ${missing}`,
        regionId: region.id,
        severity: "error",
      });
  }
  const geometryCanResolve = state.entities.every((entity) =>
    entityPointIds(entity).every((pointId) => state.points.some((point) => point.id === pointId)),
  );
  if (geometryCanResolve)
    diagnostics.push(
      ...rebuildRegions(state).diagnostics.map((diagnostic): ConstraintDiagnostic => ({
        code: "invalid-region",
        message: diagnostic.message,
        regionId: diagnostic.regionId,
        severity: "error",
      })),
    );
  const strokeIds = new Set<string>();
  for (const stroke of state.strokes ?? []) {
    if (strokeIds.has(stroke.id))
      diagnostics.push({
        code: "duplicate-stroke-id",
        strokeId: stroke.id,
        message: "Stroke id " + stroke.id + " is duplicated",
        severity: "error",
      });
    strokeIds.add(stroke.id);
    for (const diagnostic of geometryCanResolve ? strokePath(state, stroke).diagnostics : [])
      diagnostics.push({ code: "invalid-stroke", ...diagnostic, severity: "warning" });
  }
  return diagnostics;
}

function validateSketchIdentity(state: SketchState): ConstraintDiagnostic[] {
  return [
    ...duplicateEntityIdDiagnostics(state),
    ...duplicatePointIdDiagnostics(state),
    ...duplicateConstraintIdDiagnostics(state),
    ...duplicateDimensionIdDiagnostics(state),
  ];
}

function duplicatePointIdDiagnostics(state: SketchState): ConstraintDiagnostic[] {
  const diagnostics: ConstraintDiagnostic[] = [];
  const seen = new Set<string>();
  const reported = new Set<string>();
  for (const point of state.points) {
    if (seen.has(point.id) && !reported.has(point.id)) {
      diagnostics.push({
        severity: "error",
        code: "duplicate-point-id",
        message: `Point id "${point.id}" is duplicated`,
        pointId: point.id,
      });
      reported.add(point.id);
    }
    seen.add(point.id);
  }
  return diagnostics;
}

function duplicateEntityIdDiagnostics(state: SketchState): ConstraintDiagnostic[] {
  const diagnostics: ConstraintDiagnostic[] = [];
  const seen = new Set<string>();
  const reported = new Set<string>();

  for (const entity of state.entities) {
    if (seen.has(entity.id) && !reported.has(entity.id)) {
      diagnostics.push({
        severity: "error",
        code: "duplicate-entity-id",
        message: `Entity id "${entity.id}" is duplicated`,
        entityId: entity.id,
      });
      reported.add(entity.id);
    }
    seen.add(entity.id);
  }

  return diagnostics;
}

function duplicateConstraintIdDiagnostics(state: SketchState): ConstraintDiagnostic[] {
  const diagnostics: ConstraintDiagnostic[] = [];
  const seen = new Set<string>();
  const reported = new Set<string>();

  for (const constraint of state.constraints) {
    if (seen.has(constraint.id) && !reported.has(constraint.id)) {
      diagnostics.push({
        severity: "error",
        code: "duplicate-constraint-id",
        message: `Constraint id "${constraint.id}" is duplicated`,
        constraintId: constraint.id,
      });
      reported.add(constraint.id);
    }
    seen.add(constraint.id);
  }

  return diagnostics;
}

function duplicateDimensionIdDiagnostics(state: SketchState): ConstraintDiagnostic[] {
  const diagnostics: ConstraintDiagnostic[] = [];
  const seen = new Set<string>();
  const reported = new Set<string>();

  for (const dimension of state.dimensions) {
    if (seen.has(dimension.id) && !reported.has(dimension.id)) {
      diagnostics.push({
        severity: "error",
        code: "duplicate-dimension-id",
        message: `Dimension id "${dimension.id}" is duplicated`,
        dimensionId: dimension.id,
      });
      reported.add(dimension.id);
    }
    seen.add(dimension.id);
  }

  return diagnostics;
}

function validateSketchGeometry(state: SketchState): ConstraintDiagnostic[] {
  const diagnostics: ConstraintDiagnostic[] = [];
  const pointIds = new Set(state.points.map((point) => point.id));
  const allGeometryResolves = state.entities.every((entity) =>
    entityPointIds(entity).every((pointId) => pointIds.has(pointId)),
  );
  const resolvedEntities = allGeometryResolves ? resolveEntities(state) : [];

  for (const [index, entity] of state.entities.entries()) {
    const missingPointId = entityPointIds(entity).find((pointId) => !pointIds.has(pointId));
    if (missingPointId) {
      diagnostics.push({
        severity: "error",
        code: "invalid-geometry",
        message: `Entity references missing point ${missingPointId}`,
        entityId: entity.id,
        pointId: missingPointId,
      });
      continue;
    }
    const resolved = resolvedEntities[index] ?? resolveEntity(state, entity);
    if (resolved.kind === "line" && distance(resolved.start, resolved.end) <= tolerance) {
      diagnostics.push({
        severity: "error",
        code: "invalid-geometry",
        message: "Line geometry is degenerate",
        entityId: entity.id,
      });
    } else if (
      (resolved.kind === "circle" || resolved.kind === "arc") &&
      resolved.radius <= tolerance
    ) {
      diagnostics.push({
        severity: "error",
        code: "invalid-geometry",
        message: "Round geometry radius must be positive",
        entityId: entity.id,
      });
    } else if (
      entity.kind === "ellipse" &&
      (entity.radiusX <= tolerance || entity.radiusY <= tolerance)
    ) {
      diagnostics.push({
        severity: "error",
        code: "invalid-geometry",
        message: "Ellipse radii must be positive",
        entityId: entity.id,
      });
    }
  }

  return diagnostics;
}

function validateSketchIntrinsicResiduals(state: SketchState): ConstraintDiagnostic[] {
  const diagnostics: ConstraintDiagnostic[] = [];
  for (const entity of state.entities) {
    if (entity.kind !== "arc") continue;
    const resolved = resolveEntity(state, entity);
    if (
      resolved.kind === "arc" &&
      Math.abs(
        distance(resolved.center, resolved.start) - distance(resolved.center, resolved.end),
      ) > tolerance
    )
      diagnostics.push({
        code: "invalid-geometry",
        entityId: entity.id,
        message: "Arc endpoints must have the same radius",
        severity: "error",
      });
  }
  return diagnostics;
}

function validateCompiledConstraintResiduals(state: SketchState): ConstraintDiagnostic[] {
  const compilation = compileSolverEquations(state);
  if (compilation.blocked)
    return compilation.diagnostics.map((diagnostic) => ({
      code: "relation-not-solved",
      ...(diagnostic.source.kind === "constraint"
        ? { constraintId: diagnostic.source.constraintId }
        : { entityId: diagnostic.source.entityId }),
      message: diagnostic.message,
      severity: "error",
    }));
  const evaluated = evaluateSolverSystem(mapSketchSolverParameters(state), compilation.equations);
  if (!evaluated.ok)
    return [
      {
        code: "relation-not-solved",
        message: `Constraint evaluation failed: ${evaluated.issues.map((issue) => issue.code).join(", ")}`,
        severity: "error",
      },
    ];
  return evaluated.system.equations.flatMap((equation, index): ConstraintDiagnostic[] => {
    const residual = Math.abs(evaluated.system.rawResiduals[index] ?? Number.POSITIVE_INFINITY);
    if (residual <= equation.metric.acceptanceTolerance) return [];
    return [
      equation.source.kind === "constraint"
        ? {
            code: "relation-not-solved",
            constraintId: equation.source.constraintId,
            message: unsatisfiedConstraintMessage(state, equation.source.constraintId),
            severity: "error",
          }
        : {
            code: "invalid-geometry",
            entityId: equation.source.entityId,
            message: `Entity invariant residual ${residual} exceeds ${equation.metric.acceptanceTolerance}`,
            severity: "error",
          },
    ];
  });
}

function unsatisfiedConstraintMessage(
  state: SketchState,
  constraintId: SketchConstraint["id"],
): string {
  const constraint = getConstraint(state, constraintId);
  if (!constraint) return "Constraint is not satisfied";
  return `${constraint.type} ${"mode" in constraint ? "dimension" : "constraint"} is not satisfied`;
}

function validateConstraintTargets(state: SketchState): ConstraintDiagnostic[] {
  const diagnostics: ConstraintDiagnostic[] = [];

  for (const constraint of state.constraints) {
    const targets = constraintTargets(constraint);
    if (targets.length === 0) {
      diagnostics.push({
        severity: "error",
        code: "missing-constraint-target",
        message: `${constraint.type} constraint has no targets`,
        constraintId: constraint.id,
      });
      continue;
    }

    for (const target of targets) {
      if (!targetResolves(state, target)) {
        diagnostics.push({
          severity: "error",
          code: "invalid-constraint-target",
          message: `${constraint.type} constraint target is missing`,
          constraintId: constraint.id,
          ...(target.kind === "point" ? {} : { entityId: target.entityId }),
        });
      }
    }

    diagnostics.push(...validateRelationTargetShape(state, constraint));
  }

  return diagnostics;
}

function validateRelationTargetShape(
  state: SketchState,
  constraint: SketchConstraint,
): ConstraintDiagnostic[] {
  if (constraintTargets(constraint).some((target) => !targetResolves(state, target))) return [];
  const refuse = (message: string | null | false, entityId?: SketchEntity["id"]) =>
    message
      ? [
          {
            severity: "error" as const,
            code: "invalid-constraint-target" as const,
            message,
            constraintId: constraint.id,
            ...(entityId === undefined ? {} : { entityId }),
          },
        ]
      : [];

  switch (constraint.type) {
    case "alignHorizontal":
    case "alignVertical":
      return refuse(
        constraint.targets[0].pointId === constraint.targets[1].pointId &&
          `${constraint.type} constraint requires two distinct points`,
      );
    case "parallel":
    case "perpendicular":
      return validateLineRelationTargets(state, constraint);
    case "equal":
      return validateEqualRelationTargets(state, constraint);
    case "pointLineDistance": {
      const entity = getEntity(state, constraint.targets[1].entityId);
      const line = entity?.kind === "line" ? resolveEntity(state, entity) : null;
      return refuse(
        !line || line.kind !== "line"
          ? "Point-line distance requires a line"
          : distance(line.start, line.end) <= 0
            ? "Point-line distance requires a nonzero-length line"
            : constraint.side !== 1 && constraint.side !== -1
              ? "Point-line distance side must be 1 or -1"
              : constraint.mode === "driving" &&
                (!Number.isFinite(constraint.value) || constraint.value < 0) &&
                "Point-line distance value must be nonnegative",
      );
    }
    case "rotational": {
      const fullTurn = 2 * Math.PI;
      const turned = Math.abs(constraint.angle % fullTurn);
      return refuse(
        new Set([...constraint.points, constraint.center]).size !== 3
          ? "Rotational constraint requires three distinct points"
          : (!Number.isFinite(constraint.angle) || turned <= 1e-9 || fullTurn - turned <= 1e-9) &&
              "Rotational angle must be finite and not a multiple of 2π",
      );
    }
    case "symmetric":
      return refuse(
        getEntity(state, constraint.axis.entityId)?.kind !== "line"
          ? "Symmetric axis must be a line"
          : constraint.points[0] === constraint.points[1] &&
              "Symmetric constraint requires two distinct points",
      );
    case "mirror":
      return validateMirrorTargets(state, constraint);
    case "smooth":
    case "tangent":
      return refuse(
        !continuityPairSupported(
          state,
          constraint.targets[0],
          constraint.targets[1],
          constraint.type,
        ) &&
          (constraint.type === "smooth"
            ? "Smooth (G2) needs opposite endpoints and at least one Bezier"
            : "Tangent needs different endpoints and at least one Arc or Bezier"),
        constraint.targets[0].entityId,
      );
    case "radius":
    case "diameter": {
      const { entityId } = constraint.targets[0];
      return refuse(
        !isRadiusComparableEntity(getEntity(state, entityId)) &&
          `A ${constraint.type} needs a circle or an arc`,
        entityId,
      );
    }
    // Any targets that exist fit these kinds, or validateDimensions checks them.
    case "horizontal":
    case "vertical":
    case "coincident":
    case "concentric":
    case "fixed":
    case "distance":
    case "horizontalDistance":
    case "verticalDistance":
    case "angle":
      return [];
    default:
      return constraint satisfies never;
  }
}

function validateMirrorTargets(
  state: SketchState,
  constraint: Extract<SketchConstraint, { readonly type: "mirror" }>,
): ConstraintDiagnostic[] {
  const axis = getEntity(state, constraint.axis.entityId);
  const first = getEntity(state, constraint.counterparts[0].entityId);
  const second = getEntity(state, constraint.counterparts[1].entityId);
  const ids = new Set([
    constraint.axis.entityId,
    constraint.counterparts[0].entityId,
    constraint.counterparts[1].entityId,
  ]);

  if (axis?.kind !== "line") {
    return [
      {
        code: "invalid-constraint-target",
        constraintId: constraint.id,
        entityId: constraint.axis.entityId,
        message: "Mirror axis must be a line",
        severity: "error",
      },
    ];
  }
  if (ids.size !== 3) {
    return [
      {
        code: "invalid-constraint-target",
        constraintId: constraint.id,
        message: "Mirror needs two distinct counterparts and a separate axis",
        severity: "error",
      },
    ];
  }
  if (!first || !second || first.kind !== second.kind) {
    return [
      {
        code: "invalid-constraint-target",
        constraintId: constraint.id,
        message: "Mirror counterparts must have matching geometry types",
        severity: "error",
      },
    ];
  }
  return [];
}

function validateLineRelationTargets(
  state: SketchState,
  constraint: SketchConstraint,
): ConstraintDiagnostic[] {
  const invalidTarget = constraintTargets(constraint).find((target) => {
    const entity = target.kind === "entity" ? getEntity(state, target.entityId) : undefined;
    return target.kind !== "entity" || entity?.kind !== "line";
  });
  if (invalidTarget) {
    return [
      {
        severity: "error",
        code: "invalid-constraint-target",
        message: `${constraint.type} constraint targets must be line entities`,
        constraintId: constraint.id,
        ...(invalidTarget.kind === "point" ? {} : { entityId: invalidTarget.entityId }),
      },
    ];
  }

  if (constraintTargets(constraint).length < 2) {
    return [
      {
        severity: "error",
        code: "invalid-constraint-target",
        message: `${constraint.type} constraint needs at least two line targets`,
        constraintId: constraint.id,
      },
    ];
  }

  return [];
}

function validateEqualRelationTargets(
  state: SketchState,
  constraint: SketchConstraint,
): ConstraintDiagnostic[] {
  const targets = constraintTargets(constraint);
  const entities = targets
    .filter((target) => target.kind === "entity")
    .map((target) => getEntity(state, target.entityId))
    .filter((entity): entity is SketchEntity => entity !== undefined);

  if (targets.length < 2) {
    const entity = entities[0];
    return [
      {
        severity: "error",
        code: "invalid-constraint-target",
        message:
          entity?.kind === "line"
            ? "Equal line constraint needs at least two line targets"
            : isRadiusComparableEntity(entity)
              ? "Equal radius constraint needs at least two round targets"
              : "Equal constraint needs at least two comparable targets",
        constraintId: constraint.id,
        entityId: entity?.id,
      },
    ];
  }

  const allLineEntities =
    entities.length === targets.length && entities.every((entity) => entity.kind === "line");
  const allRadiusComparableEntities =
    entities.length === targets.length && entities.every(isRadiusComparableEntity);

  if (!allLineEntities && !allRadiusComparableEntities) {
    return [
      {
        severity: "error",
        code: "invalid-constraint-target",
        message: "Equal constraint targets must be all lines or all round entities",
        constraintId: constraint.id,
        ...(targets[0]?.kind === "point" || !targets[0] ? {} : { entityId: targets[0].entityId }),
      },
    ];
  }

  return [];
}

function isRadiusComparableEntity(
  entity: SketchEntity | undefined,
): entity is CircleEntity | ArcEntity {
  return entity?.kind === "circle" || entity?.kind === "arc";
}

/**
 * Parameter names are unique, formulas only drive driving dimensions, read
 * existing driving dimensions without cycles, and agree with the stored value.
 */
export function validateParameters(state: SketchState): ConstraintDiagnostic[] {
  const diagnostics: ConstraintDiagnostic[] = [];
  const issue = (dimensionId: SketchDimension["id"], message: string) =>
    diagnostics.push({ code: "invalid-parameter", dimensionId, message, severity: "error" });
  const ids = new Set<string>(state.dimensions.map((dimension) => dimension.id));
  const names = new Set<string>();
  const table = evaluateParameterTable(state.parameters);
  const tableNames = new Set<string>();
  for (const parameter of state.parameters ?? []) {
    const message = tableNames.has(parameter.name)
      ? `The parameter “${parameter.name}” is defined twice`
      : ids.has(parameter.name)
        ? `The name “${parameter.name}” is already a dimension id`
        : null;
    if (message) diagnostics.push({ code: "invalid-parameter", message, severity: "error" });
    tableNames.add(parameter.name);
  }
  if (!table.ok)
    diagnostics.push({ code: "invalid-parameter", message: table.message, severity: "error" });
  for (const dimension of state.dimensions) {
    if (dimension.name !== undefined && tableNames.has(dimension.name))
      issue(dimension.id, `The name “${dimension.name}” is already in the parameter table`);
    if (dimension.name === undefined) continue;
    if (names.has(dimension.name))
      issue(dimension.id, `The name “${dimension.name}” is used twice`);
    else if (ids.has(dimension.name) && dimension.name !== dimension.id)
      issue(dimension.id, `The name “${dimension.name}” is already a dimension id`);
    names.add(dimension.name);
  }
  if (diagnostics.length > 0) return diagnostics;

  const drivingValue = new Map<string, number>(table.ok ? table.values : []);
  for (const dimension of state.dimensions) {
    const constraint = getDimensionConstraint(state, dimension);
    if (!constraint || constraint.mode !== "driving") continue;
    drivingValue.set(dimension.id, constraint.value);
    if (dimension.name) drivingValue.set(dimension.name, constraint.value);
  }
  for (const dimension of state.dimensions) {
    if (dimension.expression === undefined) continue;
    const constraint = getDimensionConstraint(state, dimension);
    if (!constraint || constraint.mode !== "driving")
      issue(dimension.id, "Only driving dimensions can have a formula");
  }
  if (diagnostics.length > 0) return diagnostics;

  const ordered = orderParameterExpressions(state.dimensions, tableNames);
  if (!ordered.ok) {
    issue(ordered.issue.dimensionId, ordered.issue.message);
    return diagnostics;
  }
  for (const dimension of ordered.order) {
    const parsed = parseParameterExpression(dimension.expression ?? "");
    if (!parsed.ok) continue;
    const evaluated = evaluateParameterExpression(parsed.expression, (name) =>
      drivingValue.get(name),
    );
    if (!evaluated.ok) {
      issue(dimension.id, evaluated.message);
      continue;
    }
    const stored = drivingValue.get(dimension.id);
    if (
      stored === undefined ||
      Math.abs(stored - evaluated.value) > 1e-9 * Math.max(1, Math.abs(evaluated.value))
    )
      issue(dimension.id, `${dimensionParameterName(dimension)} is out of date with its formula`);
  }
  for (const point of state.points) {
    const expression = point.corner?.expression;
    if (expression === undefined || !point.corner) continue;
    const parsed = parseParameterExpression(expression);
    const evaluated = parsed.ok
      ? evaluateParameterExpression(parsed.expression, (name) => drivingValue.get(name))
      : parsed;
    const pointIssue = (message: string) =>
      diagnostics.push({
        code: "invalid-parameter",
        message,
        pointId: point.id,
        severity: "error",
      });
    if (!evaluated.ok) pointIssue(`Corner ${point.id}: ${evaluated.message}`);
    else if (
      Math.abs(point.corner.radius - evaluated.value) >
      1e-9 * Math.max(1, Math.abs(evaluated.value))
    )
      pointIssue(`Corner ${point.id} is out of date with its formula`);
  }
  for (const stroke of state.strokes ?? []) {
    if (stroke.expression === undefined) continue;
    const parsed = parseParameterExpression(stroke.expression);
    const evaluated = parsed.ok
      ? evaluateParameterExpression(parsed.expression, (name) => drivingValue.get(name))
      : parsed;
    const message = !evaluated.ok
      ? evaluated.message
      : evaluated.value <= 0
        ? "A stroke width must be above 0"
        : Math.abs(stroke.width - evaluated.value) > 1e-9 * Math.max(1, Math.abs(evaluated.value))
          ? "Width is out of date with its formula"
          : null;
    if (message)
      diagnostics.push({
        code: "invalid-parameter",
        strokeId: stroke.id,
        message: "Stroke " + stroke.id + ": " + message,
        severity: "error",
      });
  }
  return diagnostics;
}

function validateDimensions(state: SketchState): ConstraintDiagnostic[] {
  const diagnostics: ConstraintDiagnostic[] = [];
  const dimensionCountByConstraintId = new Map<string, number>();

  for (const dimension of state.dimensions) {
    dimensionCountByConstraintId.set(
      dimension.constraintId,
      (dimensionCountByConstraintId.get(dimension.constraintId) ?? 0) + 1,
    );
  }

  for (const dimension of state.dimensions) {
    const constraint = getDimensionConstraint(state, dimension);

    if (!constraint) {
      const referencedConstraint = getConstraint(state, dimension.constraintId);

      diagnostics.push({
        severity: "error",
        code: referencedConstraint ? "invalid-dimension-constraint" : "dimension-target-missing",
        message: referencedConstraint
          ? "Dimension references a geometric constraint"
          : "Dimension constraint is missing",
        dimensionId: dimension.id,
        constraintId: dimension.constraintId,
        repair: {
          command: {
            kind: "deleteSelection",
            selection: [{ kind: "dimension", dimensionId: dimension.id }],
          },
          label: "Remove orphan dimension",
          tone: "danger",
        },
      });
      continue;
    }

    if ((dimensionCountByConstraintId.get(dimension.constraintId) ?? 0) > 1) {
      diagnostics.push({
        severity: "error",
        code: "duplicate-dimension-annotation",
        message: "Dimensional constraint has duplicate annotations",
        dimensionId: dimension.id,
        constraintId: dimension.constraintId,
        repair: {
          command: {
            kind: "deleteSelection",
            selection: [{ kind: "dimension", dimensionId: dimension.id }],
          },
          label: "Remove duplicate dimension",
          tone: "danger",
        },
      });
      continue;
    }

    // Mixed point/entity targets are checked by validateRelationTargetShape.
    if (constraint.type === "pointLineDistance") continue;

    const linearMode = linearDimensionMode(constraint);

    if (constraint.type === "angle") {
      const [firstTarget, secondTarget] = constraint.targets;
      const first =
        firstTarget?.kind === "entity" ? getEntity(state, firstTarget.entityId) : undefined;
      const second =
        secondTarget?.kind === "entity" ? getEntity(state, secondTarget.entityId) : undefined;

      if (!first || !second || first.kind !== "line" || second.kind !== "line") {
        diagnostics.push({
          severity: "error",
          code: "dimension-target-missing",
          message: "Angle dimension target is missing",
          dimensionId: dimension.id,
          entityId:
            firstTarget?.kind === "entity"
              ? firstTarget.entityId
              : secondTarget?.kind === "entity"
                ? secondTarget.entityId
                : undefined,
        });
      }
      continue;
    }

    if (
      linearMode &&
      (constraint.targets.length < 2 ||
        constraint.targets[0]?.kind !== "point" ||
        constraint.targets[1]?.kind !== "point")
    ) {
      diagnostics.push({
        severity: "error",
        code: "dimension-target-missing",
        message: "Linear dimension target is missing",
        dimensionId: dimension.id,
      });
      continue;
    }
  }

  return diagnostics;
}
