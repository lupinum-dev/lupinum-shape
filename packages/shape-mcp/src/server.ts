#!/usr/bin/env node

import { Buffer } from "node:buffer";
import { Effect, Exit, FileSystem, ManagedRuntime, Scope } from "effect";
import { NodeFileSystem } from "@effect/platform-node";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { createDocument, serializeShapeDocument } from "@lupinum/shape/model";
import { createAttachedAgentSession } from "./attached/attachedSession";
import {
  startAttachedGateway,
  type AttachedGateway,
  type AttachedGatewayPairing,
} from "./attached/attachedGateway";
import { startLogoServer } from "./logo/server";
import { createAgentFileAccess } from "./document/fileAccess";
import { copyPairingDescriptorToClipboard } from "./attached/pairingClipboard";
import { writePairingDescriptorFile } from "./attached/pairingDescriptorFile";
import { createDrawingSession } from "./document/session";
import {
  createAgentSessionEvidenceRecorder,
  type AgentSessionEvidenceRecorder,
} from "./evidence/sessionEvidence";
import { version } from "../package.json" with { type: "json" };
import { parseServerConfig, type ServerConfig } from "./serverConfig";
import { drawingSessionAuthority, type AgentSessionAuthority } from "./document/sessionAuthority";
import { agentTools, callAgentTool } from "./document/tools";

const runtime = ManagedRuntime.make(NodeFileSystem.layer);
const config = parseServerConfig(process.argv.slice(2));
const files = createAgentFileAccess(config.fileRoot);
const maximumTextResourceBytes = 10 * 1024 * 1024;
let server: Server | null = null;
let attachedGateway: AttachedGateway | null = null;
let attachedPairing: AttachedGatewayPairing | null = null;
let attachedScope: Scope.Closeable | null = null;
let evidenceRecorder: AgentSessionEvidenceRecorder | null = null;
let closing = false;

