import { Schema } from "effect";
import {
  ExportSettingsSchema,
  PresentationSchema,
  DocumentTitleSchema,
  ShapeDocumentSchema,
  SketchConstraintSchema,
  SketchDimensionSchema,
  SketchEntitySchema,
  SketchParameterSchema,
  SketchPointRecordSchema,
  SketchRegionSchema,
  SketchStrokeSchema,
  SketchAnnotationSchema,
} from "./shapeDocument";
import {
  ConstraintIdSchema,
  DimensionIdSchema,
  EntityIdSchema,
  PointIdSchema,
  RegionIdSchema,
  StrokeIdSchema,
  AnnotationIdSchema,
} from "./ids";

const NonEmptyStringSchema = Schema.String.check(Schema.isMinLength(1));
const EntityIdRefSchema = EntityIdSchema;
const ConstraintIdRefSchema = ConstraintIdSchema;
const DimensionIdRefSchema = DimensionIdSchema;
const PointIdRefSchema = PointIdSchema;

const PositionSchema = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));

export const EntityAddPatchSchema = Schema.Struct({
  kind: Schema.Literal("entityAdd"),
  entity: SketchEntitySchema,
  position: Schema.optionalKey(PositionSchema),
});

export const EntityRemovePatchSchema = Schema.Struct({
  kind: Schema.Literal("entityRemove"),
  entityId: EntityIdRefSchema,
  before: SketchEntitySchema,
});

export const EntityReplacePatchSchema = Schema.Struct({
  kind: Schema.Literal("entityReplace"),
  entityId: EntityIdRefSchema,
  before: SketchEntitySchema,
  after: SketchEntitySchema,
});

export const PointAddPatchSchema = Schema.Struct({
  kind: Schema.Literal("pointAdd"),
  point: SketchPointRecordSchema,
  position: Schema.optionalKey(PositionSchema),
});

export const PointRemovePatchSchema = Schema.Struct({
  kind: Schema.Literal("pointRemove"),
  pointId: PointIdRefSchema,
  before: SketchPointRecordSchema,
});

export const PointReplacePatchSchema = Schema.Struct({
  kind: Schema.Literal("pointReplace"),
  pointId: PointIdRefSchema,
  before: SketchPointRecordSchema,
  after: SketchPointRecordSchema,
});

export const ConstraintAddPatchSchema = Schema.Struct({
  kind: Schema.Literal("constraintAdd"),
  constraint: SketchConstraintSchema,
  position: Schema.optionalKey(PositionSchema),
});

export const ConstraintRemovePatchSchema = Schema.Struct({
  kind: Schema.Literal("constraintRemove"),
  constraintId: ConstraintIdRefSchema,
  before: SketchConstraintSchema,
});

export const ConstraintReplacePatchSchema = Schema.Struct({
  kind: Schema.Literal("constraintReplace"),
  constraintId: ConstraintIdRefSchema,
  before: SketchConstraintSchema,
  after: SketchConstraintSchema,
});

export const DimensionAddPatchSchema = Schema.Struct({
  kind: Schema.Literal("dimensionAdd"),
  dimension: SketchDimensionSchema,
  position: Schema.optionalKey(PositionSchema),
});

export const DimensionRemovePatchSchema = Schema.Struct({
  kind: Schema.Literal("dimensionRemove"),
  dimensionId: DimensionIdRefSchema,
  before: SketchDimensionSchema,
});

export const DimensionReplacePatchSchema = Schema.Struct({
  kind: Schema.Literal("dimensionReplace"),
  dimensionId: DimensionIdRefSchema,
  before: SketchDimensionSchema,
  after: SketchDimensionSchema,
});
export const StrokeAddPatchSchema = Schema.Struct({
  kind: Schema.Literal("strokeAdd"),
  stroke: SketchStrokeSchema,
  position: Schema.optionalKey(PositionSchema),
});
export const StrokeRemovePatchSchema = Schema.Struct({
  kind: Schema.Literal("strokeRemove"),
  strokeId: StrokeIdSchema,
  before: SketchStrokeSchema,
  /** Undo of the first addition restores the absent optional array. */
  removeArrayIfEmpty: Schema.optionalKey(Schema.Boolean),
});
export const StrokeReplacePatchSchema = Schema.Struct({
  kind: Schema.Literal("strokeReplace"),
  strokeId: StrokeIdSchema,
  before: SketchStrokeSchema,
  after: SketchStrokeSchema,
});

export const AnnotationAddPatchSchema = Schema.Struct({
  kind: Schema.Literal("annotationAdd"),
  annotation: SketchAnnotationSchema,
  position: Schema.optionalKey(PositionSchema),
});
export const AnnotationRemovePatchSchema = Schema.Struct({
  kind: Schema.Literal("annotationRemove"),
  annotationId: AnnotationIdSchema,
  before: SketchAnnotationSchema,
  /** Undo of the first addition restores the absent optional array. */
  removeArrayIfEmpty: Schema.optionalKey(Schema.Boolean),
});
export const AnnotationReplacePatchSchema = Schema.Struct({
  kind: Schema.Literal("annotationReplace"),
  annotationId: AnnotationIdSchema,
  before: SketchAnnotationSchema,
  after: SketchAnnotationSchema,
});

