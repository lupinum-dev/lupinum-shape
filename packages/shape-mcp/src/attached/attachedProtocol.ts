import { Schema } from "effect";
import {
  CoreCommandSchema,
  CoreTransactionSchema,
  DiagnosticSchema,
  SelectionRefSchema,
  ShapeDocumentSchema,
} from "@lupinum/shape/schema";
import {
  ApplyBatchInput,
  ApplyExactInput,
  DocumentRevisionSchema,
  PreviewEvidenceDigestSchema,
  PreviewCoreCommandSchema,
  SessionGenerationSchema,
} from "../protocol";

export { canonicalJson, previewEvidencePayload } from "../evidence/canonicalEvidence";
export {
  agentResourceLimits,
  commandNumericLimitViolation,
  commandRequestLimitViolation,
  documentLimitViolation,
  elapsedCommandLimitViolation,
  evidenceLimitViolation,
  measureSynchronousExecution,
} from "../document/resourceLimits";

export const AttachedProtocolVersion = 3;
export const maximumAttachedMessageBytes = 12 * 1024 * 1024;

const BoundedNameSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128));
const BoundedResourceSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_096));
const DeadlineSchema = Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0));
const RequestIdSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128));
const PairCredentialSchema = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/));
const SessionIdSchema = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{16,128}$/));
const LoopbackAttachedEndpointSchema = Schema.String.check(
  Schema.isPattern(
    /^ws:\/\/127\.0\.0\.1:(?:[1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5])\/attached$/,
  ),
);

export const AttachedPairingDescriptorSchema = Schema.Struct({
  credential: PairCredentialSchema,
  endpoint: LoopbackAttachedEndpointSchema,
  expiresAt: Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)),
  protocolVersion: Schema.Literal(AttachedProtocolVersion),
});

export const AttachedPermissionNameSchema = Schema.Literals([
  "read",
  "write",
  "selection",
  "viewport",
  "file",
  "importExport",
  "destructive",
]);
export const AttachedPermissionGrantSchema = Schema.Literals(["allow", "ask", "deny"]);

export const AttachedPermissionsSchema = Schema.Struct({
  destructive: AttachedPermissionGrantSchema,
  file: AttachedPermissionGrantSchema,
  importExport: AttachedPermissionGrantSchema,
  read: AttachedPermissionGrantSchema,
  selection: AttachedPermissionGrantSchema,
  viewport: AttachedPermissionGrantSchema,
  write: AttachedPermissionGrantSchema,
});

export const AttachedClientIdentitySchema = Schema.Struct({
  name: BoundedNameSchema,
  version: BoundedNameSchema,
});

export const AttachedPairHelloSchema = Schema.Struct({
  credential: PairCredentialSchema,
  permissions: AttachedPermissionsSchema,
  protocolVersion: Schema.Literal(AttachedProtocolVersion),
  type: Schema.Literal("pair"),
  studio: AttachedClientIdentitySchema,
});

export const AttachedPairAcceptedSchema = Schema.Struct({
  agent: AttachedClientIdentitySchema,
  permissions: AttachedPermissionsSchema,
  protocolVersion: Schema.Literal(AttachedProtocolVersion),
  sessionId: SessionIdSchema,
  type: Schema.Literal("paired"),
});

export const AttachedPairRejectedSchema = Schema.Struct({
  code: Schema.Literals([
    "credential-expired",
    "credential-invalid",
    "credential-used",
    "origin-rejected",
    "session-busy",
  ]),
  message: Schema.String.check(Schema.isMaxLength(1_024)),
  protocolVersion: Schema.Literal(AttachedProtocolVersion),
  type: Schema.Literal("pair-rejected"),
});

const ExpectedStateSchema = {
  expectedGeneration: SessionGenerationSchema,
  expectedRevision: DocumentRevisionSchema,
};
const RequestEnvelopeSchema = {
  deadlineAt: DeadlineSchema,
  id: RequestIdSchema,
  type: Schema.Literal("request"),
};

