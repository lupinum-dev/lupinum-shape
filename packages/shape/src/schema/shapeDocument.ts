import { Schema } from "effect";
import {
  exportPaddingMin,
  exportPrecisionMax,
  exportPrecisionMin,
  shapeDocumentVersion,
} from "../model/documentConstants";
import { entityExportRoles, nodeKinds } from "../model/entity";
import {
  ConstraintIdSchema,
  DimensionIdSchema,
  DimensionalConstraintIdSchema,
  EntityIdSchema,
  PointIdSchema,
  RegionIdSchema,
  StrokeIdSchema,
  AnnotationIdSchema,
} from "./ids";
import { HexColorSchema } from "./colorSchema";
import { DeckSchema } from "./deckSchema";

export const DocumentTitleSchema = Schema.String.check(Schema.isMinLength(1));
const FiniteNumberSchema = Schema.Finite;
const PositiveFiniteNumberSchema = Schema.Finite.check(Schema.isGreaterThan(0));
export const ExportPrecisionSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: exportPrecisionMin, maximum: exportPrecisionMax }),
);
export const ExportPaddingSchema = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(exportPaddingMin),
);
export const ExportArtboardSchema = Schema.Struct({
  height: PositiveFiniteNumberSchema,
  width: PositiveFiniteNumberSchema,
  x: FiniteNumberSchema,
  y: FiniteNumberSchema,
});

const NodeKindSchema = Schema.Literals(nodeKinds);

export const EntityAppearanceSchema = Schema.Struct({
  stroke: Schema.optionalKey(Schema.Literals(["currentColor", "none"])),
  strokeWidth: Schema.optionalKey(
    Schema.Finite.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(1000)),
  ),
});

export { HexColorSchema };

export const GradientStopSchema = Schema.Struct({
  /** Position along the gradient, 0 at its start and 1 at its end. */
  offset: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(1)),
  color: HexColorSchema,
});

/** A linear gradient across the shape's box. */
export const LinearGradientSchema = Schema.Struct({
  type: Schema.Literal("linear"),
  /** Direction in degrees, as in CSS: 180 runs top to bottom, 90 left to right. */
  angle: Schema.Finite,
  stops: Schema.Array(GradientStopSchema).check(Schema.isMinLength(2)),
});

export const RegionFillSchema = Schema.Union([
  Schema.Literal("currentColor"),
  HexColorSchema,
  LinearGradientSchema,
]);

const EntityBaseSchema = {
  id: EntityIdSchema,
  appearance: Schema.optionalKey(EntityAppearanceSchema),
  construction: Schema.Boolean,
  exportRole: Schema.optionalKey(Schema.Literals(entityExportRoles)),
  hidden: Schema.optionalKey(Schema.Boolean),
  label: Schema.optionalKey(Schema.String),
  locked: Schema.optionalKey(Schema.Boolean),
};

export const LineEntitySchema = Schema.Struct({
  ...EntityBaseSchema,
  kind: Schema.Literal("line"),
  infinite: Schema.optionalKey(Schema.Literal(true)),
  startPointId: PointIdSchema,
  endPointId: PointIdSchema,
});

export const CircleEntitySchema = Schema.Struct({
  ...EntityBaseSchema,
  kind: Schema.Literal("circle"),
  centerPointId: PointIdSchema,
  radius: PositiveFiniteNumberSchema,
});

export const EllipseEntitySchema = Schema.Struct({
  ...EntityBaseSchema,
  kind: Schema.Literal("ellipse"),
  centerPointId: PointIdSchema,
  radiusX: PositiveFiniteNumberSchema,
  radiusY: PositiveFiniteNumberSchema,
});

export const ArcEntitySchema = Schema.Struct({
  ...EntityBaseSchema,
  kind: Schema.Literal("arc"),
  centerPointId: PointIdSchema,
  startPointId: PointIdSchema,
  endPointId: PointIdSchema,
  sweepDirection: Schema.Literals(["negative", "positive"]),
});

export const BezierEntitySchema = Schema.Struct({
  ...EntityBaseSchema,
  kind: Schema.Literal("bezier"),
  startPointId: PointIdSchema,
  control1PointId: PointIdSchema,
  control2PointId: PointIdSchema,
  endPointId: PointIdSchema,
});

export const SketchEntitySchema = Schema.Union([
  LineEntitySchema,
  CircleEntitySchema,
  EllipseEntitySchema,
  ArcEntitySchema,
  BezierEntitySchema,
]);

