import { Schema } from "effect";
import type { DomainDiagnostic } from "@lupinum/shape/commands";
import { analyzeSketchConstraints, mapSketchSolverParameters } from "@lupinum/shape/constraints";
import type { ShapeDocument } from "@lupinum/shape/model";
import {
  ConstraintIdSchema,
  DeleteSelectionCommandSchema,
  DiagnosticCodeSchema,
  DimensionIdSchema,
  EntityIdSchema,
  PointIdSchema,
  RegionIdSchema,
} from "@lupinum/shape/schema";

const ExactPointSchema = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
});

const SolverScalarParameterIdSchema = Schema.String.check(
  Schema.isPattern(/^entity:.+:(radius|radiusX|radiusY)$/),
);

export const AgentMovedPointSummarySchema = Schema.Struct({
  after: ExactPointSchema,
  before: ExactPointSchema,
  delta: ExactPointSchema,
  pointId: PointIdSchema,
});

export const AgentChangedParameterSummarySchema = Schema.Struct({
  after: Schema.Finite,
  before: Schema.Finite,
  delta: Schema.Finite,
  entityId: EntityIdSchema,
  parameter: Schema.Literals(["radius", "radiusX", "radiusY"]),
  parameterId: SolverScalarParameterIdSchema,
});

const AgentRecoveryTargetSchema = Schema.Union([
  Schema.Struct({
    id: ConstraintIdSchema,
    kind: Schema.Literal("constraint"),
  }),
  Schema.Struct({
    id: DimensionIdSchema,
    kind: Schema.Literal("dimension"),
  }),
  Schema.Struct({
    id: EntityIdSchema,
    kind: Schema.Literal("entity"),
  }),
  Schema.Struct({
    id: PointIdSchema,
    kind: Schema.Literal("point"),
  }),
  Schema.Struct({
    id: RegionIdSchema,
    kind: Schema.Literal("region"),
  }),
]);

const AgentExecutableRepairSchema = Schema.Struct({
  command: DeleteSelectionCommandSchema,
  label: Schema.String,
  tone: Schema.optionalKey(Schema.Literals(["danger", "primary"])),
});

export const AgentRecoveryGuidanceSchema = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("applyKnownRepair"),
    diagnosticCode: DiagnosticCodeSchema,
    repair: AgentExecutableRepairSchema,
  }),
  Schema.Struct({
    action: Schema.Literal("inspect"),
    diagnosticCode: DiagnosticCodeSchema,
    target: AgentRecoveryTargetSchema,
  }),
]);

export const AgentMutationDetailsSchema = Schema.Struct({
  changedParameters: Schema.Array(AgentChangedParameterSummarySchema),
  movedPoints: Schema.Array(AgentMovedPointSummarySchema),
  recovery: Schema.Array(AgentRecoveryGuidanceSchema),
});

type AgentRecoveryTarget = Schema.Schema.Type<typeof AgentRecoveryTargetSchema>;
type AgentRecoveryGuidance = Schema.Schema.Type<typeof AgentRecoveryGuidanceSchema>;

export function agentMutationFeedback(
  before: ShapeDocument,
  after: ShapeDocument,
  diagnostics: readonly DomainDiagnostic[],
) {
  return {
    ...mutationDetails(before, after, diagnostics),
    solver: solverDelta(before, after),
  };
}

export function solverDelta(before: ShapeDocument, after: ShapeDocument) {
  return {
    after: analyzeSketchConstraints(after.sketch),
    before: analyzeSketchConstraints(before.sketch),
  };
}

function mutationDetails(
  before: ShapeDocument,
  after: ShapeDocument,
  diagnostics: readonly DomainDiagnostic[],
): Schema.Schema.Type<typeof AgentMutationDetailsSchema> {
  const beforePoints = new Map(before.sketch.points.map((point) => [point.id, point]));
  const movedPoints = after.sketch.points.flatMap((point) => {
    const previous = beforePoints.get(point.id);
    if (!previous || (previous.x === point.x && previous.y === point.y)) return [];
    return [
      {
        after: { x: point.x, y: point.y },
        before: { x: previous.x, y: previous.y },
        delta: { x: point.x - previous.x, y: point.y - previous.y },
        pointId: point.id,
      },
    ];
  });

  const beforeParameters = new Map(
    mapSketchSolverParameters(before.sketch).map((parameter) => [parameter.id, parameter]),
  );
  const changedParameters = mapSketchSolverParameters(after.sketch).flatMap((parameter) => {
    if (parameter.kind !== "entityScalar") return [];
    const previous = beforeParameters.get(parameter.id);
    if (!previous || previous.kind !== "entityScalar" || previous.value === parameter.value) {
      return [];
    }
    return [
      {
        after: parameter.value,
        before: previous.value,
        delta: parameter.value - previous.value,
        entityId: parameter.entityId,
        parameter: parameter.scalar,
        parameterId: parameter.id,
      },
    ];
  });

  return {
    changedParameters,
    movedPoints,
    recovery: recoveryGuidance(diagnostics),
  };
}

function recoveryGuidance(
  diagnostics: readonly DomainDiagnostic[],
): readonly AgentRecoveryGuidance[] {
  const guidance: AgentRecoveryGuidance[] = [];
  const seen = new Set<string>();
  const append = (item: AgentRecoveryGuidance, key: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    guidance.push(item);
  };

  for (const diagnostic of diagnostics) {
    if (diagnostic.repair) {
      const repair: Schema.Schema.Type<typeof AgentExecutableRepairSchema> = {
        command: {
          payload: {
            selection: diagnostic.repair.command.selection,
          },
          type: "deleteSelection",
        },
        label: diagnostic.repair.label,
        ...(diagnostic.repair.tone ? { tone: diagnostic.repair.tone } : {}),
      };
      append(
        {
          action: "applyKnownRepair",
          diagnosticCode: diagnostic.code,
          repair,
        },
        `repair:${diagnostic.code}:${JSON.stringify(repair)}`,
      );
    }
    for (const target of diagnosticTargets(diagnostic)) {
      append(
        {
          action: "inspect",
          diagnosticCode: diagnostic.code,
          target,
        },
        `inspect:${diagnostic.code}:${target.kind}:${target.id}`,
      );
    }
  }
  return guidance;
}

function diagnosticTargets(diagnostic: DomainDiagnostic): readonly AgentRecoveryTarget[] {
  const targets: AgentRecoveryTarget[] = [];
  if (diagnostic.constraintId) {
    targets.push({ id: diagnostic.constraintId, kind: "constraint" });
  }
  if (diagnostic.dimensionId) {
    targets.push({ id: diagnostic.dimensionId, kind: "dimension" });
  }
  if (diagnostic.entityId) {
    targets.push({ id: diagnostic.entityId, kind: "entity" });
  }
  if (diagnostic.pointId) {
    targets.push({ id: diagnostic.pointId, kind: "point" });
  }
  if (diagnostic.regionId) {
    targets.push({ id: diagnostic.regionId, kind: "region" });
  }
  return targets;
}
