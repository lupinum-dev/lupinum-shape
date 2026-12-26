import { Schema } from "effect";
import {
  ConstraintTargetSchema,
  DimensionalSketchConstraintSchema,
  EntityConstraintTargetSchema,
  ParameterExpressionSchema,
  ParameterNameSchema,
  PresentationSchema,
  RegionFillSchema,
  RegionAreaSchema,
  AnnotationTextSchema,
  AnnotationPositionSchema,
  StrokeCapSchema,
  StrokeJoinSchema,
  ShapeDocumentSchema,
} from "./shapeDocument";
import { SketchPointSchema } from "./sketchPoint";
import {
  ConstraintIdSchema,
  DimensionIdSchema,
  EntityIdSchema,
  PointIdSchema,
  RegionIdSchema,
  StrokeIdSchema,
  AnnotationIdSchema,
} from "./ids";
import { entityExportRoles, nodeKinds } from "../model/entity";
import { handleKinds } from "../model/selection";
import { linearDimensionModes } from "../model/constraint";

const FiniteNumberSchema = Schema.Finite;

const EntityIdRefSchema = EntityIdSchema;
const ConstraintIdRefSchema = ConstraintIdSchema;
const DimensionIdRefSchema = DimensionIdSchema;
const PointIdRefSchema = PointIdSchema;

export const PointPlacementSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("new"), point: SketchPointSchema }),
  Schema.Struct({ kind: Schema.Literal("existing"), pointId: PointIdRefSchema }),
]);

const EntityExportRoleSchema = Schema.Literals(entityExportRoles);
const LinearDimensionModeSchema = Schema.Literals(linearDimensionModes);
const NodeKindSchema = Schema.Literals(nodeKinds);
const BatchGeometricConstraintTypeSchema = Schema.Literals([
  "alignHorizontal",
  "alignVertical",
  "coincident",
  "concentric",
  "equal",
  "fixed",
  "horizontal",
  "parallel",
  "perpendicular",
  "smooth",
  "symmetric",
  "tangent",
  "vertical",
]);

export const EntitySelectionRefSchema = Schema.Struct({
  kind: Schema.Literal("entity"),
  entityId: EntityIdRefSchema,
});

export const PointSelectionRefSchema = Schema.Struct({
  kind: Schema.Literal("point"),
  pointId: PointIdRefSchema,
});

export const HandleSelectionRefSchema = Schema.Struct({
  kind: Schema.Literal("handle"),
  entityId: EntityIdRefSchema,
  handle: Schema.Literals(handleKinds),
});

export const EntityNodeRefSchema = Schema.Struct({
  kind: Schema.Literal("node"),
  entityId: EntityIdRefSchema,
  node: NodeKindSchema,
});

export const DimensionSelectionRefSchema = Schema.Struct({
  kind: Schema.Literal("dimension"),
  dimensionId: DimensionIdRefSchema,
});

export const ConstraintSelectionRefSchema = Schema.Struct({
  kind: Schema.Literal("constraint"),
  constraintId: ConstraintIdRefSchema,
});

export const SelectionRefSchema = Schema.Union([
  EntitySelectionRefSchema,
  PointSelectionRefSchema,
  HandleSelectionRefSchema,
  DimensionSelectionRefSchema,
  ConstraintSelectionRefSchema,
]);

const AddDimensionInputSchema = Schema.Struct({
  constraint: DimensionalSketchConstraintSchema,
  dimensionId: DimensionIdRefSchema,
  name: Schema.optionalKey(ParameterNameSchema),
  expression: Schema.optionalKey(ParameterExpressionSchema),
});

const AddGeometricConstraintInputSchema = Schema.Union([
  Schema.Struct({
    type: BatchGeometricConstraintTypeSchema,
    targets: Schema.Array(ConstraintTargetSchema),
  }),
  Schema.Struct({
    type: Schema.Literal("rotational"),
    targets: Schema.Array(ConstraintTargetSchema),
    angle: FiniteNumberSchema,
  }),
]);

const LineAxisConstraintInputSchema = Schema.Struct({
  axis: Schema.Literals(["horizontal", "vertical"]),
  entityId: EntityIdRefSchema,
});

function payload<Fields extends Schema.Struct.Fields>(fields: Fields) {
  return Schema.Struct(fields);
}

