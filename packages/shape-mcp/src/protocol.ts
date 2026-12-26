import { Schema } from "effect";
import { CoreCommandSchema } from "@lupinum/shape/schema";
import { SelectionRefSchema } from "@lupinum/shape/schema";
import { agentResourceLimits } from "./document/resourceLimits";

export const AgentProtocolVersion = 1;

const maximumCommandIdLength = 128;
const maximumCursorLength = 2_048;
const maximumIdentifierLength = 256;
const maximumMessageLength = 4_096;
const maximumPathLength = 4_096;
const maximumPreviewTokenLength = 512 * 1_024;
const maximumSelectionLength = 100;

const BoundedIdentifierSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(maximumIdentifierLength),
);

const BoundedMessageSchema = Schema.String.check(Schema.isMaxLength(maximumMessageLength));

const BoundedPathSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(maximumPathLength),
);

const BoundedToolNameSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(maximumCommandIdLength),
);

export const DocumentRevisionSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[0-9a-f]{64}$/),
);

export const PreviewEvidenceDigestSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[0-9a-f]{64}$/),
);

export const SessionGenerationSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
);

export const PreviewTokenSchema = Schema.String.check(
  Schema.isMaxLength(maximumPreviewTokenLength),
  Schema.isPattern(/^lupinum-preview-v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
);

const PositivePageLimitSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(100),
);

const RenderWidthSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(128),
  Schema.isLessThanOrEqualTo(2000),
);
const ModelNumberSchema = Schema.Finite.check(
  Schema.isBetween({
    maximum: agentResourceLimits.maximumAbsoluteModelValue,
    minimum: -agentResourceLimits.maximumAbsoluteModelValue,
  }),
);

export const PreviewCoreCommandSchema = CoreCommandSchema.mapMembers((members) =>
  members.filter((member) => member.fields.type.literal !== "replaceDocument"),
);

export class PreviewCommandInput extends Schema.Class<PreviewCommandInput>(
  "LupinumAgentPreviewCommandInput",
)({
  command: PreviewCoreCommandSchema,
  commandId: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maximumCommandIdLength)),
  ),
  expectedGeneration: SessionGenerationSchema,
  expectedRevision: DocumentRevisionSchema,
}) {}

export class ApplyBatchInput extends Schema.Class<ApplyBatchInput>("LupinumAgentApplyBatchInput")({
  commands: Schema.Array(PreviewCoreCommandSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(200),
  ),
  label: Schema.optionalKey(BoundedMessageSchema),
  expectedGeneration: SessionGenerationSchema,
  expectedRevision: DocumentRevisionSchema,
}) {}

export class CommitPreviewInput extends Schema.Class<CommitPreviewInput>(
  "LupinumAgentCommitPreviewInput",
)({
  expectedGeneration: SessionGenerationSchema,
  expectedRevision: DocumentRevisionSchema,
  previewToken: PreviewTokenSchema,
}) {}

export class RevisionInput extends Schema.Class<RevisionInput>("LupinumAgentRevisionInput")({
  expectedGeneration: SessionGenerationSchema,
  expectedRevision: DocumentRevisionSchema,
}) {}

export class InspectObjectsInput extends Schema.Class<InspectObjectsInput>(
  "LupinumAgentInspectObjectsInput",
)({
  cursor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(maximumCursorLength))),
  entityIds: Schema.optionalKey(
    Schema.Array(BoundedIdentifierSchema).check(Schema.isMaxLength(100)),
  ),
  kinds: Schema.optionalKey(
    Schema.Array(Schema.Literals(["arc", "bezier", "circle", "ellipse", "line"])).check(
      Schema.isMaxLength(5),
    ),
  ),
  limit: Schema.optionalKey(PositivePageLimitSchema),
}) {}

const QueryPointSchema = Schema.Struct({
  x: ModelNumberSchema,
  y: ModelNumberSchema,
});

export const GeometryQuerySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("distance"),
    first: QueryPointSchema,
    second: QueryPointSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("connected"),
    entityId: BoundedIdentifierSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("constraint"),
    constraintId: BoundedIdentifierSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("dimension"),
    dimensionId: BoundedIdentifierSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("entity"),
    entityId: BoundedIdentifierSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("hitTest"),
    point: QueryPointSchema,
    tolerance: ModelNumberSchema.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  Schema.Struct({
    direction: Schema.Literals(["bottommost", "leftmost", "rightmost", "topmost"]),
    kind: Schema.Literal("extreme"),
  }),
  Schema.Struct({
    kind: Schema.Literal("nearest"),
    point: QueryPointSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("point"),
    pointId: BoundedIdentifierSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("region"),
    regionId: BoundedIdentifierSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("regionMembership"),
    point: QueryPointSchema,
    regionId: BoundedIdentifierSchema,
  }),
]);