export const EntityConstraintTargetSchema = Schema.Struct({
  kind: Schema.Literal("entity"),
  entityId: EntityIdSchema,
});

export const NodeConstraintTargetSchema = Schema.Struct({
  kind: Schema.Literal("node"),
  entityId: EntityIdSchema,
  node: NodeKindSchema,
});

export const PointConstraintTargetSchema = Schema.Struct({
  kind: Schema.Literal("point"),
  pointId: PointIdSchema,
});

export const ConstraintTargetSchema = Schema.Union([
  EntityConstraintTargetSchema,
  NodeConstraintTargetSchema,
  PointConstraintTargetSchema,
]);

const oneEntityTarget = Schema.Tuple([EntityConstraintTargetSchema]);
const twoEntityTargets = Schema.Tuple([EntityConstraintTargetSchema, EntityConstraintTargetSchema]);
const twoPointTargets = Schema.Tuple([PointConstraintTargetSchema, PointConstraintTargetSchema]);
const twoNodeTargets = Schema.Tuple([NodeConstraintTargetSchema, NodeConstraintTargetSchema]);
const concentricTargets = Schema.Array(EntityConstraintTargetSchema).check(Schema.isMinLength(2));

export const GeometricSketchConstraintSchema = Schema.Union([
  Schema.Struct({
    id: ConstraintIdSchema,
    targets: oneEntityTarget,
    type: Schema.Literal("horizontal"),
  }),
  Schema.Struct({
    id: ConstraintIdSchema,
    targets: oneEntityTarget,
    type: Schema.Literal("vertical"),
  }),
  Schema.Struct({
    id: ConstraintIdSchema,
    targets: twoEntityTargets,
    type: Schema.Literal("parallel"),
  }),
  Schema.Struct({
    id: ConstraintIdSchema,
    targets: twoEntityTargets,
    type: Schema.Literal("perpendicular"),
  }),
  Schema.Struct({
    id: ConstraintIdSchema,
    targets: twoPointTargets,
    type: Schema.Literal("alignHorizontal"),
  }),
  Schema.Struct({
    id: ConstraintIdSchema,
    targets: twoPointTargets,
    type: Schema.Literal("alignVertical"),
  }),
  Schema.Struct({
    id: ConstraintIdSchema,
    targets: twoPointTargets,
    type: Schema.Literal("coincident"),
  }),
  Schema.Struct({
    id: ConstraintIdSchema,
    targets: concentricTargets,
    type: Schema.Literal("concentric"),
  }),
  Schema.Struct({
    id: ConstraintIdSchema,
    targets: twoEntityTargets,
    type: Schema.Literal("equal"),
  }),
  Schema.Struct({
    id: ConstraintIdSchema,
    targets: oneEntityTarget,
    type: Schema.Literal("fixed"),
  }),
  Schema.Struct({
    axis: EntityConstraintTargetSchema,
    counterparts: twoEntityTargets,
    id: ConstraintIdSchema,
    type: Schema.Literal("mirror"),
  }),
  Schema.Struct({
    id: ConstraintIdSchema,
    type: Schema.Literal("rotational"),
    points: Schema.Tuple([PointIdSchema, PointIdSchema]),
    center: PointIdSchema,
    // Radians, counter-clockwise in model coordinates: +π/2 maps (1, 0) to (0, 1).
    // Since model y increases downwards, this appears clockwise on screen.
    angle: FiniteNumberSchema,
  }),
  Schema.Struct({
    id: ConstraintIdSchema,
    type: Schema.Literal("symmetric"),
    points: Schema.Tuple([PointIdSchema, PointIdSchema]),
    axis: EntityConstraintTargetSchema,
  }),
  Schema.Struct({
    id: ConstraintIdSchema,
    targets: twoNodeTargets,
    type: Schema.Literal("smooth"),
  }),
  Schema.Struct({
    id: ConstraintIdSchema,
    targets: twoNodeTargets,
    type: Schema.Literal("tangent"),
  }),
]);

const drivingFields = { id: ConstraintIdSchema, mode: Schema.Literal("driving") };
const referenceFields = { id: ConstraintIdSchema, mode: Schema.Literal("reference") };