async function main() {
  if (config.mode === "logo") {
    server = await startLogoServer(config.fileRoot!);
    return;
  }
  const session = await createSession(config);
  const mcp = new Server(
    {
      name: "lupinum-shape",
      version,
    },
    {
      capabilities: {
        resources: {},
        tools: {},
      },
      instructions: `${
        config.mode === "studio"
          ? "This session is paired with Shape Studio. The Studio owns the live document, history, selection, draft, viewport, and permissions. "
          : "This session owns one drawing. "
      }Inspect the current revision, preview one canonical CoreCommand, optionally render it, then commit the signed preview. Query to measure; render to judge. Never guess generated IDs—read them from changes or inspect_objects.`,
    },
  );
  server = mcp;
  mcp.onerror = (error) => writeStderr(`MCP transport error: ${error.message}`);

  mcp.setRequestHandler(ListToolsRequestSchema, () =>
    Promise.resolve({
      tools: agentTools,
    }),
  );

  mcp.setRequestHandler(CallToolRequestSchema, (request) =>
    runtime
      .runPromise(
        callToolWithEvidence(session, request.params.name, request.params.arguments ?? {}),
      )
      .then((result): CallToolResult => ({
        content: result.content,
        isError: result.isError,
        structuredContent: result.envelope,
      })),
  );

  mcp.setRequestHandler(ListResourcesRequestSchema, () =>
    Promise.resolve({
      resources: [
        {
          description: "Small current workspace summary",
          mimeType: "application/json",
          name: "workspace-summary",
          uri: "shape://workspace/summary",
        },
        {
          description: "Full canonical Lupinum project document",
          mimeType: "application/json",
          name: "document",
          uri: "shape://document",
        },
        {
          description: "Bounded resolved scene projection",
          mimeType: "application/json",
          name: "scene",
          uri: "shape://scene",
        },
        {
          description: "Current inspection render",
          mimeType: "image/png",
          name: "viewport",
          uri: "shape://viewport/current.png",
        },
        {
          description: "Current clean deterministic SVG export",
          mimeType: "image/svg+xml",
          name: "export-svg",
          uri: "shape://export/current.svg",
        },
        {
          description:
            "Bounded, redacted agent-session evidence with canonical committed transactions",
          mimeType: "application/json",
          name: "agent-session-evidence",
          uri: "shape://agent/session-evidence",
        },
      ],
    }),
  );

  mcp.setRequestHandler(ReadResourceRequestSchema, (request) => {
    switch (request.params.uri) {
      case "shape://workspace/summary":
        return runtime.runPromise(session.inspect()).then((overview) => ({
          contents: [
            boundedTextResource(
              request.params.uri,
              "application/json",
              `${JSON.stringify(overview, null, 2)}\n`,
            ),
          ],
        }));
      case "shape://document":
        return runtime.runPromise(session.currentDocument()).then((document) => ({
          contents: [
            boundedTextResource(
              request.params.uri,
              "application/json",
              serializeShapeDocument(document),
            ),
          ],
        }));
      case "shape://scene":
        return runtime.runPromise(session.inspectObjects({ limit: 100 })).then((scene) => ({
          contents: [
            boundedTextResource(
              request.params.uri,
              "application/json",
              `${JSON.stringify(scene, null, 2)}\n`,
            ),
          ],
        }));
      case "shape://viewport/current.png":
        return runtime.runPromise(session.render({ width: 1000 })).then((rendered) => ({
          contents: [
            {
              blob: rendered.pngBase64,
              mimeType: "image/png",
              uri: request.params.uri,
            },
          ],
        }));
      case "shape://export/current.svg":
        return runtime
          .runPromise(
            session.inspect().pipe(
              Effect.flatMap((overview) =>
                session.authorize({
                  action: "Read the current SVG export",
                  continuation: "none",
                  expectedGeneration: overview.sessionGeneration,
                  expectedRevision: overview.revision,
                  permissions: ["importExport"],
                  resource: request.params.uri,
                }),
              ),
              Effect.flatMap((authorized) =>
                files.exportSvg({
                  document: authorized.document,
                  overwrite: false,
                }),
              ),
            ),
          )
          .then((exported) => ({
            contents: [boundedTextResource(request.params.uri, "image/svg+xml", exported.svg)],
          }));
      case "shape://agent/session-evidence":
        return runtime
          .runPromise(
            ensureEvidenceRecorder(session).pipe(
              Effect.flatMap((recorder) => recorder.exportJson()),
            ),
          )
          .then((evidence) => ({
            contents: [
              boundedTextResource(request.params.uri, "application/json", `${evidence}\n`),
            ],
          }));
      default:
        return Promise.reject(
          new McpError(ErrorCode.InvalidParams, `Unknown Lupinum resource: ${request.params.uri}`),
        );
    }
  });

  const transport = new StdioServerTransport();
  await mcp.connect(transport);
  if (config.mode === "drawing") {
    const overview = await runtime.runPromise(session.inspect());
    writeStderr(
      `Lupinum Shape ready, drawing (${overview.revision})${
        config.fileRoot ? `; file root ${config.fileRoot}` : "; file operations disabled"
      }`,
    );
  } else {
    writeStderr(
      `Lupinum Shape ready for Studio${
        config.fileRoot ? `; file root ${config.fileRoot}` : "; file operations disabled"
      }`,
    );
  }
}

const callToolWithEvidence = Effect.fn("AgentServer.callToolWithEvidence")(function* (
  session: AgentSessionAuthority,
  name: string,
  args: unknown,
) {
  const before = yield* session.inspect().pipe(Effect.option);
  const result = yield* callAgentTool(session, files, name, args);
  if (before._tag === "None") return result;

  const recorder = evidenceRecorderAt(before.value.revision);
  const currentRevision = yield* session.inspect().pipe(
    Effect.map((overview) => overview.revision),
    Effect.catch(() =>
      Effect.succeed(revisionFromEnvelope(result.envelope) ?? before.value.revision),
    ),
  );
  yield* recorder
    .recordToolCall({
      currentRevision,
      envelope: result.envelope,
      input: args,
      toolName: name,
    })
    .pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          writeStderr(`Agent session evidence skipped: ${error.message}`);
        }),
      ),
    );
  return result;
});

function ensureEvidenceRecorder(session: AgentSessionAuthority) {
  if (evidenceRecorder) return Effect.succeed(evidenceRecorder);
  return session.inspect().pipe(Effect.map((overview) => evidenceRecorderAt(overview.revision)));
}

function evidenceRecorderAt(initialRevision: string) {
  evidenceRecorder ??= createAgentSessionEvidenceRecorder({
    clientMetadata:
      config.mode === "studio" && attachedPairing
        ? {
            name: attachedPairing.studio.name,
            permissions: attachedPairing.permissions,
            version: attachedPairing.studio.version,
          }
        : { transport: "mcp-stdio" },
    initialRevision,
    mode: config.mode === "studio" ? "studio" : "drawing",
  });
  return evidenceRecorder;
}

