import { Schema } from "effect";
import { DocumentDecodeError, DocumentEncodeError } from "../schema/documentErrors";

export { DocumentDecodeError, DocumentEncodeError } from "../schema/documentErrors";

/**
 * A command's payload failed schema decode at the boundary. Distinguishable
 * from a domain rejection because the command shape never made it past the
 * unknown-input check.
 */
export class CommandDecodeError extends Schema.TaggedError<CommandDecodeError>()(
  "CommandDecodeError",
  {
    commandType: Schema.String,
    message: Schema.String,
  },
) {}

/**
 * The current document failed structural validation before or after a
 * command. This is a defect signal — a passing document should never produce
 * this — so callers should surface it rather than swallow it.
 */
export class DocumentValidationError extends Schema.TaggedError<DocumentValidationError>()(
  "DocumentValidationError",
  {
    phase: Schema.Literals(["before", "after"]),
    message: Schema.String,
  },
) {}

export type CoreError =
  | CommandDecodeError
  | DocumentDecodeError
  | DocumentEncodeError
  | DocumentValidationError;
