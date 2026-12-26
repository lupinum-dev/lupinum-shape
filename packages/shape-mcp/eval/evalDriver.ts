import { Schema } from "effect";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { CoreTransactionSchema, strictDecodeOptions } from "@lupinum/shape/schema";
import { AgentToolEnvelope } from "../src/protocol";

const CollectionChangesSchema = Schema.Struct({
  changed: Schema.Array(Schema.String),
  created: Schema.Array(Schema.String),
  deleted: Schema.Array(Schema.String),
});

const ChangeSetSchema = Schema.Struct({
  constraints: CollectionChangesSchema,
  dimensions: CollectionChangesSchema,
  documentChanged: Schema.Boolean,
  entities: CollectionChangesSchema,
  points: CollectionChangesSchema,
  regions: CollectionChangesSchema,
});

const SolverStatusSchema = Schema.Struct({
  conflictConstraintIds: Schema.Array(Schema.String),
  degreesOfFreedom: Schema.Union([Schema.Number, Schema.Null]),
  locallyRedundantConstraintIds: Schema.Array(Schema.String),
  status: Schema.String,
});

const WorkspaceSnapshotSchema = Schema.Struct({
  counts: Schema.Struct({
    constraints: Schema.Number,
    dimensions: Schema.Number,
    entities: Schema.Number,
    points: Schema.Number,
    regions: Schema.Number,
  }),
  revision: Schema.String,
  sessionGeneration: Schema.Number,
  solver: SolverStatusSchema,
});

const PreviewSnapshotSchema = Schema.Struct({
  baseGeneration: Schema.Number,
  baseRevision: Schema.String,
  changes: ChangeSetSchema,
  commandId: Schema.String,
  diagnostics: Schema.Array(Schema.Json),
  predictedGeneration: Schema.Number,
  predictedRevision: Schema.String,
  previewToken: Schema.optionalKey(Schema.String),
  status: Schema.Literals(["committed-preview", "no-op", "rejected"]),
});

const CommitSnapshotSchema = Schema.Struct({
  changes: ChangeSetSchema,
  commandId: Schema.String,
  diagnostics: Schema.Array(Schema.Json),
  revision: Schema.String,
  sessionGeneration: Schema.Number,
  status: Schema.Literal("committed"),
  transactions: Schema.Array(CoreTransactionSchema),
  events: Schema.Array(Schema.Struct({ kind: Schema.Literals(["joined", "hole"]) })),
});

const InspectObjectsSnapshotSchema = Schema.Struct({
  items: Schema.Array(Schema.Json),
  nextCursor: Schema.Union([Schema.String, Schema.Null]),
  revision: Schema.String,
  total: Schema.Number,
});

const ExportSnapshotSchema = Schema.Struct({
  bytes: Schema.Number,
  entityCount: Schema.Number,
  path: Schema.Union([Schema.String, Schema.Null]),
  pathCount: Schema.Number,
  svg: Schema.String,
  svgObjectCount: Schema.Number,
  viewBox: Schema.String,
  warnings: Schema.Array(Schema.String),
});

export type AgentCommitSnapshot = Schema.Schema.Type<typeof CommitSnapshotSchema>;
export type AgentPreviewSnapshot = Schema.Schema.Type<typeof PreviewSnapshotSchema>;
export type AgentWorkspaceSnapshot = Schema.Schema.Type<typeof WorkspaceSnapshotSchema>;

export type AgentEvalTranscriptEntry = {
  readonly arguments: unknown;
  readonly isError: boolean | undefined;
  readonly result: unknown;
  readonly tool: string;
};

export class AgentEvalDriver {
  readonly transcript: AgentEvalTranscriptEntry[] = [];
  readonly transactions: Array<Schema.Schema.Type<typeof CoreTransactionSchema>> = [];
  readonly client: Client;

  constructor(client: Client) {
    this.client = client;
  }