export class QueryGeometryInput extends Schema.Class<QueryGeometryInput>(
  "LupinumAgentQueryGeometryInput",
)({
  query: GeometryQuerySchema,
}) {}

export class RenderViewInput extends Schema.Class<RenderViewInput>("LupinumAgentRenderViewInput")({
  previewToken: Schema.optionalKey(PreviewTokenSchema),
  width: Schema.optionalKey(RenderWidthSchema),
}) {}

export class SetSelectionInput extends Schema.Class<SetSelectionInput>(
  "LupinumAgentSetSelectionInput",
)({
  expectedGeneration: SessionGenerationSchema,
  expectedRevision: DocumentRevisionSchema,
  selection: Schema.Array(SelectionRefSchema).check(Schema.isMaxLength(maximumSelectionLength)),
}) {}

export class DescribeCommandInput extends Schema.Class<DescribeCommandInput>(
  "LupinumAgentDescribeCommandInput",
)({
  type: Schema.optionalKey(BoundedIdentifierSchema),
}) {}

export class ProjectPathInput extends Schema.Class<ProjectPathInput>(
  "LupinumAgentProjectPathInput",
)({
  expectedGeneration: SessionGenerationSchema,
  expectedRevision: DocumentRevisionSchema,
  path: BoundedPathSchema,
}) {}

export class SaveProjectInput extends Schema.Class<SaveProjectInput>(
  "LupinumAgentSaveProjectInput",
)({
  expectedGeneration: SessionGenerationSchema,
  expectedRevision: DocumentRevisionSchema,
  overwrite: Schema.optionalKey(Schema.Boolean),
  path: BoundedPathSchema,
}) {}

export class ExportSvgInput extends Schema.Class<ExportSvgInput>("LupinumAgentExportSvgInput")({
  expectedGeneration: SessionGenerationSchema,
  expectedRevision: DocumentRevisionSchema,
  overwrite: Schema.optionalKey(Schema.Boolean),
  path: Schema.optionalKey(BoundedPathSchema),
}) {}

export class PreviewTokenPayload extends Schema.Class<PreviewTokenPayload>(
  "LupinumAgentPreviewTokenPayload",
)({
  baseGeneration: SessionGenerationSchema,
  baseRevision: DocumentRevisionSchema,
  command: PreviewCoreCommandSchema,
  commandId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maximumCommandIdLength)),
  evidenceDigest: PreviewEvidenceDigestSchema,
  expiresAt: Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)),
  idSerialInitial: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)),
  predictedRevision: DocumentRevisionSchema,
  proposalId: Schema.optionalKey(BoundedIdentifierSchema),
  protocolVersion: Schema.Literal(AgentProtocolVersion),
}) {}

export class AgentInputError extends Schema.TaggedError<AgentInputError>()("AgentInputError", {
  message: BoundedMessageSchema,
}) {}

export class AgentStaleRevisionError extends Schema.TaggedError<AgentStaleRevisionError>()(
  "AgentStaleRevisionError",
  {
    actualRevision: DocumentRevisionSchema,
    expectedRevision: DocumentRevisionSchema,
    message: BoundedMessageSchema,
  },
) {}

export class AgentStaleGenerationError extends Schema.TaggedError<AgentStaleGenerationError>()(
  "AgentStaleGenerationError",
  {
    actualGeneration: SessionGenerationSchema,
    expectedGeneration: SessionGenerationSchema,
    message: BoundedMessageSchema,
  },
) {}

export class AgentPreviewTokenError extends Schema.TaggedError<AgentPreviewTokenError>()(
  "AgentPreviewTokenError",
  {
    message: BoundedMessageSchema,
  },
) {}

export class AgentPreviewExpiredError extends Schema.TaggedError<AgentPreviewExpiredError>()(
  "AgentPreviewExpiredError",
  {
    expiredAt: Schema.Number,
    message: BoundedMessageSchema,
  },
) {}

export class AgentPreviewMismatchError extends Schema.TaggedError<AgentPreviewMismatchError>()(
  "AgentPreviewMismatchError",
  {
    actualEvidenceDigest: Schema.optionalKey(PreviewEvidenceDigestSchema),
    actualRevision: DocumentRevisionSchema,
    message: BoundedMessageSchema,
    predictedEvidenceDigest: Schema.optionalKey(PreviewEvidenceDigestSchema),
    predictedRevision: DocumentRevisionSchema,
  },
) {}

export class AgentPermissionError extends Schema.TaggedError<AgentPermissionError>()(
  "AgentPermissionError",
  {
    message: BoundedMessageSchema,
    operation: BoundedToolNameSchema,
    proposalId: Schema.optionalKey(BoundedIdentifierSchema),
  },
) {}

export class AgentObjectNotFoundError extends Schema.TaggedError<AgentObjectNotFoundError>()(
  "AgentObjectNotFoundError",
  {
    id: BoundedIdentifierSchema,
    kind: BoundedToolNameSchema,
    message: BoundedMessageSchema,
  },
) {}

