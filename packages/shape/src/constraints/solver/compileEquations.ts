import type { SketchConstraint } from "../../model/constraint";
import { entityPointIds, type SketchEntity } from "../../model/entity";
import type { ConstraintId, EntityId, PointId } from "../../model/ids";
import type { SketchState } from "../../model/sketch";
import {
  modelAngularTolerance,
  modelCoordinateTolerance,
  modelGeometryDegeneracyTolerance,
  modelMinimumIntentionalFeature,
} from "../../geometry/numericPolicy";
import { continuityKindsPairSupported } from "../continuityDiagnostics";
import { mapSketchSolverParameters, type SolverParameter } from "../solverMapping";
import type {
  EquationCompilation,
  EquationCompileDiagnostic,
  SolverEquation,
  SolverEquationSource,
  SolverParameterId,
  SolverResidualMetric,
} from "./types";

type PointParameters = readonly [SolverParameterId, SolverParameterId];
type VectorParameters = {
  readonly end: PointParameters;
  readonly start: PointParameters;
};
type TangentEndpoint = {
  readonly curvature: {
    readonly evaluate: SolverEquation["evaluate"];
    readonly parameterIds: readonly SolverParameterId[];
  };
  readonly derivative: VectorParameters & { readonly quarterTurn: -1 | 0 | 1 };
  readonly point: PointParameters;
};
type RadiusParameters = {
  readonly evaluate: (value: (id: SolverParameterId) => number) => number;
  readonly initialValue: number;
  readonly isDefined: SolverEquation["isDefined"];
  readonly parameterIds: readonly SolverParameterId[];
};

type CompileContext = {
  readonly coincidentContacts: ReadonlySet<string>;
  readonly diagnostics: EquationCompileDiagnostic[];
  readonly entities: ReadonlyMap<EntityId, SketchEntity>;
  readonly equations: SolverEquation[];
  readonly initialValues: ReadonlyMap<SolverParameterId, number>;
  readonly pointIdByParameter: ReadonlyMap<SolverParameterId, PointId>;
  readonly pointIds: ReadonlySet<PointId>;
  readonly points: ReadonlyMap<PointId, SketchState["points"][number]>;
};
type EquationOptions = {
  readonly angularLengths?: readonly [number, number];
  readonly derivative?: SolverEquation["derivative"];
  readonly featureScale?: number;
  readonly isDefined?: SolverEquation["isDefined"];
  readonly quantity?: SolverResidualMetric["quantity"];
};

const coordinateAxes: readonly (0 | 1)[] = [0, 1];

export function compileSolverEquations(
  state: SketchState,
  parameters: readonly SolverParameter[] = mapSketchSolverParameters(state),
): EquationCompilation {
  const context: CompileContext = {
    coincidentContacts: new Set(
      state.constraints.flatMap((constraint) =>
        constraint.type === "coincident"
          ? [
              pointPairKey(
                pointParameters(constraint.targets[0].pointId),
                pointParameters(constraint.targets[1].pointId),
              ),
            ]
          : [],
      ),
    ),
    diagnostics: [],
    entities: new Map(state.entities.map((entity) => [entity.id, entity])),
    equations: [],
    initialValues: new Map(parameters.map((parameter) => [parameter.id, parameter.value])),
    pointIdByParameter: new Map(
      state.points.flatMap((point) => [
        [pointParameter(point.id, "x"), point.id],
        [pointParameter(point.id, "y"), point.id],
      ]),
    ),
    pointIds: new Set(state.points.map((point) => point.id)),
    points: new Map(state.points.map((point) => [point.id, point])),
  };

  for (const entity of [...state.entities].sort((first, second) =>
    first.id.localeCompare(second.id),
  )) {
    if (entity.kind === "arc")
      compileAtomically(context, (local) => compileArcInvariant(local, entity));
  }
  for (const constraint of [...state.constraints].sort((first, second) =>
    first.id.localeCompare(second.id),
  )) {
    compileAtomically(context, (local) => compileConstraint(local, constraint));
  }

  return {
    blocked: context.diagnostics.length > 0,
    diagnostics: context.diagnostics,
    equations: context.equations,
  };
}

function compileAtomically(
  context: CompileContext,
  compile: (local: CompileContext) => void,
): void {
  const local: CompileContext = {
    ...context,
    diagnostics: [],
    equations: [],
  };
  compile(local);
  if (local.diagnostics.length > 0) context.diagnostics.push(...local.diagnostics);
  else context.equations.push(...local.equations);
}