function command<T extends string, Fields extends Schema.Struct.Fields>(type: T, fields: Fields) {
  const PayloadSchema = payload(fields);
  return Schema.Struct({
    type: Schema.Literal(type),
    payload: PayloadSchema,
  });
}

export const CreateArcCommandSchema = command("createArc", {
  center: PointPlacementSchema,
  construction: Schema.Boolean,
  end: PointPlacementSchema,
  exportRole: Schema.optionalKey(EntityExportRoleSchema),
  start: PointPlacementSchema,
  sweepDirection: Schema.Literals(["negative", "positive"]),
});

export const CreateBezierCommandSchema = command("createBezier", {
  construction: Schema.Boolean,
  control1: PointPlacementSchema,
  control2: PointPlacementSchema,
  end: PointPlacementSchema,
  exportRole: Schema.optionalKey(EntityExportRoleSchema),
  start: PointPlacementSchema,
});

export const ReplaceCurveCommandSchema = command("replaceCurve", {
  entityId: EntityIdRefSchema,
  with: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("line") }),
    Schema.Struct({
      kind: Schema.Literal("arc"),
      center: SketchPointSchema,
      sweepDirection: Schema.Literals(["negative", "positive"]),
    }),
  ]),
});

export const CreateCircleCommandSchema = command("createCircle", {
  center: PointPlacementSchema,
  construction: Schema.Boolean,
  exportRole: Schema.optionalKey(EntityExportRoleSchema),
  radius: FiniteNumberSchema,
});

export const CreateLineCommandSchema = command("createLine", {
  infinite: Schema.optionalKey(Schema.Boolean),
  closeToEntityId: Schema.optionalKey(EntityIdRefSchema),
  construction: Schema.Boolean,
  end: PointPlacementSchema,
  exportRole: Schema.optionalKey(EntityExportRoleSchema),
  inferredConstraintType: Schema.optionalKey(
    Schema.Union([Schema.Literal("horizontal"), Schema.Literal("vertical")]),
  ),
  previousEntityId: Schema.optionalKey(EntityIdRefSchema),
  selectCreatedWithEntityIds: Schema.optionalKey(Schema.Array(EntityIdRefSchema)),
  start: PointPlacementSchema,
});

export const CreateRectangleCommandSchema = command("createRectangle", {
  construction: Schema.Boolean,
  exportRole: Schema.optionalKey(EntityExportRoleSchema),
  first: PointPlacementSchema,
  second: PointPlacementSchema,
});

export const CreateGoldenLayoutCommandSchema = command("createGoldenLayout", {
  corner: SketchPointSchema,
  width: Schema.Finite.check(Schema.isGreaterThan(0)),
  toward: Schema.Struct({ x: Schema.Literals([1, -1]), y: Schema.Literals([1, -1]) }),
  levels: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(12)),
  ),
  name: Schema.optionalKey(ParameterNameSchema),
});

export const SplitEdgeCommandSchema = command("splitEdge", {
  entityId: EntityIdRefSchema,
  parameter: FiniteNumberSchema,
  splitPointId: Schema.optionalKey(PointIdRefSchema),
});
export const MergePointsCommandSchema = command("mergePoints", {
  keep: PointIdRefSchema,
  remove: PointIdRefSchema,
});
export const JoinEndpointsCommandSchema = command("joinEndpoints", {
  first: EntityNodeRefSchema,
  second: EntityNodeRefSchema,
});
export const OffsetContourCommandSchema = command("offsetContour", {
  distance: FiniteNumberSchema,
  seedEntityId: EntityIdRefSchema,
  side: Schema.Literals(["inward", "left", "outward", "right"]),
});
export const ModifyLineCommandSchema = command("modifyLine", {
  operation: Schema.Literals(["extend", "trim"]),
  pickParameter: FiniteNumberSchema,
  targetEntityId: EntityIdRefSchema,
});
export const CreateAnnotationCommandSchema = command("createAnnotation", {
  target: PointIdSchema,
  text: AnnotationTextSchema,
  at: AnnotationPositionSchema,
});
export const SetAnnotationCommandSchema = command("setAnnotation", {
  annotationId: AnnotationIdSchema,
  text: Schema.optionalKey(AnnotationTextSchema),
  at: Schema.optionalKey(AnnotationPositionSchema),
});
export const DeleteAnnotationCommandSchema = command("deleteAnnotation", {
  annotationId: AnnotationIdSchema,
});