export const RegionAddPatchSchema = Schema.Struct({
  kind: Schema.Literal("regionAdd"),
  region: SketchRegionSchema,
  position: Schema.optionalKey(PositionSchema),
});
export const RegionRemovePatchSchema = Schema.Struct({
  kind: Schema.Literal("regionRemove"),
  regionId: RegionIdSchema,
  before: SketchRegionSchema,
});
export const RegionReplacePatchSchema = Schema.Struct({
  kind: Schema.Literal("regionReplace"),
  regionId: RegionIdSchema,
  before: SketchRegionSchema,
  after: SketchRegionSchema,
});

export const ParametersReplacePatchSchema = Schema.Struct({
  kind: Schema.Literal("parametersReplace"),
  before: Schema.Array(SketchParameterSchema),
  after: Schema.Array(SketchParameterSchema),
});

export const DomainPatchSchema = Schema.Union([
  PointAddPatchSchema,
  PointRemovePatchSchema,
  PointReplacePatchSchema,
  EntityAddPatchSchema,
  EntityRemovePatchSchema,
  EntityReplacePatchSchema,
  ConstraintAddPatchSchema,
  ConstraintRemovePatchSchema,
  ConstraintReplacePatchSchema,
  DimensionAddPatchSchema,
  DimensionRemovePatchSchema,
  DimensionReplacePatchSchema,
  AnnotationAddPatchSchema,
  AnnotationRemovePatchSchema,
  AnnotationReplacePatchSchema,
  StrokeAddPatchSchema,
  StrokeRemovePatchSchema,
  StrokeReplacePatchSchema,
  RegionAddPatchSchema,
  RegionRemovePatchSchema,
  RegionReplacePatchSchema,
  ParametersReplacePatchSchema,
]);

export const DocumentTitleSetPatchSchema = Schema.Struct({
  kind: Schema.Literal("documentTitleSet"),
  before: DocumentTitleSchema,
  after: DocumentTitleSchema,
});

export const DocumentExportSettingsSetPatchSchema = Schema.Struct({
  kind: Schema.Literal("documentExportSettingsSet"),
  before: ExportSettingsSchema,
  after: ExportSettingsSchema,
});

export const DocumentReplacePatchSchema = Schema.Struct({
  kind: Schema.Literal("documentReplace"),
  before: ShapeDocumentSchema,
  after: ShapeDocumentSchema,
});

export const DocumentPresentationSetPatchSchema = Schema.Struct({
  kind: Schema.Literal("documentPresentationSet"),
  before: Schema.NullOr(PresentationSchema),
  after: Schema.NullOr(PresentationSchema),
});

export const DocumentPatchSchema = Schema.Union([
  DocumentPresentationSetPatchSchema,
  DocumentTitleSetPatchSchema,
  DocumentExportSettingsSetPatchSchema,
  DocumentReplacePatchSchema,
]);

export const CoreTransactionSchema: Schema.Struct<{
  readonly commandId: typeof NonEmptyStringSchema;
  readonly commandType: typeof NonEmptyStringSchema;
  readonly label: typeof Schema.String;
  readonly patches: Schema.$Array<typeof DomainPatchSchema>;
  readonly inversePatches: Schema.$Array<typeof DomainPatchSchema>;
  readonly documentPatches: Schema.$Array<typeof DocumentPatchSchema>;
  readonly inverseDocumentPatches: Schema.$Array<typeof DocumentPatchSchema>;
  readonly beforeSketchIdSignature: typeof Schema.String;
  readonly afterSketchIdSignature: typeof Schema.String;
  readonly changedEntityIds: Schema.$Array<typeof EntityIdRefSchema>;
  readonly changedConstraintIds: Schema.$Array<typeof ConstraintIdRefSchema>;
  readonly changedDimensionIds: Schema.$Array<typeof DimensionIdRefSchema>;
  readonly changedPointIds: Schema.$Array<typeof PointIdRefSchema>;
  readonly changedRegionIds: Schema.$Array<typeof RegionIdSchema>;
  readonly changedAnnotationIds: Schema.optionalKey<Schema.$Array<typeof AnnotationIdSchema>>;
  readonly changedStrokeIds: Schema.optionalKey<Schema.$Array<typeof StrokeIdSchema>>;
}> = Schema.Struct({
  commandId: NonEmptyStringSchema,
  commandType: NonEmptyStringSchema,
  label: Schema.String,
  patches: Schema.Array(DomainPatchSchema),
  inversePatches: Schema.Array(DomainPatchSchema),
  documentPatches: Schema.Array(DocumentPatchSchema),
  inverseDocumentPatches: Schema.Array(DocumentPatchSchema),
  beforeSketchIdSignature: Schema.String,
  afterSketchIdSignature: Schema.String,
  changedEntityIds: Schema.Array(EntityIdRefSchema),
  changedConstraintIds: Schema.Array(ConstraintIdRefSchema),
  changedDimensionIds: Schema.Array(DimensionIdRefSchema),
  changedPointIds: Schema.Array(PointIdRefSchema),
  changedRegionIds: Schema.Array(RegionIdSchema),
  changedAnnotationIds: Schema.optionalKey(Schema.Array(AnnotationIdSchema)),
  changedStrokeIds: Schema.optionalKey(Schema.Array(StrokeIdSchema)),
});

export type DomainPatch = Schema.Schema.Type<typeof DomainPatchSchema>;
export type DocumentPatch = Schema.Schema.Type<typeof DocumentPatchSchema>;
/** An interface, so declarations name it instead of writing out every patch. */
export interface CoreTransaction extends Schema.Schema.Type<typeof CoreTransactionSchema> {}

export function cloneCoreTransaction(transaction: CoreTransaction): CoreTransaction {
  return Schema.decodeUnknownSync(CoreTransactionSchema)(transaction);
}