export const DrivingDimensionalSketchConstraintSchema = Schema.Union([
  Schema.Struct({
    ...drivingFields,
    targets: Schema.Tuple([PointConstraintTargetSchema, EntityConstraintTargetSchema]),
    type: Schema.Literal("pointLineDistance"),
    side: Schema.Literals([1, -1]),
    value: FiniteNumberSchema.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  Schema.Struct({
    ...drivingFields,
    targets: twoEntityTargets,
    type: Schema.Literal("angle"),
    value: FiniteNumberSchema,
  }),
  ...(["distance", "horizontalDistance", "verticalDistance"] as const).map((type) =>
    Schema.Struct({
      ...drivingFields,
      targets: twoPointTargets,
      type: Schema.Literal(type),
      value: FiniteNumberSchema,
    }),
  ),
  ...(["radius", "diameter"] as const).map((type) =>
    Schema.Struct({
      ...drivingFields,
      targets: oneEntityTarget,
      type: Schema.Literal(type),
      value: FiniteNumberSchema,
    }),
  ),
]);

export const ReferenceDimensionalSketchConstraintSchema = Schema.Union([
  Schema.Struct({
    ...referenceFields,
    targets: Schema.Tuple([PointConstraintTargetSchema, EntityConstraintTargetSchema]),
    type: Schema.Literal("pointLineDistance"),
    side: Schema.Literals([1, -1]),
  }),
  Schema.Struct({
    ...referenceFields,
    targets: twoEntityTargets,
    type: Schema.Literal("angle"),
  }),
  ...(["distance", "horizontalDistance", "verticalDistance"] as const).map((type) =>
    Schema.Struct({ ...referenceFields, targets: twoPointTargets, type: Schema.Literal(type) }),
  ),
  ...(["radius", "diameter"] as const).map((type) =>
    Schema.Struct({ ...referenceFields, targets: oneEntityTarget, type: Schema.Literal(type) }),
  ),
]);

export const DimensionalSketchConstraintSchema = Schema.Union([
  DrivingDimensionalSketchConstraintSchema,
  ReferenceDimensionalSketchConstraintSchema,
]);

export const SketchConstraintSchema = Schema.Union([
  GeometricSketchConstraintSchema,
  DimensionalSketchConstraintSchema,
]);

export const ParameterNameSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/),
  Schema.isMaxLength(64),
);

export const ParameterExpressionSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
);

export const DimensionSheetSchema = Schema.Struct({
  offset: Schema.optionalKey(Schema.Finite),
  hidden: Schema.optionalKey(Schema.Boolean),
});

export const SketchDimensionSchema = Schema.Struct({
  id: DimensionIdSchema,
  constraintId: DimensionalConstraintIdSchema,
  sheet: Schema.optionalKey(DimensionSheetSchema),
  /** Parameter name formulas use instead of the id, for example `gap`. */
  name: Schema.optionalKey(ParameterNameSchema),
  /** Formula that derives the driving value from other dimensions. */
  expression: Schema.optionalKey(ParameterExpressionSchema),
});

/**
 * A rounded corner at a point where two edges meet. The sketch keeps the sharp
 * corner; the rounding is derived when shapes are drawn and exported.
 */
export const PointCornerSchema = Schema.Struct({
  radius: PositiveFiniteNumberSchema,
  /** Formula the radius follows, for example `corner` or `corner + gap`. */
  expression: Schema.optionalKey(ParameterExpressionSchema),
});

export const SketchPointRecordSchema = Schema.Struct({
  id: PointIdSchema,
  corner: Schema.optionalKey(PointCornerSchema),
  locked: Schema.optionalKey(Schema.Boolean),
  x: FiniteNumberSchema,
  y: FiniteNumberSchema,
});

/** A value no single dimension owns, such as `corner` or `band`. */
export const SketchParameterSchema = Schema.Struct({
  name: ParameterNameSchema,
  expression: ParameterExpressionSchema,
});

export const LoopSeedSchema = Schema.Struct({
  entityId: EntityIdSchema,
  direction: Schema.optionalKey(Schema.Literals(["forward", "reverse"])),
});
const RegionAreaClauseSchema = Schema.Struct({
  inside: Schema.Array(LoopSeedSchema).check(Schema.isMinLength(1)),
  outside: Schema.Array(LoopSeedSchema),
});
export const RegionAreaSchema = Schema.Struct({
  ...RegionAreaClauseSchema.fields,
  alternatives: Schema.optionalKey(Schema.Array(RegionAreaClauseSchema)),
});

/** When area is present it alone defines the fill; classic outer/hole fields are ignored. */
export const SketchRegionSchema = Schema.Struct({
  area: Schema.optionalKey(RegionAreaSchema),
  fill: RegionFillSchema,
  fillRule: Schema.Literals(["evenodd", "nonzero"]),
  holeSeedEntityIds: Schema.Array(EntityIdSchema),
  id: RegionIdSchema,
  outerSeedDirection: Schema.optionalKey(Schema.Literals(["forward", "reverse"])),
  outerSeedEntityId: EntityIdSchema,
});

