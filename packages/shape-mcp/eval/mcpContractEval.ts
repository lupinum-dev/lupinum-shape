import assert from "node:assert/strict";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { Schema } from "effect";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { CoreTransactionSchema, strictDecodeOptions } from "@lupinum/shape/schema";
import { AgentEvalDriver, textResource } from "./evalDriver";
import { agentEvalScenarios } from "./evalScenarios";
import {
  AgentToolEnvelope,
  DocumentRevisionSchema,
  SessionGenerationSchema,
} from "../src/protocol";
import { AgentSessionEvidenceArtifact } from "../src/evidence/sessionEvidence";

export const expectedToolNames = [
  "analyze_mark",
  "import_svg",
  "render_slides",
  "render_fact",
  "export_slides",
  "compare_reference",
  "propose_exact",
  "apply_exact",
  "apply_batch",
  "commit_preview",
  "describe_command",
  "export_svg",
  "inspect_objects",
  "inspect_workspace",
  "open_project",
  "preview_command",
  "query_geometry",
  "redo",
  "render_view",
  "save_project",
  "set_selection",
  "undo",
].sort();

const SessionStateSchema = Schema.Struct({
  revision: DocumentRevisionSchema,
  sessionGeneration: SessionGenerationSchema,
});

const PreviewStateSchema = Schema.Struct({
  baseGeneration: SessionGenerationSchema,
  baseRevision: DocumentRevisionSchema,
  predictedRevision: DocumentRevisionSchema,
  previewToken: Schema.String,
  status: Schema.Literal("committed-preview"),
  transactions: Schema.Array(CoreTransactionSchema),
  events: Schema.Array(Schema.Struct({ kind: Schema.Literals(["joined", "hole"]) })),
});

const CommitStateSchema = Schema.Struct({
  revision: DocumentRevisionSchema,
  sessionGeneration: SessionGenerationSchema,
  status: Schema.Literal("committed"),
  transactions: Schema.Array(CoreTransactionSchema),
  events: Schema.Array(Schema.Struct({ kind: Schema.Literals(["joined", "hole"]) })),
});

const MutationStateSchema = Schema.Struct({
  revision: DocumentRevisionSchema,
  sessionGeneration: SessionGenerationSchema,
});

const ObjectPageSchema = Schema.Struct({
  items: Schema.Array(Schema.Json),
  nextCursor: Schema.Union([Schema.String, Schema.Null]),
  revision: DocumentRevisionSchema,
  total: Schema.Number,
});

const CommandListSchema = Schema.Struct({
  commandTypes: Schema.Array(Schema.String),
  unavailableCommandTypes: Schema.Array(Schema.String),
});

const JsonObjectSchema = Schema.Record(Schema.String, Schema.Json);

const CommandDescriptionSchema = Schema.Struct({
  commandType: Schema.String,
  functionExample: Schema.String,
  schema: JsonObjectSchema,
  wireExample: JsonObjectSchema,
});

const HitTestResultSchema = Schema.Struct({
  matches: Schema.Array(Schema.Json),
});

const CursorPayloadViewSchema = Schema.Struct({
  filterFingerprint: Schema.String,
  offset: Schema.Number,
  revision: Schema.String,
});

type ListedTool = Awaited<ReturnType<Client["listTools"]>>["tools"][number];

type ConnectedServer = {
  readonly client: Client;
  readonly driver: AgentEvalDriver;
  readonly stderr: string[];
};

type ContractContext = ConnectedServer & {
  readonly successfulTools: Set<string>;
  readonly tools: readonly ListedTool[];
  readonly validator: AjvJsonSchemaValidator;
};

