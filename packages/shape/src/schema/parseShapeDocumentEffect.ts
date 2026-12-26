import { Effect, Option, Schema } from "effect";
import { shapeDocumentVersion } from "../model/documentConstants";
import type { ShapeDocument } from "../model/shapeDocument";
import { ExportSettingsSchema, ShapeDocumentSchema, SketchStateSchema } from "./shapeDocument";
import { strictDecodeOptions } from "./decodeOptions";
import { DocumentDecodeError } from "./documentErrors";
import { shapeDocumentValidationError } from "./shapeDocumentValidation";

const ProjectTitleSchema = Schema.String.check(Schema.isMinLength(1));
const projectDocumentKeys = new Set<keyof ShapeDocument>([
  "exportSettings",
  "presentation",
  "sketch",
  "title",
  "version",
]);

export const parseShapeDocumentEffect = Effect.fn("parseShapeDocumentEffect")(function* (
  json: string,
) {
  const parsed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
    json,
  ).pipe(
    Effect.mapError(
      () =>
        new DocumentDecodeError({
          documentType: "ShapeDocument",
          message: "Project JSON is invalid",
        }),
    ),
  );
  if (isRecord(parsed)) {
    const unsupportedKeys = unsupportedObjectKeys(parsed, projectDocumentKeys);
    if (unsupportedKeys.length > 0) {
      yield* decodeFailure(unsupportedProjectFieldsMessage(unsupportedKeys));
    }
  }

  const decoded = yield* Schema.decodeUnknownEffect(ShapeDocumentSchema)(
    parsed,
    strictDecodeOptions,
  ).pipe(
    Effect.mapError(
      () =>
        new DocumentDecodeError({
          documentType: "ShapeDocument",
          message: schemaFailureMessage(parsed),
        }),
    ),
  );
  const validationError = shapeDocumentValidationError(decoded);
  if (validationError) {
    yield* decodeFailure(validationError);
  }
  return decoded;
});

function decodeFailure(message: string): Effect.Effect<never, DocumentDecodeError> {
  return Effect.fail(
    new DocumentDecodeError({
      documentType: "ShapeDocument",
      message,
    }),
  );
}

function schemaFailureMessage(value: unknown) {
  if (!isRecord(value)) {
    return "Project document must be an object";
  }
  const unsupportedKeys = unsupportedObjectKeys(value, projectDocumentKeys);
  if (unsupportedKeys.length > 0) {
    return unsupportedProjectFieldsMessage(unsupportedKeys);
  }
  if (value.version !== shapeDocumentVersion) {
    return "Unsupported project version";
  }
  if (!("sketch" in value)) {
    return "Project sketch is invalid";
  }
  if (!decodes(SketchStateSchema, value.sketch, strictDecodeOptions)) {
    return "Project sketch is invalid";
  }
  if (!("title" in value) || !decodes(ProjectTitleSchema, value.title)) {
    return "Project title is invalid";
  }
  if (!("exportSettings" in value)) {
    return "Project export settings are invalid";
  }
  if (!decodes(ExportSettingsSchema, value.exportSettings, strictDecodeOptions)) {
    return "Project export settings are invalid";
  }
  return "Project export settings are invalid";
}

function decodes(
  schema: Schema.Decoder<unknown>,
  value: unknown,
  options?: typeof strictDecodeOptions,
) {
  return Option.isSome(Schema.decodeUnknownOption(schema)(value, options));
}

function unsupportedObjectKeys(value: Record<string, unknown>, allowedKeys: ReadonlySet<string>) {
  return Object.keys(value)
    .filter((key) => !allowedKeys.has(key))
    .sort();
}

function unsupportedProjectFieldsMessage(fields: readonly string[]) {
  return `Unsupported project fields: ${fields.join(
    ", ",
  )}. This version can only open v${shapeDocumentVersion} sketch geometry; remove those fields or re-export from a compatible version.`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
