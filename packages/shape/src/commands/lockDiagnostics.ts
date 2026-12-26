import { Schema } from "effect";
import { ConstraintIdSchema, EntityIdSchema } from "../schema/ids";

/**
 * Typed lock diagnostics introduced by V4-6. These replace string-based
 * "edit blocked" messages with schema-backed records that diagnostic UI
 * and replay can inspect by `_tag` rather than by prose.
 */
export class EditBlockedByFixedDiagnostic extends Schema.TaggedClass<EditBlockedByFixedDiagnostic>()(
  "edit.blocked_by_fixed",
  {
    entityId: EntityIdSchema,
    constraintId: Schema.optionalKey(ConstraintIdSchema),
    message: Schema.String,
  },
) {}

export class EditBlockedByLockDiagnostic extends Schema.TaggedClass<EditBlockedByLockDiagnostic>()(
  "edit.blocked_by_lock",
  {
    entityId: EntityIdSchema,
    /** Optional node kind for node-level locks (`start`, `end`, …). */
    node: Schema.optionalKey(Schema.String),
    message: Schema.String,
  },
) {}

export const LockDiagnosticSchema = Schema.Union([
  EditBlockedByFixedDiagnostic,
  EditBlockedByLockDiagnostic,
]);

export type LockDiagnostic = Schema.Schema.Type<typeof LockDiagnosticSchema>;
