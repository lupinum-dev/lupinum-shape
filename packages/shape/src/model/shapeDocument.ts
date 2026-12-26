import { Effect, Result, Schema } from "effect";
import { strictDecodeOptions } from "../schema/decodeOptions";
import { DocumentDecodeError, DocumentEncodeError } from "../schema/documentErrors";
import {
  ShapeDocumentSchema,
  PresentationSchema,
  type ExportArtboardSchema,
  type ExportSettingsSchema,
} from "../schema/shapeDocument";
import { shapeDocumentValidationError } from "../schema/shapeDocumentValidation";
import { shapeDocumentVersion } from "./documentConstants";
import { cloneSketchState, type SketchState } from "./sketch";

export {
  exportPaddingMin,
  exportPrecisionMax,
  exportPrecisionMin,
  shapeDocumentVersion,
} from "./documentConstants";

export type ExportSettings = ExportSettingsSchema;
export type ExportArtboard = ExportArtboardSchema;

export type ShapeDocument = ShapeDocumentSchema;

export type ShapeDocumentSnapshot = ShapeDocument;

export type CreateDocumentOptions = {
  readonly exportSettings?: Partial<ExportSettings>;
  readonly title?: string;
};

export const defaultExportSettings: ExportSettings = {
  includeConstruction: false,
  includeSource: false,
  padding: 0,
  precision: 3,
};

export function createShapeDocument(
  sketch: SketchState,
  exportSettings: Partial<ExportSettings> = {},
  title = "Untitled sketch",
): ShapeDocument {
  return unwrapDocumentBoundaryResult(createShapeDocumentResult(sketch, exportSettings, title));
}

/**
 * Construct a durable document through its schema and domain-invariant boundary.
 * Prefer this typed Effect API when document input is not already trusted.
 */
export const createShapeDocumentEffect = Effect.fn("createShapeDocumentEffect")(
  (sketch: SketchState, exportSettings: Partial<ExportSettings> = {}, title = "Untitled sketch") =>
    Effect.fromResult(createShapeDocumentResult(sketch, exportSettings, title)),
);

function createShapeDocumentResult(
  sketch: SketchState,
  exportSettings: Partial<ExportSettings>,
  title: string,
) {
  const decoded = Schema.decodeUnknownResult(ShapeDocumentSchema)(
    {
      exportSettings: { ...defaultExportSettings, ...exportSettings },
      sketch,
      title,
      version: shapeDocumentVersion,
    },
    strictDecodeOptions,
  ).pipe(
    Result.mapError(
      (issue) =>
        new DocumentDecodeError({
          documentType: "ShapeDocument",
          message: `Document input is invalid: ${String(issue)}`,
        }),
    ),
  );
  if (Result.isFailure(decoded)) return decoded;

  const validationError = shapeDocumentValidationError(decoded.success);
  if (validationError) {
    return Result.fail(
      new DocumentDecodeError({
        documentType: "ShapeDocument",
        message: validationError,
      }),
    );
  }
  return decoded;
}

/** Create a blank document ready for deterministic command execution. */
export function createDocument(options: CreateDocumentOptions = {}): ShapeDocument {
  return createShapeDocument(
    { constraints: [], dimensions: [], entities: [], points: [], regions: [] },
    options.exportSettings,
    options.title,
  );
}

export const createDocumentEffect = Effect.fn("createDocumentEffect")(
  (options: CreateDocumentOptions = {}) =>
    createShapeDocumentEffect(
      { constraints: [], dimensions: [], entities: [], points: [], regions: [] },
      options.exportSettings,
      options.title,
    ),
);

/** Encode one already constructed durable document without lossy JSON coercion. */
export const serializeShapeDocumentEffect = Effect.fn("serializeShapeDocumentEffect")(
  (document: ShapeDocument) => Effect.fromResult(serializeShapeDocumentResult(document)),
);

function serializeShapeDocumentResult(document: ShapeDocument) {
  const validationError = shapeDocumentValidationError(document);
  if (validationError) {
    return Result.fail(
      new DocumentEncodeError({
        documentType: "ShapeDocument",
        message: `Project document cannot be encoded: ${validationError}`,
      }),
    );
  }
  return Schema.encodeUnknownResult(ShapeDocumentSchema)(document).pipe(
    Result.mapError(
      (issue) =>
        new DocumentEncodeError({
          documentType: "ShapeDocument",
          message: `Project document cannot be encoded: ${String(issue)}`,
        }),
    ),
    Result.map((encoded) => `${JSON.stringify(encoded, null, 2)}\n`),
  );
}

/** Synchronous convenience over {@link serializeShapeDocumentEffect}. */
export function serializeShapeDocument(document: ShapeDocument) {
  return unwrapDocumentBoundaryResult(serializeShapeDocumentResult(document));
}

export function cloneShapeDocument(document: ShapeDocument): ShapeDocument {
  return {
    ...(document.presentation
      ? { presentation: Schema.decodeUnknownSync(PresentationSchema)(document.presentation) }
      : {}),
    exportSettings: cloneExportSettings(document.exportSettings),
    sketch: cloneSketchState(document.sketch),
    title: document.title,
    version: document.version,
  };
}

export function cloneExportSettings(settings: ExportSettings): ExportSettings {
  return {
    ...(settings.artboard ? { artboard: { ...settings.artboard } } : {}),
    includeConstruction: settings.includeConstruction,
    includeSource: settings.includeSource,
    padding: settings.padding,
    precision: settings.precision,
  };
}

export function nextSketchSerial(sketch: SketchState) {
  const ids = [
    ...sketch.entities.map((entity) => entity.id),
    ...sketch.points.map((point) => point.id),
    ...sketch.constraints.map((constraint) => constraint.id),
    ...sketch.dimensions.map((dimension) => dimension.id),
    ...sketch.regions.map((region) => region.id),
    ...(sketch.annotations ?? []).map((annotation) => annotation.id),
    ...(sketch.strokes ?? []).map((stroke) => stroke.id),
  ];
  const maxSerial = ids.reduce((max, id) => Math.max(max, idSerial(id)), 0);
  return Math.max(1, maxSerial + 1);
}

function idSerial(id: string) {
  const match = id.match(/(\d+)$/);
  return match ? Number.parseInt(match[1], 10) : 0;
}

function unwrapDocumentBoundaryResult<A, E>(result: Result.Result<A, E>): A {
  if (Result.isFailure(result)) {
    throw result.failure;
  }
  return result.success;
}