function compileConstraint(context: CompileContext, constraint: SketchConstraint): void {
  if ("mode" in constraint && constraint.mode === "reference") return;

  switch (constraint.type) {
    case "horizontal":
    case "vertical":
      compileAxis(context, constraint);
      return;
    case "parallel":
    case "perpendicular":
      compileLineRelation(context, constraint);
      return;
    case "alignHorizontal":
    case "alignVertical":
      compilePointAlignment(context, constraint);
      return;
    case "coincident":
      compileCoincident(context, constraint);
      return;
    case "concentric":
      compileConcentric(context, constraint);
      return;
    case "equal":
      compileEqual(context, constraint);
      return;
    case "fixed":
      validateFixedTarget(context, constraint);
      return;
    case "rotational": {
      const first = pointTarget(context, constraint.points[0], constraint.id);
      const second = pointTarget(context, constraint.points[1], constraint.id);
      const center = pointTarget(context, constraint.center, constraint.id);
      if (!first || !second || !center) return;
      const cosine = Math.cos(constraint.angle);
      const sine = Math.sin(constraint.angle);
      const parameters = [...first, ...second, ...center];
      addConstraintEquation(
        context,
        constraint.id,
        "rotation:x",
        parameters,
        (value) =>
          value(second[0]) -
          value(center[0]) -
          cosine * (value(first[0]) - value(center[0])) +
          sine * (value(first[1]) - value(center[1])),
        {
          derivative: (id) =>
            id === first[0]
              ? -cosine
              : id === first[1]
                ? sine
                : id === second[0]
                  ? 1
                  : id === center[0]
                    ? cosine - 1
                    : id === center[1]
                      ? -sine
                      : 0,
        },
      );
      addConstraintEquation(
        context,
        constraint.id,
        "rotation:y",
        parameters,
        (value) =>
          value(second[1]) -
          value(center[1]) -
          sine * (value(first[0]) - value(center[0])) -
          cosine * (value(first[1]) - value(center[1])),
        {
          derivative: (id) =>
            id === first[0]
              ? -sine
              : id === first[1]
                ? -cosine
                : id === second[1]
                  ? 1
                  : id === center[0]
                    ? sine
                    : id === center[1]
                      ? cosine - 1
                      : 0,
        },
      );
      return;
    }
    case "symmetric": {
      const axis = lineParameters(context, constraint.axis.entityId, constraint.id);
      const first = pointTarget(context, constraint.points[0], constraint.id);
      const second = pointTarget(context, constraint.points[1], constraint.id);
      if (axis && first && second)
        compileMirrorPoint(context, constraint.id, 0, axis, first, second);
      return;
    }
    case "mirror":
      compileMirror(context, constraint);
      return;
    case "tangent":
      compileTangent(context, constraint);
      return;
    case "smooth":
      compileSmooth(context, constraint);
      return;
    case "pointLineDistance": {
      const point = pointTarget(context, constraint.targets[0].pointId, constraint.id);
      const line = lineParameters(context, constraint.targets[1].entityId, constraint.id);
      if (!point || !line) return;
      const parameters = [...point, ...line.start, ...line.end];
      addConstraintEquation(
        context,
        constraint.id,
        constraint.type,
        parameters,
        (value) => {
          const dx = value(line.end[0]) - value(line.start[0]);
          const dy = value(line.end[1]) - value(line.start[1]);
          const px = value(point[0]) - value(line.start[0]);
          const py = value(point[1]) - value(line.start[1]);
          return (dx * py - dy * px) / Math.hypot(dx, dy) - constraint.side * constraint.value;
        },
        {
          featureScale: Math.max(constraint.value, initialVectorLength(context, line)),
          isDefined: (value) =>
            Math.hypot(
              value(line.end[0]) - value(line.start[0]),
              value(line.end[1]) - value(line.start[1]),
            ) > 0,
          derivative: (id, value) => {
            const dx = value(line.end[0]) - value(line.start[0]);
            const dy = value(line.end[1]) - value(line.start[1]);
            const px = value(point[0]) - value(line.start[0]);
            const py = value(point[1]) - value(line.start[1]);
            const length = Math.hypot(dx, dy);
            const cross = dx * py - dy * px;
            // Sum roles: the measured point may also be a line endpoint.
            const ddx = Number(id === line.end[0]) - Number(id === line.start[0]);
            const ddy = Number(id === line.end[1]) - Number(id === line.start[1]);
            const dpx = Number(id === point[0]) - Number(id === line.start[0]);
            const dpy = Number(id === point[1]) - Number(id === line.start[1]);
            return (
              (ddx * py + dx * dpy - ddy * px - dy * dpx) / length -
              (cross * (dx * ddx + dy * ddy)) / length ** 3
            );
          },
        },
      );
      return;
    }
    case "distance":
    case "horizontalDistance":
    case "verticalDistance":
      compileLinearDimension(context, constraint);
      return;
    case "radius":
    case "diameter":
      compileRadialDimension(context, constraint);
      return;
    case "angle":
      compileAngleDimension(context, constraint);
      return;
    default:
      constraint satisfies never;
  }
}

function compileMirror(
  context: CompileContext,
  constraint: Extract<SketchConstraint, { readonly type: "mirror" }>,
): void {
  const axis = lineParameters(context, constraint.axis.entityId, constraint.id);
  const first = context.entities.get(constraint.counterparts[0].entityId);
  const second = context.entities.get(constraint.counterparts[1].entityId);
  if (!axis) return;
  if (!first || !second) {
    missing(context, constraint.id, "Mirror counterpart is missing");
    return;
  }
  if (first.kind !== second.kind) {
    unsupported(context, constraint, "Mirror counterparts must have the same entity kind", [
      ...axis.start,
      ...axis.end,
      ...entityParameterIds(first),
      ...entityParameterIds(second),
    ]);
    return;
  }
  if (first.kind === "ellipse" || second.kind === "ellipse") {
    unsupported(
      context,
      constraint,
      "Ellipse mirror needs a rotated-ellipse representation before its axis can move freely",
      [...axis.start, ...axis.end, ...entityParameterIds(first), ...entityParameterIds(second)],
    );
    return;
  }
  const pairs = mirrorPointPairs(context, first, second, constraint.id);
  if (!pairs) return;
  pairs.forEach(([a, b], index) => compileMirrorPoint(context, constraint.id, index, axis, a, b));
  if (first.kind === "circle" && second.kind === "circle") {
    const firstRadius = scalarParameter(first.id, "radius");
    const secondRadius = scalarParameter(second.id, "radius");
    addConstraintEquation(
      context,
      constraint.id,
      "radius",
      [firstRadius, secondRadius],
      (value) => value(secondRadius) - value(firstRadius),
      {
        featureScale: Math.max(
          initialValue(context, firstRadius),
          initialValue(context, secondRadius),
        ),
      },
    );
  }
}

function mirrorPointPairs(
  context: CompileContext,
  first: Exclude<SketchEntity, { readonly kind: "ellipse" }>,
  second: Exclude<SketchEntity, { readonly kind: "ellipse" }>,
  constraintId: ConstraintId,
): readonly (readonly [PointParameters, PointParameters])[] | null {
  const firstIds = mirrorPointIds(first);
  const secondIds = mirrorPointIds(second);
  if (firstIds.length !== secondIds.length) {
    unsupportedId(context, constraintId, "Mirror counterparts have incompatible point roles");
    return null;
  }
  const pairs: Array<readonly [PointParameters, PointParameters]> = [];
  for (let index = 0; index < firstIds.length; index += 1) {
    const firstPointId = firstIds[index];
    const secondPointId = secondIds[index];
    if (!firstPointId || !secondPointId) continue;
    const firstPoint = existingPoint(context, firstPointId);
    const secondPoint = existingPoint(context, secondPointId);
    if (!firstPoint || !secondPoint) {
      missing(context, constraintId, "Mirror counterpart point is missing");
      return null;
    }
    pairs.push([firstPoint, secondPoint]);
  }
  return pairs;
}