  async inspect() {
    return decodeResult(
      WorkspaceSnapshotSchema,
      await this.call("inspect_workspace", {}),
      "inspect_workspace",
    );
  }

  async inspectObjects(input: unknown = {}) {
    return decodeResult(
      InspectObjectsSnapshotSchema,
      await this.call("inspect_objects", input),
      "inspect_objects",
    );
  }

  async query(query: unknown) {
    return requireResult(await this.call("query_geometry", { query }), "query_geometry");
  }

  async preview(command: unknown) {
    const overview = await this.inspect();
    return decodeResult(
      PreviewSnapshotSchema,
      await this.call("preview_command", {
        command,
        expectedGeneration: overview.sessionGeneration,
        expectedRevision: overview.revision,
      }),
      "preview_command",
    );
  }

  async commit(command: unknown) {
    const preview = await this.preview(command);
    if (preview.status !== "committed-preview" || !preview.previewToken) {
      throw new Error(
        `Expected committed preview, received ${preview.status}: ${JSON.stringify(
          preview.diagnostics,
        )}`,
      );
    }
    const committed = decodeResult(
      CommitSnapshotSchema,
      await this.call("commit_preview", {
        expectedGeneration: preview.baseGeneration,
        expectedRevision: preview.baseRevision,
        previewToken: preview.previewToken,
      }),
      "commit_preview",
    );
    if (committed.revision !== preview.predictedRevision) {
      throw new Error("Committed revision did not match the preview prediction");
    }
    this.transactions.push(...committed.transactions);
    return committed;
  }

  async render() {
    const call = await this.callRaw("render_view", { width: 1000 });
    const image = call.result.content.find((item) => item.type === "image");
    if (!image || image.type !== "image") {
      throw new Error("render_view did not return PNG image content");
    }
    return {
      envelope: call.envelope,
      pngBase64: image.data,
    };
  }

  async exportSvg() {
    const overview = await this.inspect();
    return decodeResult(
      ExportSnapshotSchema,
      await this.call("export_svg", {
        expectedGeneration: overview.sessionGeneration,
        expectedRevision: overview.revision,
      }),
      "export_svg",
    );
  }

  async readResource(uri: string) {
    return this.client.readResource({ uri });
  }

  async call(tool: string, args: unknown) {
    return (await this.callRaw(tool, args)).envelope;
  }

  async callEnvelope(tool: string, args: unknown) {
    const rawResult = await this.client.callTool({
      arguments: decodeArguments(args),
      name: tool,
    });
    const result = CallToolResultSchema.parse(rawResult);
    const envelope = Schema.decodeUnknownSync(AgentToolEnvelope)(
      result.structuredContent,
      strictDecodeOptions,
    );
    this.transcript.push({
      arguments: args,
      isError: result.isError,
      result: envelope,
      tool,
    });
    return { envelope, result };
  }

  async callRaw(tool: string, args: unknown) {
    const call = await this.callEnvelope(tool, args);
    const { envelope } = call;
    if (!envelope.ok) {
      throw new Error(
        `${tool} failed: ${envelope.error?.message ?? JSON.stringify(envelope.error)}`,
      );
    }
    return call;
  }
}

function requireResult(envelope: AgentToolEnvelope, tool: string) {
  if (!envelope.ok) {
    throw new Error(`${tool} returned no structured result`);
  }
  return envelope.result;
}

function decodeResult<S extends Schema.Decoder<unknown>>(
  schema: S,
  envelope: AgentToolEnvelope,
  tool: string,
): S["Type"] {
  return Schema.decodeUnknownSync(schema)(requireResult(envelope, tool));
}

function decodeArguments(value: unknown): Record<string, unknown> {
  return Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Unknown))(value);
}

export function textResource(result: Awaited<ReturnType<Client["readResource"]>>) {
  const content = result.contents[0];
  if (!content || !("text" in content)) {
    throw new Error("Expected text MCP resource");
  }
  return content.text;
}