export class AgentFileError extends Schema.TaggedError<AgentFileError>()("AgentFileError", {
  message: BoundedMessageSchema,
  operation: BoundedToolNameSchema,
  path: BoundedPathSchema,
}) {}

export class AgentRenderError extends Schema.TaggedError<AgentRenderError>()("AgentRenderError", {
  message: BoundedMessageSchema,
}) {}

export class AgentLimitError extends Schema.TaggedError<AgentLimitError>()("AgentLimitError", {
  actual: Schema.Number,
  limit: Schema.Number,
  message: BoundedMessageSchema,
  operation: BoundedToolNameSchema,
}) {}

export type AgentProtocolError =
  | AgentFileError
  | AgentInputError
  | AgentLimitError
  | AgentObjectNotFoundError
  | AgentPermissionError
  | AgentPreviewExpiredError
  | AgentPreviewMismatchError
  | AgentPreviewTokenError
  | AgentRenderError
  | AgentStaleGenerationError
  | AgentStaleRevisionError;

export const AgentProtocolErrorSchema = Schema.Union([
  AgentFileError,
  AgentInputError,
  AgentLimitError,
  AgentObjectNotFoundError,
  AgentPermissionError,
  AgentPreviewExpiredError,
  AgentPreviewMismatchError,
  AgentPreviewTokenError,
  AgentRenderError,
  AgentStaleGenerationError,
  AgentStaleRevisionError,
]);

const AgentJsonObjectSchema = Schema.Record(Schema.String, Schema.Json);

export const AgentToolSuccessEnvelope = Schema.Struct({
  ok: Schema.Literal(true),
  protocolVersion: Schema.Literal(AgentProtocolVersion),
  result: AgentJsonObjectSchema,
  tool: BoundedToolNameSchema,
});

export const AgentToolErrorEnvelope = Schema.Struct({
  error: AgentProtocolErrorSchema,
  ok: Schema.Literal(false),
  protocolVersion: Schema.Literal(AgentProtocolVersion),
  tool: BoundedToolNameSchema,
});

export const AgentToolEnvelope = Schema.Union([AgentToolSuccessEnvelope, AgentToolErrorEnvelope]);

export type AgentToolEnvelope = Schema.Schema.Type<typeof AgentToolEnvelope>;

const slideSelectionFields = {
  /** A saved deck's id; without one, the first deck. */
  deck: Schema.optionalKey(Schema.String),
  /** Zero-based; without one, the whole deck. */
  slide: Schema.optionalKey(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))),
  format: Schema.optionalKey(Schema.Literals(["svg", "png"])),
  scale: Schema.optionalKey(Schema.Literals([1, 2])),
};
export class RenderSlidesInput extends Schema.Class<RenderSlidesInput>("RenderSlidesInput")(
  slideSelectionFields,
) {}
export type SlideSelection = Schema.Schema.Type<typeof RenderSlidesInput>;
export class ExportSlidesInput extends Schema.Class<ExportSlidesInput>("ExportSlidesInput")({
  ...slideSelectionFields,
  path: Schema.String,
  overwrite: Schema.optionalKey(Schema.Boolean),
}) {}
export class CompareReferenceInput extends Schema.Class<CompareReferenceInput>(
  "CompareReferenceInput",
)({
  referencePath: Schema.String,
}) {}
export class ApplyExactInput extends Schema.Class<ApplyExactInput>("ApplyExactInput")({
  ids: Schema.Union([
    Schema.Array(Schema.String).check(Schema.isMaxLength(10000)),
    Schema.Literal("confident"),
  ]),
  expectedRevision: DocumentRevisionSchema,
  expectedGeneration: SessionGenerationSchema,
}) {}

export class ImportSvgInput extends Schema.Class<ImportSvgInput>("ImportSvgInput")({
  svg: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(10 * 1024 * 1024))),
  path: Schema.optionalKey(BoundedPathSchema),
  title: Schema.optionalKey(BoundedMessageSchema),
}) {}
export class AnalyzeMarkInput extends Schema.Class<AnalyzeMarkInput>("AnalyzeMarkInput")({
  kinds: Schema.optionalKey(Schema.Array(BoundedIdentifierSchema)),
}) {}
export class RenderFactInput extends Schema.Class<RenderFactInput>("RenderFactInput")({
  id: BoundedIdentifierSchema,
  width: Schema.optionalKey(RenderWidthSchema),
}) {}

/** Says what is wrong with an input, so an agent can fix it without guessing. */
export function malformedInput(toolName: string) {
  return (cause: { readonly message: string }) =>
    AgentInputError.make({
      message: `${toolName} input is malformed: ${cause.message}`.slice(0, 1_200),
    });
}
