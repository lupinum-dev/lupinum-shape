import type { SketchState } from "./sketch";

declare const __idBrand: unique symbol;

export type Brand<T, B extends string> = T & { readonly [__idBrand]: B };

export type EntityId = Brand<string, "EntityId">;
export type PointId = Brand<string, "PointId">;
export type ConstraintId = Brand<string, "ConstraintId">;
export type DimensionalConstraintId = Brand<ConstraintId, "DimensionalConstraintId">;
export type DimensionId = Brand<string, "DimensionId">;
export type RegionId = Brand<string, "RegionId">;
export type AnnotationId = Brand<string, "AnnotationId">;
export type StrokeId = Brand<string, "StrokeId">;

export type IdParseError = {
  code: "missing-entity" | "invalid-id";
  message: string;
  raw: string;
};

export type IdParseResult<TId> = { ok: true; id: TId } | { ok: false; error: IdParseError };

/**
 * Stamp a raw string as a branded ID without checking it exists in any document.
 * Use this when the ID was just generated (e.g., by an ID factory) or when the
 * caller already validated the reference through some other path.
 */
export function unsafeBrandEntityId(raw: string): EntityId {
  return raw as EntityId;
}
export function unsafeBrandPointId(raw: string): PointId {
  return raw as PointId;
}

export function unsafeBrandConstraintId(raw: string): ConstraintId {
  return raw as ConstraintId;
}

export function unsafeBrandDimensionalConstraintId(raw: string): DimensionalConstraintId {
  return raw as DimensionalConstraintId;
}

export function unsafeBrandDimensionId(raw: string): DimensionId {
  return raw as DimensionId;
}
export function unsafeBrandRegionId(raw: string): RegionId {
  return raw as RegionId;
}

export function parseEntityId(raw: string, document: SketchState): IdParseResult<EntityId> {
  if (!raw || typeof raw !== "string") {
    return { ok: false, error: { code: "invalid-id", message: "Entity id is empty", raw } };
  }
  if (!document.entities.some((entity) => entity.id === raw)) {
    return {
      ok: false,
      error: { code: "missing-entity", message: `Entity ${raw} does not exist`, raw },
    };
  }
  return { ok: true, id: unsafeBrandEntityId(raw) };
}

export type IdSerial = { next: number };

export function createIdSerial(initial = 1): IdSerial {
  return { next: initial };
}

function nextWith<TId>(serial: IdSerial, prefix: string, brand: (raw: string) => TId): TId {
  const id = `${prefix}${serial.next}`;
  serial.next += 1;
  return brand(id);
}

export function nextEntityId(serial: IdSerial): EntityId {
  return nextWith(serial, "e", unsafeBrandEntityId);
}
export function nextRegionId(serial: IdSerial): RegionId {
  return nextWith(serial, "r", unsafeBrandRegionId);
}

export function nextPointId(serial: IdSerial): PointId {
  return nextWith(serial, "p", unsafeBrandPointId);
}

export function nextConstraintId(serial: IdSerial): ConstraintId {
  return nextWith(serial, "c", unsafeBrandConstraintId);
}

export function nextDimensionId(serial: IdSerial): DimensionId {
  return nextWith(serial, "d", unsafeBrandDimensionId);
}

export function unsafeBrandStrokeId(raw: string): StrokeId {
  return raw as StrokeId;
}
export function nextStrokeId(serial: IdSerial): StrokeId {
  return nextWith(serial, "s", unsafeBrandStrokeId);
}

export function unsafeBrandAnnotationId(raw: string): AnnotationId {
  return raw as AnnotationId;
}
export function nextAnnotationId(serial: IdSerial): AnnotationId {
  return nextWith(serial, "a", unsafeBrandAnnotationId);
}