export const CreateStrokeCommandSchema = command("createStroke", {
  seedEntityId: EntityIdSchema,
  width: Schema.Finite.check(Schema.isGreaterThan(0)),
  expression: Schema.optionalKey(ParameterExpressionSchema),
  cap: Schema.optionalKey(StrokeCapSchema),
  join: Schema.optionalKey(StrokeJoinSchema),
  paint: Schema.optionalKey(RegionFillSchema),
});
export const SetStrokeCommandSchema = command("setStroke", {
  strokeId: StrokeIdSchema,
  width: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThan(0))),
  expression: Schema.optionalKey(Schema.NullOr(ParameterExpressionSchema)),
  cap: Schema.optionalKey(StrokeCapSchema),
  join: Schema.optionalKey(StrokeJoinSchema),
  paint: Schema.optionalKey(RegionFillSchema),
});
export const DeleteStrokeCommandSchema = command("deleteStroke", { strokeId: StrokeIdSchema });

const RegionIntentPayloadSchema = Schema.Union([
  Schema.Struct({
    area: RegionAreaSchema,
    fill: Schema.optionalKey(RegionFillSchema),
    fillRule: Schema.optionalKey(Schema.Literals(["evenodd", "nonzero"])),
    holeSeedEntityIds: Schema.optionalKey(Schema.Array(EntityIdRefSchema)),
    outerSeedDirection: Schema.optionalKey(Schema.Literals(["forward", "reverse"])),
    outerSeedEntityId: Schema.optionalKey(EntityIdRefSchema),
  }),
  Schema.Struct({
    fill: Schema.optionalKey(RegionFillSchema),
    fillRule: Schema.Literals(["evenodd", "nonzero"]),
    holeSeedEntityIds: Schema.Array(EntityIdRefSchema),
    outerSeedDirection: Schema.optionalKey(Schema.Literals(["forward", "reverse"])),
    outerSeedEntityId: EntityIdRefSchema,
  }),
]);
export const CreateRegionCommandSchema = Schema.Struct({
  type: Schema.Literal("createRegion"),
  payload: RegionIntentPayloadSchema,
});
export const SetRegionIntentCommandSchema = Schema.Struct({
  type: Schema.Literal("setRegionIntent"),
  payload: Schema.Union([
    Schema.Struct({ ...RegionIntentPayloadSchema.members[0].fields, regionId: RegionIdSchema }),
    Schema.Struct({ ...RegionIntentPayloadSchema.members[1].fields, regionId: RegionIdSchema }),
  ]),
});
export const DeleteRegionCommandSchema = command("deleteRegion", { regionId: RegionIdSchema });

export const AddAngleDimensionCommandSchema = command("addAngleDimension", {
  firstLineId: EntityIdRefSchema,
  role: Schema.Literals(["driving", "reference", "reference-if-redundant"]),
  secondLineId: EntityIdRefSchema,
});

export const AddDimensionsCommandSchema = command("addDimensions", {
  additions: Schema.Array(AddDimensionInputSchema),
  label: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  selection: Schema.optionalKey(Schema.Array(SelectionRefSchema)),
});

export const AddLineDimensionsCommandSchema = command("addLineDimensions", {
  dimensions: Schema.Array(
    Schema.Struct({
      lineId: EntityIdRefSchema,
      mode: LinearDimensionModeSchema,
    }),
  ),
  label: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  role: Schema.Literals(["driving", "reference", "reference-if-redundant"]),
  selection: Schema.optionalKey(Schema.Array(SelectionRefSchema)),
});

export const AddGeometricConstraintsCommandSchema = command("addGeometricConstraints", {
  additions: Schema.Array(AddGeometricConstraintInputSchema),
  label: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  selection: Schema.optionalKey(Schema.Array(SelectionRefSchema)),
});

export const ApplyFixedConstraintCommandSchema = command("applyFixedConstraint", {
  entityIds: Schema.Array(EntityIdRefSchema),
  selection: Schema.optionalKey(Schema.Array(SelectionRefSchema)),
});

