import { Schema } from "effect";

/** A durable document/import payload failed schema or domain validation. */
export class DocumentDecodeError extends Schema.TaggedError<DocumentDecodeError>()(
  "DocumentDecodeError",
  {
    documentType: Schema.String,
    message: Schema.String,
  },
) {}

/** A durable document could not be encoded without losing or corrupting data. */
export class DocumentEncodeError extends Schema.TaggedError<DocumentEncodeError>()(
  "DocumentEncodeError",
  {
    documentType: Schema.String,
    message: Schema.String,
  },
) {}

export type DocumentBoundaryError = DocumentDecodeError | DocumentEncodeError;
