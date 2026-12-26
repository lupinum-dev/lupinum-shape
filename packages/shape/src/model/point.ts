import type { SketchPointSchema } from "../schema/sketchPoint";
import type { SketchPointRecordSchema } from "../schema/shapeDocument";
import type { PointId } from "./ids";

export type SketchPoint = SketchPointSchema;
export type SketchPointRecord = SketchPointRecordSchema;

export type PointPlacement =
  | { readonly kind: "existing"; readonly pointId: PointId }
  | { readonly kind: "new"; readonly point: SketchPoint };