export const AttachedRequestSchema = Schema.Union([
  Schema.Struct({
    ...RequestEnvelopeSchema,
    operation: Schema.Literal("snapshot"),
    payload: Schema.Struct({
      proposalId: RequestIdSchema,
      scope: BoundedNameSchema,
    }),
  }),
  Schema.Struct({
    ...RequestEnvelopeSchema,
    operation: Schema.Literal("authorize"),
    payload: Schema.Struct({
      ...ExpectedStateSchema,
      action: BoundedNameSchema,
      continuation: Schema.Literals(["none", "replaceDocument", "markSaved"]),
      permissions: Schema.Array(AttachedPermissionNameSchema).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(7),
      ),
      proposalId: RequestIdSchema,
      resource: BoundedResourceSchema,
    }),
  }),
  Schema.Struct({
    ...RequestEnvelopeSchema,
    operation: Schema.Literal("preview"),
    payload: Schema.Struct({
      ...ExpectedStateSchema,
      command: PreviewCoreCommandSchema,
      commandId: BoundedNameSchema,
      proposalId: RequestIdSchema,
    }),
  }),
  Schema.Struct({
    ...RequestEnvelopeSchema,
    operation: Schema.Literal("commit"),
    payload: Schema.Struct({
      ...ExpectedStateSchema,
      command: PreviewCoreCommandSchema,
      commandId: BoundedNameSchema,
      evidenceDigest: PreviewEvidenceDigestSchema,
      idSerialInitial: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)),
      predictedRevision: DocumentRevisionSchema,
      proposalId: RequestIdSchema,
    }),
  }),
  Schema.Struct({
    ...RequestEnvelopeSchema,
    operation: Schema.Literal("applyStep"),
    payload: Schema.Struct({
      ...ExpectedStateSchema,
      step: Schema.Union([
        Schema.Struct({
          kind: Schema.Literal("batch"),
          commands: ApplyBatchInput.fields.commands,
          label: ApplyBatchInput.fields.label,
        }),
        Schema.Struct({ kind: Schema.Literal("exact"), ids: ApplyExactInput.fields.ids }),
      ]),
    }),
  }),
  Schema.Struct({
    ...RequestEnvelopeSchema,
    operation: Schema.Literals(["undo", "redo"]),
    payload: Schema.Struct({
      ...ExpectedStateSchema,
      proposalId: RequestIdSchema,
    }),
  }),
  Schema.Struct({
    ...RequestEnvelopeSchema,
    operation: Schema.Literal("setSelection"),
    payload: Schema.Struct({
      ...ExpectedStateSchema,
      proposalId: RequestIdSchema,
      selection: Schema.Array(SelectionRefSchema).check(Schema.isMaxLength(100)),
    }),
  }),
  Schema.Struct({
    ...RequestEnvelopeSchema,
    operation: Schema.Literal("replaceDocument"),
    payload: Schema.Struct({
      ...ExpectedStateSchema,
      authorizationId: RequestIdSchema,
      document: ShapeDocumentSchema,
      resource: BoundedResourceSchema,
      source: Schema.Literals(["import", "openProject"]),
    }),
  }),
  Schema.Struct({
    ...RequestEnvelopeSchema,
    operation: Schema.Literal("markSaved"),
    payload: Schema.Struct({
      ...ExpectedStateSchema,
      authorizationId: RequestIdSchema,
      projectJson: Schema.String.check(Schema.isMaxLength(10 * 1024 * 1024)),
      resource: BoundedResourceSchema,
      savedRevision: DocumentRevisionSchema,
    }),
  }),
  Schema.Struct({
    ...RequestEnvelopeSchema,
    operation: Schema.Literal("cancelPreview"),
    payload: Schema.Struct({
      proposalId: RequestIdSchema,
    }),
  }),
]);

const ViewBoundsSchema = Schema.Struct({
  maxX: Schema.Finite,
  maxY: Schema.Finite,
  minX: Schema.Finite,
  minY: Schema.Finite,
});