function revisionFromEnvelope(envelope: unknown): string | undefined {
  if (!isRecord(envelope)) return undefined;
  if (envelope.ok === false && isRecord(envelope.error)) {
    return documentRevisionField(envelope.error.actualRevision);
  }
  if (envelope.ok !== true || !isRecord(envelope.result)) {
    return undefined;
  }
  const result = envelope.result;
  return (
    documentRevisionField(result.revision) ??
    documentRevisionField(result.currentRevision) ??
    documentRevisionField(result.baseRevision) ??
    (isRecord(result.overview) ? documentRevisionField(result.overview.revision) : undefined)
  );
}

function documentRevisionField(value: unknown) {
  return typeof value === "string" && /^sha256:[0-9a-f]{64}$/.test(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function openedProject(project: string) {
  try {
    return (await runtime.runPromise(files.readProject(project))).document;
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new Error(
      `Cannot open --project ${project}: ${reason}. Name an existing project, or leave --project out to start an empty drawing.`,
      { cause },
    );
  }
}

async function createSession(serverConfig: ServerConfig): Promise<AgentSessionAuthority> {
  if (serverConfig.mode === "drawing") {
    const initialDocument = serverConfig.project
      ? await openedProject(serverConfig.project)
      : createDocument({ title: "Agent sketch" });
    return drawingSessionAuthority(createDrawingSession(initialDocument));
  }

  const scope = await runtime.runPromise(Scope.make());
  attachedScope = scope;
  const gateway = await runtime.runPromise(
    startAttachedGateway({
      allowedOrigins: serverConfig.allowedOrigins,
    }).pipe(Scope.provide(scope)),
  );
  attachedGateway = gateway;
  const descriptorHandoff = await runtime.runPromise(
    writePairingDescriptorFile(gateway.descriptor).pipe(Scope.provide(scope)),
  );
  const copied =
    serverConfig.copyPairingToClipboard &&
    copyPairingDescriptorToClipboard(descriptorHandoff.contents);
  if (copied) {
    writeStderr("Pairing details copied to the clipboard.");
    writeStderr("Next: open Agent in Shape Studio, paste, then choose Pair agent.");
  } else if (serverConfig.copyPairingToClipboard) {
    writeStderr("The system clipboard was unavailable; use the fallback file below.");
  }
  writeStderr(`Fallback pairing file: ${descriptorHandoff.path}`);
  runtime.runFork(
    gateway.awaitPairing.pipe(
      Effect.tap((paired) =>
        Effect.sync(() => {
          attachedPairing = paired;
          writeStderr(`Paired ${paired.studio.name} ${paired.studio.version}`);
        }),
      ),
      Effect.catch((error) =>
        Effect.sync(() => {
          writeStderr(`Studio pairing ended: ${error.message}`);
        }),
      ),
      Effect.ensuring(
        FileSystem.FileSystem.pipe(
          Effect.flatMap((fs) => fs.remove(descriptorHandoff.path, { force: true })),
          Effect.ignore,
        ),
      ),
    ),
  );
  return createAttachedAgentSession(gateway);
}

async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  writeStderr(`Stopping Lupinum Shape after ${signal}`);
  try {
    if (server) await server.close();
    if (attachedGateway) {
      await runtime.runPromise(attachedGateway.close);
      attachedGateway = null;
      attachedPairing = null;
    }
    if (attachedScope) {
      await runtime.runPromise(Scope.close(attachedScope, Exit.void));
      attachedScope = null;
    }
    await runtime.dispose();
  } catch (cause) {
    writeStderr(cause instanceof Error ? cause.message : String(cause));
    process.exitCode = 1;
  }
}

function boundedTextResource(uri: string, mimeType: string, text: string) {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > maximumTextResourceBytes) {
    throw new McpError(
      ErrorCode.InvalidRequest,
      `Resource exceeds ${maximumTextResourceBytes} bytes`,
    );
  }
  return { mimeType, text, uri };
}

function writeStderr(message: string) {
  process.stderr.write(`${message}\n`);
}

// The agent is gone. An open Studio connection would otherwise keep this process alive.
process.stdin.once("end", () => {
  void shutdown("the agent left");
});
process.once("SIGINT", () => {
  void shutdown("SIGINT");
});
process.once("SIGTERM", () => {
  void shutdown("SIGTERM");
});

void main().catch(async (cause: unknown) => {
  writeStderr(cause instanceof Error ? cause.message : String(cause));
  process.exitCode = 1;
  await shutdown("startup failure");
});