function mirrorPointIds(entity: Exclude<SketchEntity, { readonly kind: "ellipse" }>) {
  switch (entity.kind) {
    case "line":
      return [entity.startPointId, entity.endPointId];
    case "circle":
      return [entity.centerPointId];
    case "arc":
      return [entity.centerPointId, entity.startPointId, entity.endPointId];
    case "bezier":
      return [
        entity.startPointId,
        entity.control1PointId,
        entity.control2PointId,
        entity.endPointId,
      ];
  }
}

function compileMirrorPoint(
  context: CompileContext,
  constraintId: ConstraintId,
  index: number,
  axis: VectorParameters,
  first: PointParameters,
  second: PointParameters,
): void {
  const parameterIds = [...axis.start, ...axis.end, ...first, ...second];
  const options: EquationOptions = {
    featureScale: initialVectorLength(context, axis),
    isDefined: vectorsDefined([axis]),
  };
  addConstraintEquation(
    context,
    constraintId,
    `point-${index}:on-axis`,
    parameterIds,
    (value) => {
      const direction = components(value, axis);
      const axisLength = vectorLength(value, axis);
      const midpointX = (coordinate(value, first, 0) + coordinate(value, second, 0)) / 2;
      const midpointY = (coordinate(value, first, 1) + coordinate(value, second, 1)) / 2;
      return (
        (direction.x * (midpointY - coordinate(value, axis.start, 1)) -
          direction.y * (midpointX - coordinate(value, axis.start, 0))) /
        axisLength
      );
    },
    options,
  );
  addConstraintEquation(
    context,
    constraintId,
    `point-${index}:perpendicular`,
    parameterIds,
    (value) => {
      const direction = components(value, axis);
      const axisLength = vectorLength(value, axis);
      const pairX = coordinate(value, second, 0) - coordinate(value, first, 0);
      const pairY = coordinate(value, second, 1) - coordinate(value, first, 1);
      return (direction.x * pairX + direction.y * pairY) / axisLength;
    },
    options,
  );
}

function compileArcInvariant(
  context: CompileContext,
  entity: Extract<SketchEntity, { readonly kind: "arc" }>,
): void {
  const center = existingPoint(context, entity.centerPointId);
  const start = existingPoint(context, entity.startPointId);
  const end = existingPoint(context, entity.endPointId);
  if (!center || !start || !end) {
    context.diagnostics.push({
      code: "missing-target",
      message: `Arc ${entity.id} has a missing point`,
      parameterIds: [],
      severity: "blocking",
      source: { entityId: entity.id, kind: "entityInvariant" },
    });
    return;
  }
  const startRadius = { end: start, start: center };
  const endRadius = { end, start: center };
  if (
    !vectorInitiallyDefined(context, startRadius) ||
    !vectorInitiallyDefined(context, endRadius)
  ) {
    degenerate(
      context,
      { entityId: entity.id, kind: "entityInvariant" },
      `Arc ${entity.id} has a degenerate radius`,
      [...center, ...start, ...end],
    );
    return;
  }
  addEquation(
    context,
    { entityId: entity.id, kind: "entityInvariant" },
    "equal-radii",
    [...center, ...start, ...end],
    (value) =>
      Math.sqrt(squaredDistance(value, center, start)) -
      Math.sqrt(squaredDistance(value, center, end)),
    {
      featureScale: Math.max(
        initialVectorLength(context, startRadius),
        initialVectorLength(context, endRadius),
      ),
      isDefined: vectorsDefined([startRadius, endRadius]),
    },
  );
}

function compileAxis(
  context: CompileContext,
  constraint: Extract<SketchConstraint, { readonly type: "horizontal" | "vertical" }>,
): void {
  const line = lineParameters(context, constraint.targets[0].entityId, constraint.id);
  if (!line) return;
  const axis = constraint.type === "horizontal" ? 1 : 0;
  addConstraintEquation(
    context,
    constraint.id,
    constraint.type,
    [...line.start, ...line.end],
    (v) => coordinate(v, line.end, axis) - coordinate(v, line.start, axis),
    {
      derivative: (parameterId) =>
        parameterId === line.start[axis] ? -1 : parameterId === line.end[axis] ? 1 : 0,
      featureScale: initialVectorLength(context, line),
      isDefined: vectorsDefined([line]),
    },
  );
}

function compileLineRelation(
  context: CompileContext,
  constraint: Extract<SketchConstraint, { readonly type: "parallel" | "perpendicular" }>,
): void {
  const first = lineParameters(context, constraint.targets[0].entityId, constraint.id);
  const second = lineParameters(context, constraint.targets[1].entityId, constraint.id);
  if (!first || !second) return;
  addConstraintEquation(
    context,
    constraint.id,
    constraint.type,
    [...first.start, ...first.end, ...second.start, ...second.end],
    (value) => {
      const angle = signedAngle(value, first, second);
      return constraint.type === "parallel"
        ? wrapModuloPi(angle)
        : wrapModuloPi(angle - Math.PI / 2);
    },
    {
      angularLengths: [initialVectorLength(context, first), initialVectorLength(context, second)],
      isDefined: vectorsDefined([first, second]),
      quantity: "angle",
    },
  );
}