export const AttachedWorkspaceSnapshotSchema = Schema.Struct({
  activeTool: BoundedNameSchema,
  dirty: Schema.Boolean,
  document: ShapeDocumentSchema,
  draftOwner: Schema.Union([Schema.Literals(["agent", "human"]), Schema.Null]),
  generation: SessionGenerationSchema,
  history: Schema.Struct({
    canRedo: Schema.Boolean,
    canUndo: Schema.Boolean,
  }),
  paused: Schema.Boolean,
  revision: DocumentRevisionSchema,
  selection: Schema.optionalKey(Schema.Array(SelectionRefSchema)),
  viewport: Schema.optionalKey(
    Schema.Struct({
      version: SessionGenerationSchema,
      visibleBounds: ViewBoundsSchema,
      zoom: Schema.Finite.check(Schema.isGreaterThan(0)),
    }),
  ),
});

export const AttachedCoreResultSchema = Schema.Struct({
  after: ShapeDocumentSchema,
  before: ShapeDocumentSchema,
  command: CoreCommandSchema,
  diagnostics: Schema.Array(DiagnosticSchema),
  message: Schema.String.check(Schema.isMaxLength(4_096)),
  selection: Schema.optionalKey(Schema.Array(SelectionRefSchema)),
  solverRecords: Schema.Array(Schema.Json),
  status: Schema.Literals(["committed", "no-op", "rejected"]),
  transaction: Schema.Union([CoreTransactionSchema, Schema.Null]),
});

export type AttachedCoreResult = Schema.Schema.Type<typeof AttachedCoreResultSchema>;
export const AttachedPreviewContextSchema = Schema.Struct({
  generation: SessionGenerationSchema,
  revision: DocumentRevisionSchema,
  selection: Schema.optionalKey(Schema.Array(SelectionRefSchema)),
});
export type AttachedPreviewContext = Schema.Schema.Type<typeof AttachedPreviewContextSchema>;
export type AttachedWorkspaceSnapshot = Schema.Schema.Type<typeof AttachedWorkspaceSnapshotSchema>;
type AttachedSelection = Schema.Schema.Type<typeof SelectionRefSchema>;
type AttachedTransaction = Schema.Schema.Type<typeof CoreTransactionSchema>;

export type AttachedResult =
  | {
      readonly kind: "snapshot";
      readonly snapshot: AttachedWorkspaceSnapshot;
    }
  | {
      readonly context: AttachedPreviewContext;
      readonly idSerialInitial: number;
      readonly kind: "preview";
      readonly result: AttachedCoreResult;
    }
  | {
      readonly generation: number;
      readonly kind: "commit";
      readonly result: AttachedCoreResult;
      readonly snapshot: AttachedWorkspaceSnapshot;
    }
  | {
      readonly kind: "step";
      readonly label: string;
      readonly transactions: readonly AttachedTransaction[];
      readonly generation: number;
      readonly snapshot: AttachedWorkspaceSnapshot;
      readonly events?: readonly { readonly kind: "joined" | "hole" }[];
      readonly applied?: readonly string[];
      readonly skipped?: readonly { readonly id: string; readonly message: string }[];
      readonly largestChange?: number;
    }
  | {
      readonly kind: "history";
      readonly snapshot: AttachedWorkspaceSnapshot;
      readonly transactions: readonly AttachedTransaction[];
    }
  | {
      readonly generation: number;
      readonly kind: "selection";
      readonly revision: string;
      readonly selection: ReadonlyArray<AttachedSelection>;
    }
  | {
      readonly authorizationId: string;
      readonly kind: "authorized";
      readonly snapshot: AttachedWorkspaceSnapshot;
    }
  | {
      readonly kind: "replaced" | "saved" | "canceled";
      readonly snapshot: AttachedWorkspaceSnapshot;
    };

