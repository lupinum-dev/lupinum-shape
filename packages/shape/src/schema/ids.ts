import { Schema, SchemaGetter } from "effect";
import {
  unsafeBrandConstraintId,
  unsafeBrandDimensionId,
  unsafeBrandDimensionalConstraintId,
  unsafeBrandEntityId,
  unsafeBrandPointId,
  unsafeBrandRegionId,
  unsafeBrandStrokeId,
  unsafeBrandAnnotationId,
  type AnnotationId,
  type StrokeId,
  type ConstraintId,
  type DimensionId,
  type DimensionalConstraintId,
  type EntityId,
  type PointId,
  type RegionId,
} from "../model/ids";

const NonEmptyIdSchema = Schema.String.check(Schema.isMinLength(1));

const EntityIdTypeSchema = Schema.declare<EntityId>(
  (value): value is EntityId => typeof value === "string" && value.length > 0,
  {
    identifier: "EntityId",
  },
);

const PointIdTypeSchema = Schema.declare<PointId>(
  (value): value is PointId => typeof value === "string" && value.length > 0,
  { identifier: "PointId" },
);

const ConstraintIdTypeSchema = Schema.declare<ConstraintId>(
  (value): value is ConstraintId => typeof value === "string" && value.length > 0,
  {
    identifier: "ConstraintId",
  },
);

const DimensionalConstraintIdTypeSchema = Schema.declare<DimensionalConstraintId>(
  (value): value is DimensionalConstraintId => typeof value === "string" && value.length > 0,
  {
    identifier: "DimensionalConstraintId",
  },
);

const DimensionIdTypeSchema = Schema.declare<DimensionId>(
  (value): value is DimensionId => typeof value === "string" && value.length > 0,
  {
    identifier: "DimensionId",
  },
);
const RegionIdTypeSchema = Schema.declare<RegionId>(
  (value): value is RegionId => typeof value === "string" && value.length > 0,
  { identifier: "RegionId" },
);

/**
 * Durable ID schemas validate the universal external invariant: IDs are
 * non-empty strings. Prefixes such as `e1` are generated-id conventions, not
 * durable JSON requirements; imported projects and command attempt fixtures can contain
 * stable human-readable IDs such as `line-1`.
 *
 * Decoding stamps IDs with the kernel's existing branded types. Do not use
 * `Schema.brand` here: that would create a second, incompatible brand system.
 */
export const EntityIdSchema = NonEmptyIdSchema.pipe(
  Schema.decodeTo(EntityIdTypeSchema, {
    decode: SchemaGetter.transform(unsafeBrandEntityId),
    encode: SchemaGetter.transform((id: EntityId): string => id),
  }),
);

export const PointIdSchema = NonEmptyIdSchema.pipe(
  Schema.decodeTo(PointIdTypeSchema, {
    decode: SchemaGetter.transform(unsafeBrandPointId),
    encode: SchemaGetter.transform((id: PointId): string => id),
  }),
);

export const ConstraintIdSchema = NonEmptyIdSchema.pipe(
  Schema.decodeTo(ConstraintIdTypeSchema, {
    decode: SchemaGetter.transform(unsafeBrandConstraintId),
    encode: SchemaGetter.transform((id: ConstraintId): string => id),
  }),
);

export const DimensionalConstraintIdSchema = ConstraintIdSchema.pipe(
  Schema.decodeTo(DimensionalConstraintIdTypeSchema, {
    decode: SchemaGetter.transform(unsafeBrandDimensionalConstraintId),
    encode: SchemaGetter.transform((id: DimensionalConstraintId): ConstraintId => id),
  }),
);

export const DimensionIdSchema = NonEmptyIdSchema.pipe(
  Schema.decodeTo(DimensionIdTypeSchema, {
    decode: SchemaGetter.transform(unsafeBrandDimensionId),
    encode: SchemaGetter.transform((id: DimensionId): string => id),
  }),
);
export const RegionIdSchema = NonEmptyIdSchema.pipe(
  Schema.decodeTo(RegionIdTypeSchema, {
    decode: SchemaGetter.transform(unsafeBrandRegionId),
    encode: SchemaGetter.transform((id: RegionId): string => id),
  }),
);

export const decodeEntityId = Schema.decodeUnknownSync(EntityIdSchema);
export const decodePointId = Schema.decodeUnknownSync(PointIdSchema);
export const decodeConstraintId = Schema.decodeUnknownSync(ConstraintIdSchema);
export const decodeDimensionalConstraintId = Schema.decodeUnknownSync(
  DimensionalConstraintIdSchema,
);
export const decodeDimensionId = Schema.decodeUnknownSync(DimensionIdSchema);
export const decodeRegionId = Schema.decodeUnknownSync(RegionIdSchema);

export type EntityIdSchema = Schema.Schema.Type<typeof EntityIdSchema>;
export type PointIdSchema = Schema.Schema.Type<typeof PointIdSchema>;
export type ConstraintIdSchema = Schema.Schema.Type<typeof ConstraintIdSchema>;
export type DimensionalConstraintIdSchema = Schema.Schema.Type<
  typeof DimensionalConstraintIdSchema
>;
export type DimensionIdSchema = Schema.Schema.Type<typeof DimensionIdSchema>;
export type RegionIdSchema = Schema.Schema.Type<typeof RegionIdSchema>;

const StrokeIdTypeSchema = Schema.declare<StrokeId>(
  (value): value is StrokeId => typeof value === "string" && value.length > 0,
  { identifier: "StrokeId" },
);
export const StrokeIdSchema = NonEmptyIdSchema.pipe(
  Schema.decodeTo(StrokeIdTypeSchema, {
    decode: SchemaGetter.transform(unsafeBrandStrokeId),
    encode: SchemaGetter.transform((id: StrokeId): string => id),
  }),
);
export const decodeStrokeId = Schema.decodeUnknownSync(StrokeIdSchema);
export type StrokeIdSchema = Schema.Schema.Type<typeof StrokeIdSchema>;

const AnnotationIdTypeSchema = Schema.declare<AnnotationId>(
  (value): value is AnnotationId => typeof value === "string" && value.length > 0,
  { identifier: "AnnotationId" },
);
export const AnnotationIdSchema = NonEmptyIdSchema.pipe(
  Schema.decodeTo(AnnotationIdTypeSchema, {
    decode: SchemaGetter.transform(unsafeBrandAnnotationId),
    encode: SchemaGetter.transform((id: AnnotationId): string => id),
  }),
);
export const decodeAnnotationId = Schema.decodeUnknownSync(AnnotationIdSchema);
export type AnnotationIdSchema = Schema.Schema.Type<typeof AnnotationIdSchema>;