function compilePointAlignment(
  context: CompileContext,
  constraint: Extract<SketchConstraint, { readonly type: "alignHorizontal" | "alignVertical" }>,
): void {
  const first = pointTarget(context, constraint.targets[0].pointId, constraint.id);
  const second = pointTarget(context, constraint.targets[1].pointId, constraint.id);
  if (!first || !second) return;
  const axis = constraint.type === "alignHorizontal" ? 1 : 0;
  addConstraintEquation(
    context,
    constraint.id,
    axis === 0 ? "x" : "y",
    [first[axis], second[axis]],
    (value) => coordinate(value, first, axis) - coordinate(value, second, axis),
    {
      derivative: (parameterId) =>
        parameterId === first[axis] ? 1 : parameterId === second[axis] ? -1 : 0,
    },
  );
}

function compileCoincident(
  context: CompileContext,
  constraint: Extract<SketchConstraint, { readonly type: "coincident" }>,
): void {
  const first = pointTarget(context, constraint.targets[0].pointId, constraint.id);
  const second = pointTarget(context, constraint.targets[1].pointId, constraint.id);
  if (!first || !second) return;
  for (const axis of coordinateAxes) {
    addConstraintEquation(
      context,
      constraint.id,
      axis === 0 ? "x" : "y",
      [...first, ...second],
      (value) => coordinate(value, second, axis) - coordinate(value, first, axis),
    );
  }
}

function compileConcentric(
  context: CompileContext,
  constraint: Extract<SketchConstraint, { readonly type: "concentric" }>,
): void {
  const centers = constraint.targets.map((target) =>
    centerParameters(context, target.entityId, constraint.id),
  );
  if (centers.some((center) => center === null)) return;
  const anchor = centers[0];
  if (!anchor) return;
  for (let index = 1; index < centers.length; index += 1) {
    const follower = centers[index];
    if (!follower) continue;
    for (const axis of coordinateAxes) {
      addConstraintEquation(
        context,
        constraint.id,
        `${index}:${axis === 0 ? "x" : "y"}`,
        [...anchor, ...follower],
        (value) => coordinate(value, follower, axis) - coordinate(value, anchor, axis),
      );
    }
  }
}

function compileEqual(
  context: CompileContext,
  constraint: Extract<SketchConstraint, { readonly type: "equal" }>,
): void {
  const first = context.entities.get(constraint.targets[0].entityId);
  const second = context.entities.get(constraint.targets[1].entityId);
  if (!first || !second) {
    missing(context, constraint.id, "Equal constraint target is missing");
    return;
  }
  if (first.kind === "line" && second.kind === "line") {
    const a = lineParameters(context, first.id, constraint.id);
    const b = lineParameters(context, second.id, constraint.id);
    if (!a || !b) return;
    addConstraintEquation(
      context,
      constraint.id,
      "length",
      [...a.start, ...a.end, ...b.start, ...b.end],
      (value) => vectorLength(value, a) - vectorLength(value, b),
      {
        featureScale: Math.max(initialVectorLength(context, a), initialVectorLength(context, b)),
        isDefined: vectorsDefined([a, b]),
      },
    );
    return;
  }
  const diagnosticCount = context.diagnostics.length;
  const firstRadius = radiusParameters(context, first, constraint.id);
  const secondRadius = radiusParameters(context, second, constraint.id);
  if (!firstRadius || !secondRadius) {
    if (context.diagnostics.length === diagnosticCount)
      unsupported(context, constraint, "Equal supports two Lines or two Circle/Arc radii", [
        ...entityParameterIds(first),
        ...entityParameterIds(second),
      ]);
    return;
  }
  addConstraintEquation(
    context,
    constraint.id,
    "radius",
    [...firstRadius.parameterIds, ...secondRadius.parameterIds],
    (value) => firstRadius.evaluate(value) - secondRadius.evaluate(value),
    {
      featureScale: Math.max(firstRadius.initialValue, secondRadius.initialValue),
      isDefined: (value) => firstRadius.isDefined(value) && secondRadius.isDefined(value),
    },
  );
}

function validateFixedTarget(
  context: CompileContext,
  constraint: Extract<SketchConstraint, { readonly type: "fixed" }>,
): void {
  if (!context.entities.has(constraint.targets[0].entityId)) {
    missing(context, constraint.id, "Fixed constraint target is missing");
  }
}

function compileLinearDimension(
  context: CompileContext,
  constraint: Extract<
    SketchConstraint,
    {
      readonly mode: "driving";
      readonly type: "distance" | "horizontalDistance" | "verticalDistance";
    }
  >,
): void {
  const first = pointTarget(context, constraint.targets[0].pointId, constraint.id);
  const second = pointTarget(context, constraint.targets[1].pointId, constraint.id);
  if (!first || !second) return;
  const vector = { end: second, start: first };
  if (constraint.type === "distance" && !vectorInitiallyDefined(context, vector)) {
    degenerate(
      context,
      { constraintId: constraint.id, kind: "constraint" },
      "Aligned distance target is degenerate",
      [...first, ...second],
    );
    return;
  }
  addConstraintEquation(
    context,
    constraint.id,
    constraint.type,
    [...first, ...second],
    (value) => {
      const dx = coordinate(value, second, 0) - coordinate(value, first, 0);
      const dy = coordinate(value, second, 1) - coordinate(value, first, 1);
      const measured =
        constraint.type === "horizontalDistance"
          ? Math.abs(dx)
          : constraint.type === "verticalDistance"
            ? Math.abs(dy)
            : Math.hypot(dx, dy);
      return measured - constraint.value;
    },
    {
      featureScale: Math.max(Math.abs(constraint.value), initialVectorLength(context, vector)),
      ...(constraint.type === "distance" ? { isDefined: vectorsDefined([vector]) } : {}),
    },
  );
}