export const AttachedResultSchema: Schema.Codec<AttachedResult, unknown> = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    snapshot: AttachedWorkspaceSnapshotSchema,
  }),
  Schema.Struct({
    context: AttachedPreviewContextSchema,
    idSerialInitial: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)),
    kind: Schema.Literal("preview"),
    result: AttachedCoreResultSchema,
  }),
  Schema.Struct({
    generation: SessionGenerationSchema,
    kind: Schema.Literal("commit"),
    result: AttachedCoreResultSchema,
    snapshot: AttachedWorkspaceSnapshotSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("step"),
    label: Schema.String,
    transactions: Schema.Array(CoreTransactionSchema),
    generation: SessionGenerationSchema,
    snapshot: AttachedWorkspaceSnapshotSchema,
    events: Schema.optionalKey(
      Schema.Array(Schema.Struct({ kind: Schema.Literals(["joined", "hole"]) })),
    ),
    applied: Schema.optionalKey(Schema.Array(Schema.String)),
    skipped: Schema.optionalKey(
      Schema.Array(Schema.Struct({ id: Schema.String, message: Schema.String })),
    ),
    largestChange: Schema.optionalKey(Schema.Finite),
  }),
  Schema.Struct({
    kind: Schema.Literal("history"),
    snapshot: AttachedWorkspaceSnapshotSchema,
    transactions: Schema.Array(CoreTransactionSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("selection"),
    generation: SessionGenerationSchema,
    revision: DocumentRevisionSchema,
    selection: Schema.Array(SelectionRefSchema),
  }),
  Schema.Struct({
    authorizationId: RequestIdSchema,
    kind: Schema.Literal("authorized"),
    snapshot: AttachedWorkspaceSnapshotSchema,
  }),
  Schema.Struct({
    kind: Schema.Literals(["replaced", "saved", "canceled"]),
    snapshot: AttachedWorkspaceSnapshotSchema,
  }),
]);

export const AttachedResponseErrorSchema = Schema.Struct({
  actualGeneration: Schema.optionalKey(SessionGenerationSchema),
  actualRevision: Schema.optionalKey(DocumentRevisionSchema),
  code: Schema.Literals([
    "approval-required",
    "busy",
    "disconnected",
    "invalid-request",
    "permission-denied",
    "stale-generation",
    "stale-revision",
    "timeout",
  ]),
  expectedGeneration: Schema.optionalKey(SessionGenerationSchema),
  expectedRevision: Schema.optionalKey(DocumentRevisionSchema),
  message: Schema.String.check(Schema.isMaxLength(4_096)),
  proposalId: Schema.optionalKey(RequestIdSchema),
});

export type AttachedResponseError = Schema.Schema.Type<typeof AttachedResponseErrorSchema>;

export type AttachedResponse =
  | {
      readonly id: string;
      readonly ok: true;
      readonly result: AttachedResult;
      readonly type: "response";
    }
  | {
      readonly error: AttachedResponseError;
      readonly id: string;
      readonly ok: false;
      readonly type: "response";
    };

export const AttachedResponseSchema: Schema.Codec<AttachedResponse, unknown> = Schema.Union([
  Schema.Struct({
    id: RequestIdSchema,
    ok: Schema.Literal(true),
    result: AttachedResultSchema,
    type: Schema.Literal("response"),
  }),
  Schema.Struct({
    error: AttachedResponseErrorSchema,
    id: RequestIdSchema,
    ok: Schema.Literal(false),
    type: Schema.Literal("response"),
  }),
]);

export type AttachedWireMessage =
  | Schema.Schema.Type<typeof AttachedPairHelloSchema>
  | Schema.Schema.Type<typeof AttachedPairAcceptedSchema>
  | Schema.Schema.Type<typeof AttachedPairRejectedSchema>
  | Schema.Schema.Type<typeof AttachedRequestSchema>
  | AttachedResponse;

export const AttachedWireMessageSchema: Schema.Codec<AttachedWireMessage, unknown> = Schema.Union([
  AttachedPairHelloSchema,
  AttachedPairAcceptedSchema,
  AttachedPairRejectedSchema,
  AttachedRequestSchema,
  AttachedResponseSchema,
]);

export type AttachedPermissionGrant = Schema.Schema.Type<typeof AttachedPermissionGrantSchema>;
export type AttachedPermissionName = Schema.Schema.Type<typeof AttachedPermissionNameSchema>;
export type AttachedPairHello = Schema.Schema.Type<typeof AttachedPairHelloSchema>;
export type AttachedPairingDescriptor = Schema.Schema.Type<typeof AttachedPairingDescriptorSchema>;
export type AttachedRequest = Schema.Schema.Type<typeof AttachedRequestSchema>;