export async function runMcpContractEval(input: {
  readonly artifactsRoot: string;
  readonly rootDirectory: string;
  readonly serverPath: string;
}) {
  const contractRoot = path.join(input.artifactsRoot, "contract");
  await mkdir(contractRoot, { recursive: true });

  const protocolSummary = await withServer(
    {
      fileRoot: path.join(contractRoot, "protocol-files"),
      name: "lupinum-agent-contract-protocol",
      rootDirectory: input.rootDirectory,
      serverPath: input.serverPath,
    },
    (connection) => exerciseProtocolContract(connection, contractRoot),
  );
  const determinismSummary = await verifyFreshProcessDeterminism({
    contractRoot,
    rootDirectory: input.rootDirectory,
    serverPath: input.serverPath,
  });
  const summary = {
    determinism: determinismSummary,
    protocol: protocolSummary,
  };
  await writeFile(
    path.join(contractRoot, "summary.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
    "utf8",
  );
  process.stdout.write("  ✓ MCP schemas, typed failures, concurrency, bounds, and determinism\n");
  return summary;
}

async function exerciseProtocolContract(connection: ConnectedServer, artifactDirectory: string) {
  const listed = await connection.client.listTools();
  assert.deepEqual(listed.tools.map((tool) => tool.name).sort(), expectedToolNames);
  const context: ContractContext = {
    ...connection,
    successfulTools: new Set(),
    tools: listed.tools,
    validator: new AjvJsonSchemaValidator(),
  };

  for (const tool of context.tools) {
    context.validator.getValidator(tool.inputSchema);
    assert.ok(tool.outputSchema, `${tool.name} must advertise an output schema`);
    context.validator.getValidator(tool.outputSchema);
  }

  await callSuccess(context, "inspect_objects", {});
  await callSuccess(context, "query_geometry", {
    query: {
      first: { x: 0, y: 0 },
      kind: "distance",
      second: { x: 3, y: 4 },
    },
  });

  const commandListCall = await callSuccess(context, "describe_command", {});
  const commandList = decodeToolResult(
    CommandListSchema,
    commandListCall.envelope,
    "describe_command list",
  );
  assert.ok(commandList.commandTypes.length > 20);
  assert.ok(!commandList.commandTypes.includes("replaceDocument"));
  assert.deepEqual(commandList.unavailableCommandTypes, ["replaceDocument"]);
  assert.ok(
    Buffer.byteLength(JSON.stringify(commandListCall.envelope.result), "utf8") < 4_096,
    "describe_command list must remain a concise discovery response",
  );

  const commandDescriptionCall = await callSuccess(context, "describe_command", {
    type: "createLine",
  });
  assert.deepEqual(
    Object.keys(commandDescriptionCall.envelope.result).sort(),
    ["commandType", "functionExample", "schema", "wireExample"].sort(),
  );
  const commandDescription = decodeToolResult(
    CommandDescriptionSchema,
    commandDescriptionCall.envelope,
    "describe_command createLine",
  );
  assert.equal(commandDescription.commandType, "createLine");
  assert.match(commandDescription.functionExample, /^createLine\(/);
  assert.doesNotMatch(JSON.stringify(commandDescription.schema), /replaceDocument/);
  const describedTool = ToolSchema.parse({
    inputSchema: commandDescription.schema,
    name: "described_createLine",
  });
  assertJsonSchemaAccepts(
    context.validator,
    describedTool.inputSchema,
    commandDescription.wireExample,
    "describe_command createLine example",
  );

  const initial = await inspectState(context);
  const previewCall = await callSuccess(context, "preview_command", {
    command: {
      payload: { title: "Contract renamed" },
      type: "renameDocument",
    },
    expectedGeneration: initial.sessionGeneration,
    expectedRevision: initial.revision,
  });
  const preview = decodeToolResult(PreviewStateSchema, previewCall.envelope, "preview_command");
  const commitCall = await callSuccess(context, "commit_preview", {
    expectedGeneration: preview.baseGeneration,
    expectedRevision: preview.baseRevision,
    previewToken: preview.previewToken,
  });
  const committed = decodeToolResult(CommitStateSchema, commitCall.envelope, "commit_preview");
  assert.equal(committed.revision, preview.predictedRevision);

  const undoCall = await callSuccess(context, "undo", {
    expectedGeneration: committed.sessionGeneration,
    expectedRevision: committed.revision,
  });
  const undone = decodeToolResult(MutationStateSchema, undoCall.envelope, "undo");
  const redoCall = await callSuccess(context, "redo", {
    expectedGeneration: undone.sessionGeneration,
    expectedRevision: undone.revision,
  });
  decodeToolResult(MutationStateSchema, redoCall.envelope, "redo");

  const selectionState = await inspectState(context);
  await callSuccess(context, "set_selection", {
    expectedGeneration: selectionState.sessionGeneration,
    expectedRevision: selectionState.revision,
    selection: [],
  });
  const renderCall = await callSuccess(context, "render_view", { width: 128 });
  assert.ok(
    renderCall.result.content.some((content) => content.type === "image"),
    "render_view must return image content",
  );

  const saveState = await inspectState(context);
  await callSuccess(context, "save_project", {
    expectedGeneration: saveState.sessionGeneration,
    expectedRevision: saveState.revision,
    overwrite: true,
    path: "contract-project.lshape",
  });
  const exportState = await inspectState(context);
  await callSuccess(context, "export_svg", {
    expectedGeneration: exportState.sessionGeneration,
    expectedRevision: exportState.revision,
  });
  await previewCommit(context, {
    type: "createRectangle",
    payload: {
      construction: false,
      first: { kind: "new", point: { x: 0, y: 0 } },
      second: { kind: "new", point: { x: 20, y: 10 } },
    },
  });
  const deck = await callSuccess(context, "render_slides", {});
  assert.ok(deck.result.content.some((item) => item.type === "image"));
  await callSuccess(context, "render_slides", { slide: 0, format: "svg" });
  await callSuccess(context, "export_slides", { path: "deck.png", overwrite: true });
  await callSuccess(context, "export_slides", {
    path: "slide.png",
    format: "png",
    slide: 0,
    overwrite: true,
  });
  const referenceState = await inspectState(context);
  const slidePng = await readFile(path.join(artifactDirectory, "protocol-files", "slide.png"));
  assert.equal(slidePng.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  await callSuccess(context, "export_svg", {
    expectedRevision: referenceState.revision,
    expectedGeneration: referenceState.sessionGeneration,
    path: "reference.svg",
    overwrite: true,
  });
  const compared = await callSuccess(context, "compare_reference", {
    referencePath: "reference.svg",
  });
  assert.ok(compared.result.content.some((item) => item.type === "image"));
  const proposed = await callSuccess(context, "propose_exact", {});
  assert.ok(!JSON.stringify(proposed.envelope).includes('"commands"'));
  const exactState = await inspectState(context);
  await callSuccess(context, "apply_exact", {
    ids: "confident",
    expectedRevision: exactState.revision,
    expectedGeneration: exactState.sessionGeneration,
  });
  await callTypedError(context, "render_slides", { slide: 99999 }, "AgentInputError");
  await callTypedError(
    context,
    "compare_reference",
    { referencePath: "../outside.svg" },
    "AgentFileError",
  );
  const openState = await inspectState(context);
  await callSuccess(context, "open_project", {
    expectedGeneration: openState.sessionGeneration,
    expectedRevision: openState.revision,
    path: "contract-project.lshape",
  });

  const batchState = await inspectState(context);
  const batch = await callSuccess(context, "apply_batch", {
    commands: [
      {
        type: "createLine",
        payload: {
          construction: false,
          start: { kind: "new", point: { x: 0, y: 0 } },
          end: { kind: "new", point: { x: 20, y: 0 } },
        },
      },
      {
        type: "createLine",
        payload: {
          construction: false,
          start: { kind: "new", point: { x: 10, y: 10 } },
          end: { kind: "new", point: { x: 10, y: 0 } },
        },
      },
      {
        type: "addLineDimensions",
        payload: { role: "driving", dimensions: [{ lineId: "e1", mode: "horizontal" }] },
      },
    ],
    label: "Two lines and a dimension",
    expectedRevision: batchState.revision,
    expectedGeneration: batchState.sessionGeneration,
  });
  assert.equal(batch.envelope.result.status, "committed");
  assert.ok(!("document" in batch.envelope.result));
  assert.ok(!("transactions" in batch.envelope.result));
  await writeFile(
    path.join(artifactDirectory, "apply-batch-response.json"),
    JSON.stringify(batch.envelope.result, null, 2),
  );

  await callSuccess(context, "import_svg", {
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="25" cy="50" r="20"/><circle cx="75" cy="50" r="20"/></svg>',
  });
  const marks = await callSuccess(context, "analyze_mark", {});
  const { facts } = marks.envelope.result as { facts: readonly { id: string }[] };
  assert.ok(facts[0], "two equal circles must give a fact");
  await callSuccess(context, "render_fact", { id: facts[0].id });

  assert.deepEqual([...context.successfulTools].sort(), expectedToolNames);
  await verifyEveryToolReturnsTypedInputErrors(context);
  await verifyStrictPreviewInput(context);
  await verifyForgedCursorAndBounds(context);
  await verifyConcurrentAndAbaCommits(context);

  const finalState = await inspectState(context);
  const evidenceJson = textResource(
    await connection.driver.readResource("shape://agent/session-evidence"),
  );
  const evidence = Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Unknown).pipe(Schema.decodeTo(AgentSessionEvidenceArtifact)),
  )(evidenceJson, strictDecodeOptions);
  assert.equal(evidence.finalRevision, finalState.revision);
  assert.ok(
    evidence.events.some((event) => event.outcome.kind === "committed-transaction"),
    "session evidence must preserve a canonical committed transaction",
  );
  assert.doesNotMatch(evidenceJson, /lupinum-preview-v1\./);
  assert.ok(
    connection.stderr.every((line) => !line.includes("MCP transport error")),
    `server reported a transport error: ${connection.stderr.join("")}`,
  );
  return {
    finalGeneration: finalState.sessionGeneration,
    finalRevision: finalState.revision,
    evidenceEvents: evidence.events.length,
    toolCount: context.tools.length,
  };
}

async function verifyEveryToolReturnsTypedInputErrors(context: ContractContext) {
  const invalidArguments = { contractUnexpectedField: true };
  for (const tool of context.tools) {
    assertJsonSchemaRejects(
      context.validator,
      tool.inputSchema,
      invalidArguments,
      `${tool.name} malformed arguments`,
    );
    const call = await context.driver.callEnvelope(tool.name, invalidArguments);
    assertOutputContract(context, tool, call.result);
    assertTextMirrorsStructuredContent(call.result, call.envelope);
    assert.equal(call.result.isError, true, `${tool.name} malformed call must set isError`);
    assertTypedError(call.envelope, "AgentInputError", tool.name);
  }
  await inspectState(context);
}

async function verifyStrictPreviewInput(context: ContractContext) {
  const before = await inspectState(context);
  const args = {
    command: {
      payload: {
        construction: false,
        end: { kind: "new", point: { x: 10, y: 0 } },
        ignoredPayloadField: true,
        start: { kind: "new", point: { x: 0, y: 0 } },
      },
      type: "createLine",
      unexpectedCommandField: true,
    },
    expectedGeneration: before.sessionGeneration,
    expectedRevision: before.revision,
    unexpectedTopLevelField: true,
  };
  const tool = requireTool(context.tools, "preview_command");
  assertJsonSchemaRejects(
    context.validator,
    tool.inputSchema,
    args,
    "preview_command strict extra-key rejection",
  );
  const call = await context.driver.callEnvelope("preview_command", args);
  assertOutputContract(context, tool, call.result);
  assert.equal(call.result.isError, true);
  assertTypedError(call.envelope, "AgentInputError", "strict preview input");
  const after = await inspectState(context);
  assert.deepEqual(after, before);
}

async function verifyForgedCursorAndBounds(context: ContractContext) {
  await previewCommit(context, {
    payload: {
      construction: false,
      first: { kind: "new", point: { x: -10, y: -10 } },
      second: { kind: "new", point: { x: 10, y: 10 } },
    },
    type: "createRectangle",
  });
  for (let index = 0; index < 5; index += 1) {
    await previewCommit(context, {
      payload: {
        construction: false,
        first: { kind: "new", point: { x: -10, y: -10 } },
        second: { kind: "new", point: { x: 10, y: 10 } },
      },
      type: "createRectangle",
    });
  }

  const pageCall = await callSuccess(context, "inspect_objects", { limit: 1 });
  const page = decodeToolResult(ObjectPageSchema, pageCall.envelope, "inspect_objects page");
  assert.equal(page.items.length, 1);
  assert.ok(page.nextCursor);
  assert.ok(page.nextCursor.length <= 2_048);
  const parsedCursor: unknown = JSON.parse(
    Buffer.from(page.nextCursor, "base64url").toString("utf8"),
  );
  const cursor = Schema.decodeUnknownSync(CursorPayloadViewSchema)(
    parsedCursor,
    strictDecodeOptions,
  );
  const forgedCursor = Buffer.from(
    JSON.stringify({
      ...cursor,
      revision: "forged-revision",
    }),
    "utf8",
  ).toString("base64url");
  const forgedCall = await callTypedError(
    context,
    "inspect_objects",
    { cursor: forgedCursor, limit: 1 },
    "AgentInputError",
  );
  assert.equal(forgedCall.result.isError, true);
  await inspectState(context);

  await callTypedError(context, "inspect_objects", { limit: 101 }, "AgentInputError", false);
  await callTypedError(
    context,
    "inspect_objects",
    { cursor: "a".repeat(2_049), limit: 1 },
    "AgentInputError",
    false,
  );
  await callTypedError(context, "render_view", { width: 2_001 }, "AgentInputError", false);

  const hitCall = await callSuccess(context, "query_geometry", {
    query: {
      kind: "hitTest",
      point: { x: 0, y: 0 },
      tolerance: 1_000_000,
    },
  });
  const hit = decodeToolResult(HitTestResultSchema, hitCall.envelope, "hitTest");
  assert.equal(hit.matches.length, 20);

  const largeState = await inspectState(context);
  const oversizedPreview = await callTypedError(
    context,
    "preview_command",
    {
      command: {
        payload: { title: "x".repeat(520 * 1_024) },
        type: "renameDocument",
      },
      expectedGeneration: largeState.sessionGeneration,
      expectedRevision: largeState.revision,
    },
    "AgentPermissionError",
  );
  assert.equal(oversizedPreview.result.isError, true);
  assert.deepEqual(await inspectState(context), largeState);
}

async function verifyConcurrentAndAbaCommits(context: ContractContext) {
  const base = await inspectState(context);
  const firstPreview = await previewOnly(context, base, "Concurrent first");
  const secondPreview = await previewOnly(context, base, "Concurrent second");
  const commitTool = requireTool(context.tools, "commit_preview");
  const firstArguments = {
    expectedGeneration: firstPreview.baseGeneration,
    expectedRevision: firstPreview.baseRevision,
    previewToken: firstPreview.previewToken,
  };
  const secondArguments = {
    expectedGeneration: secondPreview.baseGeneration,
    expectedRevision: secondPreview.baseRevision,
    previewToken: secondPreview.previewToken,
  };
  assertJsonSchemaAccepts(
    context.validator,
    commitTool.inputSchema,
    firstArguments,
    "first concurrent commit",
  );
  assertJsonSchemaAccepts(
    context.validator,
    commitTool.inputSchema,
    secondArguments,
    "second concurrent commit",
  );
  const concurrent = await Promise.all([
    context.driver.callEnvelope("commit_preview", firstArguments),
    context.driver.callEnvelope("commit_preview", secondArguments),
  ]);
  for (const call of concurrent) {
    assertOutputContract(context, commitTool, call.result);
    assertTextMirrorsStructuredContent(call.result, call.envelope);
  }
  const successes = concurrent.filter((call) => call.envelope.ok);
  const failures = concurrent.filter((call) => !call.envelope.ok);
  assert.equal(successes.length, 1);
  assert.equal(failures.length, 1);
  const stale = failures[0];
  assert.ok(stale);
  assert.equal(stale.result.isError, true);
  assertTypedError(stale.envelope, "AgentStaleGenerationError", "concurrent commit");

  const abaBase = await inspectState(context);
  const oldPreview = await previewOnly(context, abaBase, "ABA old preview");
  const detour = await previewCommit(context, {
    payload: { title: "ABA detour" },
    type: "renameDocument",
  });
  const undoCall = await callSuccess(context, "undo", {
    expectedGeneration: detour.sessionGeneration,
    expectedRevision: detour.revision,
  });
  const restored = decodeToolResult(MutationStateSchema, undoCall.envelope, "ABA undo");
  assert.equal(restored.revision, abaBase.revision);
  await callTypedError(
    context,
    "commit_preview",
    {
      expectedGeneration: oldPreview.baseGeneration,
      expectedRevision: oldPreview.baseRevision,
      previewToken: oldPreview.previewToken,
    },
    "AgentStaleGenerationError",
  );
}

async function verifyFreshProcessDeterminism(input: {
  readonly contractRoot: string;
  readonly rootDirectory: string;
  readonly serverPath: string;
}) {
  const scenario = agentEvalScenarios.find((candidate) => candidate.name === "negative-space");
  assert.ok(scenario, "negative-space scenario must exist");
  const run = (suffix: string) =>
    withServer(
      {
        fileRoot: path.join(input.contractRoot, `determinism-${suffix}`),
        name: `lupinum-agent-contract-determinism-${suffix}`,
        rootDirectory: input.rootDirectory,
        serverPath: input.serverPath,
      },
      async (connection) => {
        await connection.client.listTools();
        await scenario.run(connection.driver);
        const overview = await connection.driver.inspect();
        const document = textResource(await connection.driver.readResource("shape://document"));
        const exported = await connection.driver.exportSvg();
        return {
          document,
          revision: overview.revision,
          stderr: connection.stderr,
          svg: exported.svg,
        };
      },
    );

  const [first, second] = await Promise.all([run("a"), run("b")]);
  assert.equal(second.revision, first.revision);
  assert.equal(second.document, first.document);
  assert.equal(second.svg, first.svg);
  assert.ok(
    [...first.stderr, ...second.stderr].every((line) => !line.includes("MCP transport error")),
  );
  await writeFile(
    path.join(input.contractRoot, "deterministic-final.lshape.json"),
    first.document,
    "utf8",
  );
  await writeFile(path.join(input.contractRoot, "deterministic-final.svg"), first.svg, "utf8");
  return {
    documentBytes: Buffer.byteLength(first.document, "utf8"),
    revision: first.revision,
    scenario: scenario.name,
    svgBytes: Buffer.byteLength(first.svg, "utf8"),
  };
}

async function inspectState(context: ContractContext) {
  const call = await callSuccess(context, "inspect_workspace", {});
  return decodeToolResult(SessionStateSchema, call.envelope, "inspect_workspace");
}

async function previewOnly(
  context: ContractContext,
  state: Schema.Schema.Type<typeof SessionStateSchema>,
  title: string,
) {
  const call = await callSuccess(context, "preview_command", {
    command: {
      payload: { title },
      type: "renameDocument",
    },
    expectedGeneration: state.sessionGeneration,
    expectedRevision: state.revision,
  });
  return decodeToolResult(PreviewStateSchema, call.envelope, "rename preview");
}

async function previewCommit(context: ContractContext, command: unknown) {
  const state = await inspectState(context);
  const previewCall = await callSuccess(context, "preview_command", {
    command,
    expectedGeneration: state.sessionGeneration,
    expectedRevision: state.revision,
  });
  const preview = decodeToolResult(PreviewStateSchema, previewCall.envelope, "preview command");
  const commitCall = await callSuccess(context, "commit_preview", {
    expectedGeneration: preview.baseGeneration,
    expectedRevision: preview.baseRevision,
    previewToken: preview.previewToken,
  });
  return decodeToolResult(CommitStateSchema, commitCall.envelope, "commit preview");
}

async function callSuccess(context: ContractContext, toolName: string, args: unknown) {
  const tool = requireTool(context.tools, toolName);
  assertJsonSchemaAccepts(
    context.validator,
    tool.inputSchema,
    args,
    `${toolName} representative success input`,
  );
  const call = await context.driver.callEnvelope(toolName, args);
  assertOutputContract(context, tool, call.result);
  assertTextMirrorsStructuredContent(call.result, call.envelope);
  assert.equal(call.result.isError, false, `${toolName} unexpectedly returned an error`);
  assert.ok(call.envelope.ok, `${toolName} unexpectedly returned a typed failure`);
  context.successfulTools.add(toolName);
  return {
    envelope: call.envelope,
    result: call.result,
  };
}

async function callTypedError(
  context: ContractContext,
  toolName: string,
  args: unknown,
  expectedTag: string,
  inputShouldValidate = true,
) {
  const tool = requireTool(context.tools, toolName);
  if (inputShouldValidate) {
    assertJsonSchemaAccepts(
      context.validator,
      tool.inputSchema,
      args,
      `${toolName} typed domain-error input`,
    );
  } else {
    assertJsonSchemaRejects(
      context.validator,
      tool.inputSchema,
      args,
      `${toolName} bounded-input rejection`,
    );
  }
  const call = await context.driver.callEnvelope(toolName, args);
  assertOutputContract(context, tool, call.result);
  assertTextMirrorsStructuredContent(call.result, call.envelope);
  assert.equal(call.result.isError, true);
  assertTypedError(call.envelope, expectedTag, toolName);
  return call;
}

function requireTool(tools: readonly ListedTool[], name: string) {
  const tool = tools.find((candidate) => candidate.name === name);
  assert.ok(tool, `Missing MCP tool ${name}`);
  return tool;
}

function assertOutputContract(context: ContractContext, tool: ListedTool, result: CallToolResult) {
  assert.ok(tool.outputSchema, `${tool.name} must advertise an output schema`);
  assert.ok(result.structuredContent, `${tool.name} must return structured content`);
  assertJsonSchemaAccepts(
    context.validator,
    tool.outputSchema,
    result.structuredContent,
    `${tool.name} output`,
  );
}

function assertTextMirrorsStructuredContent(result: CallToolResult, envelope: AgentToolEnvelope) {
  const text = result.content.find((item) => item.type === "text");
  assert.ok(text && text.type === "text", "tool result must include text content");
  const parsed: unknown = JSON.parse(text.text);
  const encoded = Schema.encodeUnknownSync(AgentToolEnvelope)(envelope);
  assert.deepEqual(parsed, encoded);
}

function assertTypedError(envelope: AgentToolEnvelope, expectedTag: string, label: string) {
  assert.equal(envelope.ok, false, `${label} should return a typed error envelope`);
  if (envelope.ok) return;
  assert.equal(envelope.error._tag, expectedTag);
}

function assertJsonSchemaAccepts(
  validator: AjvJsonSchemaValidator,
  schema: ListedTool["inputSchema"],
  value: unknown,
  label: string,
) {
  const result = validator.getValidator(schema)(value);
  if (!result.valid) {
    assert.fail(`${label} did not validate: ${result.errorMessage}`);
  }
}

function assertJsonSchemaRejects(
  validator: AjvJsonSchemaValidator,
  schema: ListedTool["inputSchema"],
  value: unknown,
  label: string,
) {
  const result = validator.getValidator(schema)(value);
  if (result.valid) {
    assert.fail(`${label} unexpectedly validated`);
  }
}

function decodeToolResult<S extends Schema.Decoder<unknown>>(
  schema: S,
  envelope: AgentToolEnvelope,
  label: string,
): S["Type"] {
  assert.ok(envelope.ok, `${label} must have a success envelope`);
  return Schema.decodeUnknownSync(schema)(envelope.result);
}

async function withServer<A>(
  input: {
    readonly fileRoot: string;
    readonly name: string;
    readonly rootDirectory: string;
    readonly serverPath: string;
  },
  use: (connection: ConnectedServer) => Promise<A>,
) {
  await mkdir(input.fileRoot, { recursive: true });
  const stderr: string[] = [];
  const transport = new StdioClientTransport({
    args: [input.serverPath, "--mode", "drawing", "--file-root", input.fileRoot],
    command: process.execPath,
    cwd: input.rootDirectory,
    env: getDefaultEnvironment(),
    stderr: "pipe",
  });
  transport.stderr?.on("data", (chunk: Buffer | string) => {
    stderr.push(chunk.toString());
  });
  const client = new Client({
    name: input.name,
    version: "0.1.0",
  });
  const driver = new AgentEvalDriver(client);

  try {
    await client.connect(transport);
    return await use({ client, driver, stderr });
  } finally {
    await client.close();
  }
}