function compileRadialDimension(
  context: CompileContext,
  constraint: Extract<
    SketchConstraint,
    { readonly mode: "driving"; readonly type: "diameter" | "radius" }
  >,
): void {
  const entity = context.entities.get(constraint.targets[0].entityId);
  if (!entity) {
    missing(context, constraint.id, "Radial dimension target is missing");
    return;
  }
  const diagnosticCount = context.diagnostics.length;
  const radius = radiusParameters(context, entity, constraint.id);
  if (!radius) {
    if (context.diagnostics.length === diagnosticCount)
      unsupported(
        context,
        constraint,
        "Radial dimensions support Circle and Arc entities",
        entityParameterIds(entity),
      );
    return;
  }
  const multiplier = constraint.type === "diameter" ? 2 : 1;
  addConstraintEquation(
    context,
    constraint.id,
    constraint.type,
    radius.parameterIds,
    (value) => multiplier * radius.evaluate(value) - constraint.value,
    {
      featureScale: Math.max(Math.abs(constraint.value), radius.initialValue),
      isDefined: radius.isDefined,
    },
  );
}

function compileAngleDimension(
  context: CompileContext,
  constraint: Extract<SketchConstraint, { readonly mode: "driving"; readonly type: "angle" }>,
): void {
  const first = lineParameters(context, constraint.targets[0].entityId, constraint.id);
  const second = lineParameters(context, constraint.targets[1].entityId, constraint.id);
  if (!first || !second) return;
  const initialAngle = signedAngle((id) => initialValue(context, id), first, second);
  const signedTarget = (initialAngle < 0 ? -1 : 1) * constraint.value;
  addConstraintEquation(
    context,
    constraint.id,
    "angle",
    [...first.start, ...first.end, ...second.start, ...second.end],
    (value) => wrapSignedPi(signedAngle(value, first, second) - signedTarget),
    {
      angularLengths: [initialVectorLength(context, first), initialVectorLength(context, second)],
      isDefined: vectorsDefined([first, second]),
      quantity: "angle",
    },
  );
}

function compileTangent(
  context: CompileContext,
  constraint: Extract<SketchConstraint, { readonly type: "tangent" }>,
): void {
  const firstTarget = constraint.targets[0];
  const secondTarget = constraint.targets[1];
  if (
    !continuityKindsPairSupported(
      context.entities.get(firstTarget.entityId),
      firstTarget.node,
      context.entities.get(secondTarget.entityId),
      secondTarget.node,
      "tangent",
      firstTarget.entityId === secondTarget.entityId,
    )
  ) {
    unsupportedId(
      context,
      constraint.id,
      "Tangent needs two different endpoints with at least one Arc or Bezier",
    );
    return;
  }
  const first = tangentEndpoint(context, firstTarget, constraint.id);
  const second = tangentEndpoint(context, secondTarget, constraint.id);
  if (!first || !second) return;
  if (!contactAlreadyOwned(context, first.point, second.point))
    compileEndpointContact(context, constraint.id, first.point, second.point);
  addConstraintEquation(
    context,
    constraint.id,
    "direction",
    [
      ...first.derivative.start,
      ...first.derivative.end,
      ...second.derivative.start,
      ...second.derivative.end,
    ],
    (value) => wrapModuloPi(signedTangentAngle(value, first.derivative, second.derivative)),
    {
      angularLengths: [
        initialVectorLength(context, first.derivative),
        initialVectorLength(context, second.derivative),
      ],
      isDefined: vectorsDefined([first.derivative, second.derivative]),
      quantity: "angle",
    },
  );
}

function compileSmooth(
  context: CompileContext,
  constraint: Extract<SketchConstraint, { readonly type: "smooth" }>,
): void {
  const firstTarget = constraint.targets[0];
  const secondTarget = constraint.targets[1];
  if (
    !continuityKindsPairSupported(
      context.entities.get(firstTarget.entityId),
      firstTarget.node,
      context.entities.get(secondTarget.entityId),
      secondTarget.node,
      "smooth",
      firstTarget.entityId === secondTarget.entityId,
    )
  ) {
    unsupportedId(
      context,
      constraint.id,
      "Smooth (G2) needs opposite Line, Arc, or Bezier endpoints and at least one Bezier",
    );
    return;
  }
  const first = tangentEndpoint(context, firstTarget, constraint.id);
  const second = tangentEndpoint(context, secondTarget, constraint.id);
  if (!first || !second) return;
  if (!contactAlreadyOwned(context, first.point, second.point))
    compileEndpointContact(context, constraint.id, first.point, second.point);
  addConstraintEquation(
    context,
    constraint.id,
    "direction",
    [
      ...first.derivative.start,
      ...first.derivative.end,
      ...second.derivative.start,
      ...second.derivative.end,
    ],
    (value) => wrapSignedPi(signedTangentAngle(value, first.derivative, second.derivative)),
    {
      angularLengths: [
        initialVectorLength(context, first.derivative),
        initialVectorLength(context, second.derivative),
      ],
      isDefined: vectorsDefined([first.derivative, second.derivative]),
      quantity: "angle",
    },
  );
  const curvatureParameters = [...first.curvature.parameterIds, ...second.curvature.parameterIds];
  const featureScale = Math.max(
    modelMinimumIntentionalFeature,
    localFeatureScale(context, curvatureParameters),
  );
  addConstraintEquation(
    context,
    constraint.id,
    "curvature",
    curvatureParameters,
    (value) =>
      (first.curvature.evaluate(value) - second.curvature.evaluate(value)) * featureScale ** 2,
    {
      featureScale,
      isDefined: vectorsDefined([first.derivative, second.derivative]),
    },
  );
}

function contactAlreadyOwned(
  context: CompileContext,
  first: PointParameters,
  second: PointParameters,
): boolean {
  return (
    (first[0] === second[0] && first[1] === second[1]) ||
    context.coincidentContacts.has(pointPairKey(first, second))
  );
}

function compileEndpointContact(
  context: CompileContext,
  constraintId: ConstraintId,
  first: PointParameters,
  second: PointParameters,
): void {
  for (const axis of coordinateAxes) {
    addConstraintEquation(
      context,
      constraintId,
      `contact-${axis === 0 ? "x" : "y"}`,
      [...first, ...second],
      (value) => coordinate(value, second, axis) - coordinate(value, first, axis),
    );
  }
}