export const StrokeCapSchema = Schema.Literals(["butt", "round", "square"]);
export const StrokeJoinSchema = Schema.Literals(["miter", "round", "bevel"]);
export const SketchStrokeSchema = Schema.Struct({
  id: StrokeIdSchema,
  seedEntityId: EntityIdSchema,
  width: PositiveFiniteNumberSchema,
  expression: Schema.optionalKey(ParameterExpressionSchema),
  cap: StrokeCapSchema,
  join: StrokeJoinSchema,
  paint: RegionFillSchema,
});
export type SketchStrokeSchema = Schema.Schema.Type<typeof SketchStrokeSchema>;

export const AnnotationTextSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(120),
);
export const AnnotationPositionSchema = Schema.Struct({ x: Schema.Finite, y: Schema.Finite });
export const SketchAnnotationSchema = Schema.Struct({
  id: AnnotationIdSchema,
  text: AnnotationTextSchema,
  target: PointIdSchema,
  /** Offset from the target in sheet units, independent of mark scale. */
  at: AnnotationPositionSchema,
});
export type SketchAnnotationSchema = Schema.Schema.Type<typeof SketchAnnotationSchema>;

export const SketchStateSchema = Schema.Struct({
  annotations: Schema.optionalKey(Schema.Array(SketchAnnotationSchema)),
  strokes: Schema.optionalKey(Schema.Array(SketchStrokeSchema)),
  parameters: Schema.optionalKey(Schema.Array(SketchParameterSchema)),
  points: Schema.Array(SketchPointRecordSchema),
  constraints: Schema.Array(SketchConstraintSchema),
  dimensions: Schema.Array(SketchDimensionSchema),
  entities: Schema.Array(SketchEntitySchema),
  regions: Schema.Array(SketchRegionSchema),
});

export const ExportSettingsSchema = Schema.Struct({
  artboard: Schema.optionalKey(ExportArtboardSchema),
  includeConstruction: Schema.Boolean,
  includeSource: Schema.Boolean,
  padding: ExportPaddingSchema,
  precision: ExportPrecisionSchema,
});

const SheetTextSchema = Schema.String.check(Schema.isMaxLength(80));
const NonNegativeSchema = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

export const PresentationSchema = Schema.Struct({
  preset: Schema.optionalKey(Schema.Literals(["construction", "technical", "minimal", "night"])),
  /** Slide sets composed from tools on the mark; see deckSchema.ts. */
  decks: Schema.optionalKey(Schema.Array(DeckSchema)),
  sheet: Schema.optionalKey(
    Schema.Struct({
      background: Schema.optionalKey(HexColorSchema),
      margin: Schema.optionalKey(NonNegativeSchema),
      frame: Schema.optionalKey(
        Schema.Struct({
          kind: Schema.Literals(["none", "border", "title"]),
          title: Schema.optionalKey(SheetTextSchema),
          subtitle: Schema.optionalKey(SheetTextSchema),
          author: Schema.optionalKey(SheetTextSchema),
          date: Schema.optionalKey(SheetTextSchema),
        }),
      ),
    }),
  ),
  mark: Schema.optionalKey(
    Schema.Struct({
      mode: Schema.optionalKey(Schema.Literals(["solid", "ghost", "outline"])),
      /** null clears a preset colour override and restores the mark’s own fills. */
      color: Schema.optionalKey(Schema.NullOr(HexColorSchema)),
      ghostOpacity: Schema.optionalKey(
        Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
      ),
      outlineColor: Schema.optionalKey(HexColorSchema),
      outlineWidth: Schema.optionalKey(PositiveFiniteNumberSchema),
    }),
  ),
  guides: Schema.optionalKey(
    Schema.Struct({
      color: Schema.optionalKey(HexColorSchema),
      width: Schema.optionalKey(PositiveFiniteNumberSchema),
      dash: Schema.optionalKey(Schema.Literals(["solid", "dashed", "dotted"])),
      overshoot: Schema.optionalKey(NonNegativeSchema),
      centers: Schema.optionalKey(Schema.Boolean),
      centerlines: Schema.optionalKey(Schema.Boolean),
      outlines: Schema.optionalKey(Schema.Boolean),
      handles: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  dimensions: Schema.optionalKey(
    Schema.Struct({
      color: Schema.optionalKey(HexColorSchema),
      width: Schema.optionalKey(PositiveFiniteNumberSchema),
      strokeWidths: Schema.optionalKey(Schema.Boolean),
      overall: Schema.optionalKey(Schema.Boolean),
      arcAngles: Schema.optionalKey(Schema.Boolean),
      textColor: Schema.optionalKey(HexColorSchema),
      textSize: Schema.optionalKey(PositiveFiniteNumberSchema),
      font: Schema.optionalKey(Schema.Literals(["sans", "mono"])),
      terminator: Schema.optionalKey(
        Schema.Literals(["arrow", "openArrow", "tick", "dot", "none"]),
      ),
      terminatorSize: Schema.optionalKey(PositiveFiniteNumberSchema),
      extensionGap: Schema.optionalKey(NonNegativeSchema),
      extensionOvershoot: Schema.optionalKey(NonNegativeSchema),
      precision: Schema.optionalKey(
        Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: 6 })),
      ),
      unit: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8))),
      label: Schema.optionalKey(Schema.Literals(["value", "name", "nameValue", "formula"])),
    }),
  ),
  circleLabels: Schema.optionalKey(Schema.Literals(["none", "radius", "name", "ratio"])),
});
export type Presentation = Schema.Schema.Type<typeof PresentationSchema>;

