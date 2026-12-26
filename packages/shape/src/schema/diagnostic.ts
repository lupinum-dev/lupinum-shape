import { Schema } from "effect";
import {
  ConstraintIdSchema,
  DimensionIdSchema,
  EntityIdSchema,
  PointIdSchema,
  RegionIdSchema,
  StrokeIdSchema,
} from "./ids";
import { SelectionRefSchema } from "./coreCommand";

export const diagnosticCodes = [
  "command.rejected",
  "constraint-conflict",
  "copy.external-constraint-omitted",
  "split.constraint-omitted",
  "merge.constraint-omitted",
  "merge.dimension-omitted",
  "copy.external-region-omitted",
  "duplicate-constraint-id",
  "duplicate-dimension-id",
  "duplicate-entity-id",
  "duplicate-point-id",
  "duplicate-region-id",
  "duplicate-stroke-id",
  "dimension-target-missing",
  "dimension-redundant",
  "duplicate-dimension-annotation",
  "edit-blocked",
  "fixed-geometry",
  "invalid-constraint-target",
  "invalid-document-schema",
  "invalid-document-title",
  "invalid-dimension-constraint",
  "invalid-dimension-value",
  "invalid-geometry",
  "invalid-parameter",
  "invalid-region",
  "invalid-stroke",
  "invalid-annotation",
  "duplicate-annotation-id",
  "mirror.constraint-omitted",
  "missing-constraint-target",
  "relation-not-solved",
  "edit.blocked_by_fixed",
  "edit.blocked_by_lock",
] as const;

export type DiagnosticCode = (typeof diagnosticCodes)[number];

export const DiagnosticCodeSchema = Schema.Literals(diagnosticCodes);

export const DiagnosticSeveritySchema = Schema.Literals(["error", "warning"]);

const KernelRepairCommandSchema = Schema.Struct({
  kind: Schema.Literal("deleteSelection"),
  selection: Schema.Array(SelectionRefSchema),
});

export const DiagnosticRepairSchema = Schema.Struct({
  command: KernelRepairCommandSchema,
  label: Schema.String,
  tone: Schema.optionalKey(Schema.Literals(["danger", "primary"])),
});

const DiagnosticBaseSchema = {
  severity: DiagnosticSeveritySchema,
  message: Schema.String,
  commandType: Schema.optionalKey(Schema.String),
  constraintId: Schema.optionalKey(ConstraintIdSchema),
  dimensionId: Schema.optionalKey(DimensionIdSchema),
  entityId: Schema.optionalKey(EntityIdSchema),
  pointId: Schema.optionalKey(PointIdSchema),
  regionId: Schema.optionalKey(RegionIdSchema),
  strokeId: Schema.optionalKey(StrokeIdSchema),
  repair: Schema.optionalKey(DiagnosticRepairSchema),
  code: DiagnosticCodeSchema,
};

export const DiagnosticSchema = Schema.Struct(DiagnosticBaseSchema);

export type DiagnosticSchema = Schema.Schema.Type<typeof DiagnosticSchema>;