function tangentEndpoint(
  context: CompileContext,
  target: Extract<SketchConstraint, { readonly type: "tangent" }>["targets"][number],
  constraintId: ConstraintId,
): TangentEndpoint | null {
  const entity = context.entities.get(target.entityId);
  if (!entity) {
    missing(context, constraintId, "Tangent endpoint entity is missing");
    return null;
  }
  if (entity.kind === "line" && (target.node === "start" || target.node === "end")) {
    const start = existingPoint(context, entity.startPointId);
    const end = existingPoint(context, entity.endPointId);
    if (!start || !end)
      return missingEndpoint(context, constraintId, "Line tangent point is missing");
    const derivative = { end, quarterTurn: false, start };
    if (!vectorInitiallyDefined(context, derivative)) {
      degenerate(
        context,
        { constraintId, kind: "constraint" },
        "Line tangent direction is degenerate",
        [...start, ...end],
      );
      return null;
    }
    return {
      curvature: { evaluate: () => 0, parameterIds: [...start, ...end] },
      derivative: { ...derivative, quarterTurn: 0 },
      point: target.node === "start" ? start : end,
    };
  }
  if (entity.kind === "bezier") return bezierEndpoint(context, target, constraintId);
  if (entity.kind === "arc" && (target.node === "arcStart" || target.node === "arcEnd")) {
    const center = existingPoint(context, entity.centerPointId);
    const point = existingPoint(
      context,
      target.node === "arcStart" ? entity.startPointId : entity.endPointId,
    );
    if (!center || !point)
      return missingEndpoint(context, constraintId, "Arc tangent point is missing");
    const quarterTurn = entity.sweepDirection === "positive" ? 1 : -1;
    const derivative = { end: point, quarterTurn, start: center } as const;
    if (!vectorInitiallyDefined(context, derivative)) {
      degenerate(
        context,
        { constraintId, kind: "constraint" },
        "Arc tangent radius is degenerate",
        [...center, ...point],
      );
      return null;
    }
    return {
      curvature: {
        evaluate: (value) => quarterTurn / vectorLength(value, derivative),
        parameterIds: [...center, ...point],
      },
      derivative,
      point,
    };
  }
  unsupportedId(context, constraintId, "Tangent supports Line, Arc, and Bezier endpoints");
  return null;
}

function bezierEndpoint(
  context: CompileContext,
  target: Extract<SketchConstraint, { readonly type: "smooth" | "tangent" }>["targets"][number],
  constraintId: ConstraintId,
): TangentEndpoint | null {
  const entity = context.entities.get(target.entityId);
  if (!entity) {
    missing(context, constraintId, "Bezier endpoint entity is missing");
    return null;
  }
  if (entity.kind !== "bezier" || (target.node !== "start" && target.node !== "end")) {
    unsupportedId(context, constraintId, "Smooth supports Bezier start/end nodes");
    return null;
  }
  const endpointNode = target.node;
  const endpoint = existingPoint(
    context,
    endpointNode === "start" ? entity.startPointId : entity.endPointId,
  );
  const control = existingPoint(
    context,
    endpointNode === "start" ? entity.control1PointId : entity.control2PointId,
  );
  if (!endpoint || !control)
    return missingEndpoint(context, constraintId, "Bezier tangent point is missing");
  const derivative =
    endpointNode === "start"
      ? ({ end: control, quarterTurn: 0, start: endpoint } as const)
      : ({ end: endpoint, quarterTurn: 0, start: control } as const);
  if (!vectorInitiallyDefined(context, derivative)) {
    degenerate(
      context,
      { constraintId, kind: "constraint" },
      "Bezier tangent handle is degenerate",
      [...endpoint, ...control],
    );
    return null;
  }
  const oppositeControl = existingPoint(
    context,
    endpointNode === "start" ? entity.control2PointId : entity.control1PointId,
  );
  if (!oppositeControl)
    return missingEndpoint(context, constraintId, "Bezier curvature control point is missing");
  return {
    curvature: {
      evaluate: (value) =>
        bezierEndpointCurvature(value, endpointNode, endpoint, control, oppositeControl),
      parameterIds: [...endpoint, ...control, ...oppositeControl],
    },
    derivative,
    point: endpoint,
  };
}

function lineParameters(
  context: CompileContext,
  entityId: EntityId,
  constraintId: ConstraintId,
): VectorParameters | null {
  const entity = context.entities.get(entityId);
  if (!entity) {
    missing(context, constraintId, `Line ${entityId} is missing`);
    return null;
  }
  if (entity.kind !== "line") {
    unsupportedId(context, constraintId, `Constraint target ${entityId} must be a Line`);
    return null;
  }
  const start = existingPoint(context, entity.startPointId);
  const end = existingPoint(context, entity.endPointId);
  if (!start || !end) {
    missing(context, constraintId, `Line ${entityId} has a missing point`);
    return null;
  }
  const vector = { end, start };
  if (!vectorInitiallyDefined(context, vector)) {
    degenerate(context, { constraintId, kind: "constraint" }, `Line ${entityId} is degenerate`, [
      ...start,
      ...end,
    ]);
    return null;
  }
  return vector;
}

function centerParameters(
  context: CompileContext,
  entityId: EntityId,
  constraintId: ConstraintId,
): PointParameters | null {
  const entity = context.entities.get(entityId);
  if (!entity) {
    missing(context, constraintId, `Centered entity ${entityId} is missing`);
    return null;
  }
  if (entity.kind !== "circle" && entity.kind !== "ellipse" && entity.kind !== "arc") {
    unsupportedId(context, constraintId, `Concentric target ${entityId} has no center`);
    return null;
  }
  const center = existingPoint(context, entity.centerPointId);
  if (!center) missing(context, constraintId, `Centered entity ${entityId} has a missing point`);
  return center;
}