export const AddLinearDimensionCommandSchema = command("addLinearDimension", {
  first: PointSelectionRefSchema,
  mode: LinearDimensionModeSchema,
  role: Schema.Literals(["driving", "reference", "reference-if-redundant"]),
  second: PointSelectionRefSchema,
});

export const AddRadialDimensionCommandSchema = command("addRadialDimension", {
  entityId: EntityIdRefSchema,
  role: Schema.Literals(["driving", "reference", "reference-if-redundant"]),
});

export const ApplyCoincidentConstraintCommandSchema = command("applyCoincidentConstraint", {
  first: PointSelectionRefSchema,
  second: PointSelectionRefSchema,
});

export const ApplySymmetricConstraintCommandSchema = command("applySymmetricConstraint", {
  first: PointSelectionRefSchema,
  second: PointSelectionRefSchema,
  axis: EntityConstraintTargetSchema,
});

export const ApplyConcentricConstraintCommandSchema = command("applyConcentricConstraint", {
  entityIds: Schema.Array(EntityIdRefSchema),
});

export const ApplyContinuityConstraintCommandSchema = command("applyContinuityConstraint", {
  continuity: Schema.Literals(["smooth", "tangent"]),
  first: EntityNodeRefSchema,
  second: EntityNodeRefSchema,
});

export const ApplyEqualLineConstraintCommandSchema = command("applyEqualLineConstraint", {
  firstLineId: EntityIdRefSchema,
  secondLineId: EntityIdRefSchema,
});

export const ApplyEqualRadiusConstraintCommandSchema = command("applyEqualRadiusConstraint", {
  firstEntityId: EntityIdRefSchema,
  secondEntityId: EntityIdRefSchema,
});

export const ApplyLineAxisConstraintCommandSchema = command("applyLineAxisConstraint", {
  axis: Schema.Literals(["horizontal", "vertical"]),
  entityIds: Schema.Array(EntityIdRefSchema),
});

export const ApplyLineAxisConstraintsCommandSchema = command("applyLineAxisConstraints", {
  constraints: Schema.Array(LineAxisConstraintInputSchema),
});

export const ApplyLineRelationConstraintCommandSchema = command("applyLineRelationConstraint", {
  firstLineId: EntityIdRefSchema,
  relation: Schema.Literals(["parallel", "perpendicular"]),
  secondLineId: EntityIdRefSchema,
});

export const DeleteSelectionCommandSchema = command("deleteSelection", {
  selection: Schema.Array(SelectionRefSchema),
});

export const CopyEntitiesCommandSchema = command("copyEntities", {
  basePoint: SketchPointSchema,
  entityIds: Schema.Array(EntityIdRefSchema),
  targetPoint: SketchPointSchema,
});

export const EditDimensionCommandSchema = command("editDimension", {
  dimensionId: DimensionIdRefSchema,
  preferredNode: Schema.optionalKey(EntityNodeRefSchema),
  value: FiniteNumberSchema,
});

export const SetDimensionParameterCommandSchema = command("setDimensionParameter", {
  dimensionId: DimensionIdRefSchema,
  /** New parameter name; null removes it; omitted keeps it. */
  name: Schema.optionalKey(Schema.Union([ParameterNameSchema, Schema.Null])),
  /** Number or formula such as `gap * 2`; null removes the formula; omitted keeps it. */
  expression: Schema.optionalKey(Schema.Union([ParameterExpressionSchema, Schema.Null])),
});

export const SetParameterCommandSchema = command("setParameter", {
  name: ParameterNameSchema,
  /** Number or formula over other table parameters; null removes the parameter. */
  expression: Schema.Union([ParameterExpressionSchema, Schema.Null]),
});

export const SetCornersCommandSchema = command("setCorners", {
  pointIds: Schema.Array(PointIdRefSchema).check(Schema.isMinLength(1)),
  /** Radius as a number or a formula (`corner`, `corner + gap`); null makes the corners sharp. */
  expression: Schema.Union([ParameterExpressionSchema, Schema.Null]),
});

export const MirrorEntitiesCommandSchema = command("mirrorEntities", {
  axisEntityId: EntityIdRefSchema,
  sourceEntityIds: Schema.Array(EntityIdRefSchema),
  linked: Schema.optional(Schema.Boolean),
});

