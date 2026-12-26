import { Schema } from "effect";

/**
 * 2D sketch coordinates at Effect command boundaries. NaN/Infinity are decode
 * failures so command execution never starts from non-finite geometry.
 */
export const SketchPointSchema = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
});

export type SketchPointSchema = Schema.Schema.Type<typeof SketchPointSchema>;