export const ShapeDocumentSchema = Schema.Struct({
  presentation: Schema.optionalKey(PresentationSchema),
  exportSettings: ExportSettingsSchema,
  sketch: SketchStateSchema,
  title: DocumentTitleSchema,
  version: Schema.Literal(shapeDocumentVersion),
});

export type ShapeDocumentSchema = Schema.Schema.Type<typeof ShapeDocumentSchema>;
export type ExportSettingsSchema = Schema.Schema.Type<typeof ExportSettingsSchema>;
export type ExportArtboardSchema = Schema.Schema.Type<typeof ExportArtboardSchema>;
export type SketchStateSchema = Schema.Schema.Type<typeof SketchStateSchema>;
export type SketchEntitySchema = Schema.Schema.Type<typeof SketchEntitySchema>;
export type LineEntitySchema = Schema.Schema.Type<typeof LineEntitySchema>;
export type CircleEntitySchema = Schema.Schema.Type<typeof CircleEntitySchema>;
export type EllipseEntitySchema = Schema.Schema.Type<typeof EllipseEntitySchema>;
export type ArcEntitySchema = Schema.Schema.Type<typeof ArcEntitySchema>;
export type BezierEntitySchema = Schema.Schema.Type<typeof BezierEntitySchema>;
export type EntityAppearanceSchema = Schema.Schema.Type<typeof EntityAppearanceSchema>;
export type SketchConstraintSchema = Schema.Schema.Type<typeof SketchConstraintSchema>;
export type GeometricSketchConstraintSchema = Schema.Schema.Type<
  typeof GeometricSketchConstraintSchema
>;
export type DimensionalSketchConstraintSchema = Schema.Schema.Type<
  typeof DimensionalSketchConstraintSchema
>;
export type DrivingDimensionalSketchConstraintSchema = Schema.Schema.Type<
  typeof DrivingDimensionalSketchConstraintSchema
>;
export type ReferenceDimensionalSketchConstraintSchema = Schema.Schema.Type<
  typeof ReferenceDimensionalSketchConstraintSchema
>;
export type ConstraintTargetSchema = Schema.Schema.Type<typeof ConstraintTargetSchema>;
export type EntityConstraintTargetSchema = Schema.Schema.Type<typeof EntityConstraintTargetSchema>;
export type NodeConstraintTargetSchema = Schema.Schema.Type<typeof NodeConstraintTargetSchema>;
export type PointConstraintTargetSchema = Schema.Schema.Type<typeof PointConstraintTargetSchema>;
export type SketchDimensionSchema = Schema.Schema.Type<typeof SketchDimensionSchema>;
export type SketchPointRecordSchema = Schema.Schema.Type<typeof SketchPointRecordSchema>;
export type PointCornerSchema = Schema.Schema.Type<typeof PointCornerSchema>;
export type SketchParameterSchema = Schema.Schema.Type<typeof SketchParameterSchema>;
export type SketchRegionSchema = Schema.Schema.Type<typeof SketchRegionSchema>;
export type RegionFillSchema = Schema.Schema.Type<typeof RegionFillSchema>;
export type LinearGradientSchema = Schema.Schema.Type<typeof LinearGradientSchema>;

export type LoopSeed = Schema.Schema.Type<typeof LoopSeedSchema>;
export type RegionArea = Schema.Schema.Type<typeof RegionAreaSchema>;