export const MoveSelectionCommandSchema = command("moveSelection", {
  basePoint: SketchPointSchema,
  selection: Schema.Array(SelectionRefSchema),
  targetPoint: SketchPointSchema,
});

export const RotateEntitiesCommandSchema = command("rotateEntities", {
  angleRadians: FiniteNumberSchema,
  basePoint: SketchPointSchema,
  entityIds: Schema.Array(EntityIdRefSchema),
});

export const ScaleEntitiesCommandSchema = command("scaleEntities", {
  basePoint: SketchPointSchema,
  entityIds: Schema.Array(EntityIdRefSchema),
  factor: FiniteNumberSchema,
});

export const RenameEntityCommandSchema = command("renameEntity", {
  entityId: EntityIdRefSchema,
  label: Schema.String,
});

export const SetEntityConstructionCommandSchema = command("setEntityConstruction", {
  construction: Schema.Boolean,
  entityIds: Schema.Array(EntityIdRefSchema),
});

export const SetPointLockedCommandSchema = command("setPointLocked", {
  locked: Schema.Boolean,
  pointIds: Schema.Array(PointIdRefSchema),
});

export const SetPresentationCommandSchema = command("setPresentation", {
  presentation: Schema.NullOr(PresentationSchema),
});
export const SetDimensionSheetCommandSchema = command("setDimensionSheet", {
  dimensionId: DimensionIdSchema,
  offset: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  hidden: Schema.optionalKey(Schema.Boolean),
});

export const RenameDocumentCommandSchema = command("renameDocument", {
  title: Schema.String,
});

export const ReplaceDocumentCommandSchema = command("replaceDocument", {
  document: ShapeDocumentSchema,
  label: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  selection: Schema.optionalKey(Schema.Array(SelectionRefSchema)),
});

export const CoreCommandSchema = Schema.Union([
  CreateArcCommandSchema,
  CreateBezierCommandSchema,
  ReplaceCurveCommandSchema,
  CreateCircleCommandSchema,
  CreateLineCommandSchema,
  CreateRectangleCommandSchema,
  CreateGoldenLayoutCommandSchema,
  SplitEdgeCommandSchema,
  JoinEndpointsCommandSchema,
  MergePointsCommandSchema,
  OffsetContourCommandSchema,
  ModifyLineCommandSchema,
  CreateAnnotationCommandSchema,
  SetAnnotationCommandSchema,
  DeleteAnnotationCommandSchema,
  CreateStrokeCommandSchema,
  SetStrokeCommandSchema,
  DeleteStrokeCommandSchema,
  CreateRegionCommandSchema,
  SetRegionIntentCommandSchema,
  DeleteRegionCommandSchema,
  AddAngleDimensionCommandSchema,
  AddDimensionsCommandSchema,
  AddLineDimensionsCommandSchema,
  AddGeometricConstraintsCommandSchema,
  ApplyFixedConstraintCommandSchema,
  AddLinearDimensionCommandSchema,
  AddRadialDimensionCommandSchema,
  ApplyCoincidentConstraintCommandSchema,
  ApplySymmetricConstraintCommandSchema,
  ApplyConcentricConstraintCommandSchema,
  ApplyContinuityConstraintCommandSchema,
  ApplyEqualLineConstraintCommandSchema,
  ApplyEqualRadiusConstraintCommandSchema,
  ApplyLineAxisConstraintCommandSchema,
  ApplyLineAxisConstraintsCommandSchema,
  ApplyLineRelationConstraintCommandSchema,
  DeleteSelectionCommandSchema,
  CopyEntitiesCommandSchema,
  EditDimensionCommandSchema,
  SetDimensionParameterCommandSchema,
  SetParameterCommandSchema,
  SetCornersCommandSchema,
  MirrorEntitiesCommandSchema,
  MoveSelectionCommandSchema,
  RotateEntitiesCommandSchema,
  ScaleEntitiesCommandSchema,
  RenameEntityCommandSchema,
  SetEntityConstructionCommandSchema,
  SetPointLockedCommandSchema,
  SetPresentationCommandSchema,
  SetDimensionSheetCommandSchema,
  RenameDocumentCommandSchema,
  ReplaceDocumentCommandSchema,
]);

export type CoreCommandSchema = (typeof CoreCommandSchema.members)[number]["Type"];