function radiusParameters(
  context: CompileContext,
  entity: SketchEntity,
  constraintId: ConstraintId,
): RadiusParameters | null {
  if (entity.kind === "circle") {
    const id = scalarParameter(entity.id, "radius");
    return {
      evaluate: (value) => value(id),
      initialValue: initialValue(context, id),
      isDefined: (value) => value(id) > modelGeometryDegeneracyTolerance,
      parameterIds: [id],
    };
  }
  if (entity.kind !== "arc") return null;
  const center = existingPoint(context, entity.centerPointId);
  const start = existingPoint(context, entity.startPointId);
  if (!center || !start) {
    missing(context, constraintId, `Arc ${entity.id} has a missing radius point`);
    return null;
  }
  const radius = { end: start, start: center };
  if (!vectorInitiallyDefined(context, radius)) {
    degenerate(
      context,
      { constraintId, kind: "constraint" },
      `Arc ${entity.id} has a degenerate radius`,
      [...center, ...start],
    );
    return null;
  }
  return {
    evaluate: (value) => Math.sqrt(squaredDistance(value, center, start)),
    initialValue: initialVectorLength(context, radius),
    isDefined: vectorsDefined([radius]),
    parameterIds: [...center, ...start],
  };
}

function pointTarget(
  context: CompileContext,
  pointId: PointId,
  constraintId: ConstraintId,
): PointParameters | null {
  const point = existingPoint(context, pointId);
  if (!point) missing(context, constraintId, `Point ${pointId} is missing`);
  return point;
}

function existingPoint(context: CompileContext, pointId: PointId): PointParameters | null {
  return context.pointIds.has(pointId)
    ? [pointParameter(pointId, "x"), pointParameter(pointId, "y")]
    : null;
}

function pointParameter(pointId: PointId, axis: "x" | "y"): SolverParameterId {
  return `point:${pointId}:${axis}`;
}

function pointParameters(pointId: PointId): PointParameters {
  return [pointParameter(pointId, "x"), pointParameter(pointId, "y")];
}

function pointPairKey(first: PointParameters, second: PointParameters): string {
  const points = [first[0], second[0]].sort();
  return `${points[0]}|${points[1]}`;
}

function scalarParameter(
  entityId: EntityId,
  scalar: "radius" | "radiusX" | "radiusY",
): SolverParameterId {
  return `entity:${entityId}:${scalar}`;
}

function entityParameterIds(entity: SketchEntity): readonly SolverParameterId[] {
  const points = entityPointIds(entity).flatMap((pointId) => [
    pointParameter(pointId, "x"),
    pointParameter(pointId, "y"),
  ]);
  if (entity.kind === "circle") return [...points, scalarParameter(entity.id, "radius")];
  if (entity.kind === "ellipse")
    return [
      ...points,
      scalarParameter(entity.id, "radiusX"),
      scalarParameter(entity.id, "radiusY"),
    ];
  return points;
}

function addConstraintEquation(
  context: CompileContext,
  constraintId: ConstraintId,
  slot: string,
  parameterIds: readonly SolverParameterId[],
  evaluate: SolverEquation["evaluate"],
  options: EquationOptions = {},
): void {
  addEquation(context, { constraintId, kind: "constraint" }, slot, parameterIds, evaluate, options);
}

function addEquation(
  context: CompileContext,
  source: SolverEquationSource,
  slot: string,
  parameterIds: readonly SolverParameterId[],
  evaluate: SolverEquation["evaluate"],
  options: EquationOptions = {},
): void {
  const sourceId = source.kind === "constraint" ? source.constraintId : source.entityId;
  context.equations.push({
    ...(options.derivative ? { derivative: options.derivative } : {}),
    evaluate,
    id: `${source.kind}:${sourceId}:${slot}`,
    isDefined: options.isDefined ?? (() => true),
    metric: residualMetric(context, parameterIds, options),
    parameterIds: uniqueParameters(parameterIds),
    source,
  });
}

function residualMetric(
  context: CompileContext,
  parameterIds: readonly SolverParameterId[],
  options: EquationOptions,
): SolverResidualMetric {
  if (options.quantity === "angle") {
    const firstLength = options.angularLengths?.[0] ?? modelMinimumIntentionalFeature;
    const secondLength = options.angularLengths?.[1] ?? firstLength;
    return {
      acceptanceTolerance: modelAngularTolerance(
        firstLength,
        secondLength,
        pointsForParameters(context, parameterIds),
      ),
      objectiveScale: 1,
      quantity: "angle",
    };
  }
  const featureScale = Math.max(
    modelMinimumIntentionalFeature,
    options.featureScale ?? localFeatureScale(context, parameterIds),
  );
  return {
    acceptanceTolerance: modelCoordinateTolerance(
      pointsForParameters(context, parameterIds),
      featureScale,
    ),
    objectiveScale: featureScale,
    quantity: "length",
  };
}

function localFeatureScale(
  context: CompileContext,
  parameterIds: readonly SolverParameterId[],
): number {
  const points = pointsForParameters(context, parameterIds);
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const span =
    points.length < 2
      ? 0
      : Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const scalar = parameterIds.reduce((maximum, parameterId) => {
    const value = context.initialValues.get(parameterId);
    return parameterId.startsWith("entity:") && value !== undefined
      ? Math.max(maximum, Math.abs(value))
      : maximum;
  }, 0);
  return Math.max(span, scalar, modelMinimumIntentionalFeature);
}

function pointsForParameters(
  context: CompileContext,
  parameterIds: readonly SolverParameterId[],
): readonly SketchState["points"][number][] {
  const ids = new Set(
    parameterIds.flatMap((parameterId) => pointIdFromParameter(context, parameterId)),
  );
  return [...ids].flatMap((id) => {
    const point = context.points.get(id);
    return point ? [point] : [];
  });
}

function pointIdFromParameter(
  context: CompileContext,
  parameterId: SolverParameterId,
): readonly PointId[] {
  const pointId = context.pointIdByParameter.get(parameterId);
  return pointId ? [pointId] : [];
}

function coordinate(
  value: (id: SolverParameterId) => number,
  point: PointParameters,
  axis: 0 | 1,
): number {
  return value(point[axis]);
}

function components(value: (id: SolverParameterId) => number, vector: VectorParameters) {
  return {
    x: coordinate(value, vector.end, 0) - coordinate(value, vector.start, 0),
    y: coordinate(value, vector.end, 1) - coordinate(value, vector.start, 1),
  };
}

function cross(
  value: (id: SolverParameterId) => number,
  first: VectorParameters,
  second: VectorParameters,
): number {
  const a = components(value, first);
  const b = components(value, second);
  return a.x * b.y - a.y * b.x;
}

function dot(
  value: (id: SolverParameterId) => number,
  first: VectorParameters,
  second: VectorParameters,
): number {
  const a = components(value, first);
  const b = components(value, second);
  return a.x * b.x + a.y * b.y;
}

function vectorLength(value: (id: SolverParameterId) => number, vector: VectorParameters): number {
  const result = components(value, vector);
  return Math.hypot(result.x, result.y);
}

function initialValue(context: CompileContext, id: SolverParameterId): number {
  const value = context.initialValues.get(id);
  if (value === undefined) throw new Error(`Compiled parameter ${id} is missing its initial value`);
  return value;
}

function initialVectorLength(context: CompileContext, vector: VectorParameters): number {
  return vectorLength((id) => initialValue(context, id), vector);
}

function vectorInitiallyDefined(context: CompileContext, vector: VectorParameters): boolean {
  return initialVectorLength(context, vector) > modelGeometryDegeneracyTolerance;
}

function vectorsDefined(vectors: readonly VectorParameters[]): SolverEquation["isDefined"] {
  return (value) =>
    vectors.every((vector) => vectorLength(value, vector) > modelGeometryDegeneracyTolerance);
}

function signedAngle(
  value: (id: SolverParameterId) => number,
  first: VectorParameters,
  second: VectorParameters,
): number {
  return Math.atan2(cross(value, first, second), dot(value, first, second));
}

function tangentComponents(
  value: (id: SolverParameterId) => number,
  vector: VectorParameters & { readonly quarterTurn: -1 | 0 | 1 },
) {
  const result = components(value, vector);
  return vector.quarterTurn === 0
    ? result
    : { x: -result.y * vector.quarterTurn, y: result.x * vector.quarterTurn };
}

function signedTangentAngle(
  value: (id: SolverParameterId) => number,
  first: VectorParameters & { readonly quarterTurn: -1 | 0 | 1 },
  second: VectorParameters & { readonly quarterTurn: -1 | 0 | 1 },
): number {
  const a = tangentComponents(value, first);
  const b = tangentComponents(value, second);
  return Math.atan2(a.x * b.y - a.y * b.x, a.x * b.x + a.y * b.y);
}

function bezierEndpointCurvature(
  value: (id: SolverParameterId) => number,
  node: "end" | "start",
  endpoint: PointParameters,
  control: PointParameters,
  oppositeControl: PointParameters,
): number {
  const endpointPoint = parameterPoint(value, endpoint);
  const controlPoint = parameterPoint(value, control);
  const oppositePoint = parameterPoint(value, oppositeControl);
  const first = {
    x: 3 * (node === "start" ? controlPoint.x - endpointPoint.x : endpointPoint.x - controlPoint.x),
    y: 3 * (node === "start" ? controlPoint.y - endpointPoint.y : endpointPoint.y - controlPoint.y),
  };
  const second = {
    x: 6 * (endpointPoint.x - 2 * controlPoint.x + oppositePoint.x),
    y: 6 * (endpointPoint.y - 2 * controlPoint.y + oppositePoint.y),
  };
  const speed = Math.hypot(first.x, first.y);
  return (first.x * second.y - first.y * second.x) / speed ** 3;
}

function parameterPoint(
  value: (id: SolverParameterId) => number,
  point: PointParameters,
): { readonly x: number; readonly y: number } {
  return { x: value(point[0]), y: value(point[1]) };
}

function wrapSignedPi(value: number): number {
  return Math.atan2(Math.sin(value), Math.cos(value));
}

function wrapModuloPi(value: number): number {
  return Math.atan2(Math.sin(value * 2), Math.cos(value * 2)) / 2;
}

function squaredDistance(
  value: (id: SolverParameterId) => number,
  first: PointParameters,
  second: PointParameters,
): number {
  const dx = coordinate(value, second, 0) - coordinate(value, first, 0);
  const dy = coordinate(value, second, 1) - coordinate(value, first, 1);
  return dx * dx + dy * dy;
}

function missing(
  context: CompileContext,
  constraintId: ConstraintId,
  message: string,
  parameterIds: readonly SolverParameterId[] = [],
): void {
  context.diagnostics.push({
    code: "missing-target",
    message,
    parameterIds: uniqueParameters(parameterIds),
    severity: "blocking",
    source: { constraintId, kind: "constraint" },
  });
}

function unsupported(
  context: CompileContext,
  constraint: SketchConstraint,
  message: string,
  parameterIds: readonly SolverParameterId[] = [],
): void {
  unsupportedId(context, constraint.id, message, parameterIds);
}

function unsupportedId(
  context: CompileContext,
  constraintId: ConstraintId,
  message: string,
  parameterIds: readonly SolverParameterId[] = [],
): void {
  context.diagnostics.push({
    code: "unsupported-semantic",
    message,
    parameterIds: uniqueParameters(parameterIds),
    severity: "blocking",
    source: { constraintId, kind: "constraint" },
  });
}

function degenerate(
  context: CompileContext,
  source: SolverEquationSource,
  message: string,
  parameterIds: readonly SolverParameterId[],
): void {
  context.diagnostics.push({
    code: "degenerate-target",
    message,
    parameterIds: uniqueParameters(parameterIds),
    severity: "blocking",
    source,
  });
}

function uniqueParameters(
  parameterIds: readonly SolverParameterId[],
): readonly SolverParameterId[] {
  return [...new Set(parameterIds)].sort();
}

function missingEndpoint(
  context: CompileContext,
  constraintId: ConstraintId,
  message: string,
): null {
  missing(context, constraintId, message);
  return null;
}
