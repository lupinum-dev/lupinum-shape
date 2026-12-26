import { createShapeDocument } from "@lupinum/shape/model";
import { renderDocument } from "./render";
import {
  exportSketchSvg,
  proposeExact,
  confidentProposals,
  importSupportedSvg,
  documentFacts,
  type Fact,
} from "@lupinum/shape/export";
import { renderSlides } from "./slideRender";
import { compareSvg, referenceDiffPng } from "../raster/compareSvg";
import { Effect, Schema } from "effect";
import { Buffer } from "node:buffer";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { strictDecodeOptions } from "@lupinum/shape/schema";
import type { AgentFileAccess } from "./fileAccess";
import type { AgentSessionAuthority } from "./sessionAuthority";
import {
  ImportSvgInput,
  AnalyzeMarkInput,
  RenderFactInput,
  ApplyBatchInput,
  ApplyExactInput,
  RenderSlidesInput,
  ExportSlidesInput,
  CompareReferenceInput,
  AgentRenderError,
  AgentInputError,
  AgentLimitError,
  AgentProtocolErrorSchema,
  AgentToolEnvelope,
  CommitPreviewInput,
  DescribeCommandInput,
  ExportSvgInput,
  InspectObjectsInput,
  PreviewCommandInput,
  PreviewCoreCommandSchema,
  ProjectPathInput,
  QueryGeometryInput,
  RenderViewInput,
  RevisionInput,
  SaveProjectInput,
  SetSelectionInput,
  malformedInput,
  type AgentProtocolError,
} from "../protocol";

const EmptyInputSchema = Schema.Record(Schema.String, Schema.Never);
const maximumToolResponseBytes = 24 * 1024 * 1024;

/** The full envelope is validated in code; listing it for every tool only costs the agent context. */
const outputSchema: NonNullable<Tool["outputSchema"]> = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    protocolVersion: { type: "number" },
    tool: { type: "string" },
    result: {},
    error: { type: "object", additionalProperties: true },
  },
  required: ["ok", "protocolVersion", "tool"],
  additionalProperties: false,
};

/** Any command by name. The full union is 150 kB; `describe_command` returns one schema at a time. */
const commandReference = {
  type: "object",
  description: "One CoreCommand. Call describe_command for the payload of a type.",
  properties: {
    type: { type: "string", enum: previewCommandTypes() },
    payload: { type: "object", additionalProperties: true },
  },
  required: ["type", "payload"],
  additionalProperties: false,
};

export const agentTools = [
  tool(
    "import_svg",
    "Import inline SVG or a file in the root as one undoable document replacement.",
    ImportSvgInput,
    { destructiveHint: true },
  ),
  tool(
    "analyze_mark",
    "List the current mark's facts, optionally filtered by kind.",
    AnalyzeMarkInput,
    { readOnlyHint: true },
  ),
  tool(
    "render_fact",
    "Render the current mark with one fact's focus outlined in red.",
    RenderFactInput,
    { readOnlyHint: true },
  ),
  tool(
    "render_slides",
    "Render the presentation: the whole deck as one picture, or one slide by its zero-based index. Lists the slides and what is wrong with them. Without a saved deck, shows a starter deck.",
    RenderSlidesInput,
    { readOnlyHint: true },
  ),
  tool(
    "export_slides",
    "Write the deck as one PNG, or one slide as SVG or PNG, within the configured file root.",
    ExportSlidesInput,
    { destructiveHint: true },
  ),
  tool(
    "compare_reference",
    "Compare the current mark with an SVG reference in the file root; return scores and a diff PNG.",
    CompareReferenceInput,
    { readOnlyHint: true },
  ),
  tool(
    "propose_exact",
    "List Make exact proposals and confident ids without executable commands.",
    EmptyInputSchema,
    { readOnlyHint: true },
  ),
  tool(
    "apply_exact",
    "Apply chosen or confident Make exact proposals as one undoable agent step.",
    ApplyExactInput,
    { destructiveHint: false },
  ),
  tool(
    "inspect_workspace",
    "Inspect the current document revision, bounds, counts, selection, history availability, solver status, and export summary.",
    EmptyInputSchema,
    { readOnlyHint: true },
  ),
  tool(
    "inspect_objects",
    "List exact resolved geometry with bounded revision-safe pagination and related constraints, dimensions, and regions.",
    InspectObjectsInput,
    { readOnlyHint: true },
  ),
  tool(
    "query_geometry",
    "Query exact geometry and relationships, nearest entities, directional extremes, or durable Region membership. Topmost uses minimum model-space Y; sampled curve distances are selection estimates.",
    QueryGeometryInput,
    { readOnlyHint: true },
  ),
  tool(
    "describe_command",
    "List canonical CoreCommand types or return the generated Effect JSON Schema used to validate commands.",
    DescribeCommandInput,
    { readOnlyHint: true },
  ),
  tool(
    "preview_command",
    "Run one canonical CoreCommand without mutating the document. Requires the inspected revision. replaceDocument is intentionally unavailable.",
    PreviewCommandInput,
    { idempotentHint: false, readOnlyHint: true },
    { command: commandReference },
  ),
  tool(
    "commit_preview",
    "Rerun and commit a signed preview only when the current revision and predicted result still match.",
    CommitPreviewInput,
    { destructiveHint: false, idempotentHint: false },
  ),
  tool(
    "apply_batch",
    "Apply 1–200 commands atomically as one agent step, including joins and holes. Returns compact object ids and solver status. replaceDocument is unavailable.",
    ApplyBatchInput,
    { destructiveHint: false, idempotentHint: false },
    { commands: { type: "array", minItems: 1, maxItems: 200, items: commandReference } },
  ),
  tool(
    "undo",
    "Undo the latest committed agent step against an expected revision.",
    RevisionInput,
    { destructiveHint: false, idempotentHint: false },
  ),
  tool("redo", "Redo the latest undone agent step against an expected revision.", RevisionInput, {
    destructiveHint: false,
    idempotentHint: false,
  }),
  tool(
    "set_selection",
    "Set bounded selection context after verifying every referenced object against the expected revision.",
    SetSelectionInput,
    { destructiveHint: false, idempotentHint: false },
  ),
  tool(
    "render_view",
    "Render the current document or a signed preview to PNG. Includes construction and source geometry for inspection.",
    RenderViewInput,
    { readOnlyHint: true },
  ),
  tool(
    "open_project",
    "Replace the current document from decoded project JSON inside the configured file root. Clears history.",
    ProjectPathInput,
    { destructiveHint: true, idempotentHint: false },
  ),
  tool(
    "save_project",
    "Save the inspected project revision inside the configured file root.",
    SaveProjectInput,
    { destructiveHint: true, idempotentHint: false },
  ),
  tool(
    "export_svg",
    "Return deterministic clean SVG for the inspected revision and optionally write it inside the configured file root.",
    ExportSvgInput,
    { destructiveHint: true, idempotentHint: false },
  ),
] satisfies Tool[];

export const callAgentTool = Effect.fn("Agent.callTool")(function* (
  session: AgentSessionAuthority,
  files: AgentFileAccess,
  name: string,
  args: unknown,
) {
  switch (name) {
    case "import_svg":
      return yield* toolEffect(
        name,
        Effect.gen(function* () {
          const input = yield* decodeInput(ImportSvgInput, name, args);
          if ((input.svg === undefined) === (input.path === undefined)) {
            return yield* Effect.fail(
              AgentInputError.make({ message: "Provide exactly one of svg or path" }),
            );
          }
          const state = yield* session.inspect();
          const resource = input.path ?? "shape://import/inline.svg";
          const authorization = yield* session.authorize({
            action: "Import SVG as one undoable document replacement",
            continuation: "replaceDocument",
            expectedRevision: state.revision,
            expectedGeneration: state.sessionGeneration,
            permissions: [
              "importExport",
              "destructive",
              "write",
              ...(input.path === undefined ? [] : ["file" as const]),
            ],
            resource,
          });
          const svg = input.svg ?? (yield* files.readSvg(input.path ?? ""));
          const imported = yield* Effect.try({
            try: () => importSupportedSvg(svg),
            catch: () => AgentInputError.make({ message: "Unable to import SVG" }),
          });
          if (!imported.ok) {
            return yield* Effect.fail(
              AgentInputError.make({
                message: imported.losses.map((loss) => loss.detail).join("; "),
              }),
            );
          }
          const document = createShapeDocument(imported.sketch, {}, input.title ?? "Imported SVG");
          const overview = yield* session.replaceDocument({
            document,
            expectedRevision: state.revision,
            expectedGeneration: state.sessionGeneration,
            ...(authorization.authorizationId
              ? { authorizationId: authorization.authorizationId }
              : {}),
            resource,
            undoable: true,
          });
          return {
            revision: overview.revision,
            title: document.title,
            entities: document.sketch.entities.length,
            regions: document.sketch.regions.length,
            notices: (imported.notices ?? []).map((notice) => notice.detail),
          };
        }),
      );
    case "analyze_mark":
      return yield* toolEffect(
        name,
        Effect.gen(function* () {
          const input = yield* decodeInput(AnalyzeMarkInput, name, args);
          const document = yield* session.currentDocument();
          const facts = yield* Effect.try({
            try: () =>
              documentFacts(document)
                .filter((fact) => input.kinds === undefined || input.kinds.includes(fact.kind))
                .map(factMetadata)
                .sort((a, b) => b.support - a.support || a.id.localeCompare(b.id)),
            catch: () => AgentInputError.make({ message: "Unable to analyze mark" }),
          });
          return { facts };
        }),
      );
    case "render_fact":
      return yield* Effect.gen(function* () {
        const effect = Effect.gen(function* () {
          const input = yield* decodeInput(RenderFactInput, name, args);
          const document = yield* session.currentDocument();
          const fact = yield* Effect.try({
            try: () => documentFacts(document).find((fact) => fact.id === input.id),
            catch: () => AgentInputError.make({ message: "Unable to analyze mark" }),
          });
          if (!fact)
            return yield* Effect.fail(
              AgentInputError.make({
                message: `The mark has no fact ${input.id}; call analyze_mark`,
              }),
            );
          const rendered = yield* renderDocument(document, {
            width: input.width ?? 800,
            focus: fact.focus,
          });
          return {
            rendered,
            metadata: { id: fact.id, sentence: fact.sentence, focus: factMetadata(fact).focus },
          };
        });
        return yield* effect.pipe(
          Effect.matchEffect({
            onFailure: (error) => toolFailure(name, error),
            onSuccess: ({ rendered, metadata }) =>
              toolSuccess(name, metadata, {
                type: "image",
                mimeType: "image/png",
                data: rendered.pngBase64,
              }),
          }),
        );
      });
    case "apply_exact":
      return yield* toolEffect(name, session.applyExact(args));
    case "propose_exact":
      return yield* toolEffect(
        name,
        Effect.gen(function* () {
          yield* decodeInput(EmptyInputSchema, name, args);
          const document = yield* session.currentDocument();
          return yield* Effect.try({
            try: () => {
              const proposals = proposeExact(document);
              return {
                proposals: proposals.map(({ id, kind, title, tier, deviation, dependsOn }) => ({
                  id,
                  kind,
                  title,
                  tier,
                  deviation,
                  dependsOn,
                })),
                confident: confidentProposals(proposals),
              };
            },
            catch: () => AgentInputError.make({ message: "Unable to propose exact rules" }),
          });
        }),
      );
    case "render_slides":
      return yield* Effect.gen(function* () {
        const effect = Effect.gen(function* () {
          const input = yield* decodeInput(RenderSlidesInput, name, args);
          const document = yield* session.currentDocument();
          return yield* renderSlides(document, input);
        });
        return yield* effect.pipe(
          Effect.matchEffect({
            onFailure: (error) => toolFailure(name, error),
            onSuccess: ({ contents, metadata }) =>
              typeof contents === "string"
                ? toolSuccess(name, { ...metadata, svg: contents })
                : toolSuccess(name, metadata, {
                    type: "image",
                    mimeType: "image/png",
                    data: contents.toString("base64"),
                  }),
          }),
        );
      });
    case "export_slides":
      return yield* toolEffect(
        name,
        Effect.gen(function* () {
          const input = yield* decodeInput(ExportSlidesInput, name, args);
          const state = yield* session.inspect();
          const snapshot = yield* session.authorize({
            action: "Export presentation slides",
            continuation: "none",
            expectedRevision: state.revision,
            expectedGeneration: state.sessionGeneration,
            permissions: input.overwrite
              ? ["file", "importExport", "destructive"]
              : ["file", "importExport"],
            resource: input.path,
          });
          const { contents, metadata } = yield* renderSlides(snapshot.document, input);
          const path = yield* files.writeOutput({
            path: input.path,
            contents,
            overwrite: input.overwrite ?? false,
            operation: "exportSlides",
          });
          return {
            path,
            bytes: typeof contents === "string" ? Buffer.byteLength(contents) : contents.byteLength,
            ...metadata,
          };
        }),
      );
    case "compare_reference":
      return yield* Effect.gen(function* () {
        const effect = Effect.gen(function* () {
          const input = yield* decodeInput(CompareReferenceInput, name, args);
          const state = yield* session.inspect();
          const { document } = yield* session.authorize({
            action: "Compare the mark with a reference SVG",
            continuation: "none",
            expectedRevision: state.revision,
            expectedGeneration: state.sessionGeneration,
            permissions: ["read", "file"],
            resource: input.referencePath,
          });
          const reference = yield* files.readSvg(input.referencePath);
          return yield* Effect.try({
            try: () => {
              const mark = exportSketchSvg(document.sketch).svg;
              return {
                scores: compareSvg(mark, reference),
                png: referenceDiffPng(reference, mark),
              };
            },
            catch: () => AgentRenderError.make({ message: "Unable to compare reference SVG" }),
          });
        });
        return yield* effect.pipe(
          Effect.matchEffect({
            onFailure: (error) => toolFailure(name, error),
            onSuccess: (value) =>
              toolSuccess(name, value.scores, {
                type: "image",
                mimeType: "image/png",
                data: value.png.toString("base64"),
              }),
          }),
        );
      });
    case "inspect_workspace":
      return yield* toolEffect(
        name,
        decodeInput(EmptyInputSchema, name, args).pipe(Effect.flatMap(() => session.inspect())),
      );
    case "inspect_objects":
      return yield* toolEffect(name, session.inspectObjects(args));
    case "query_geometry":
      return yield* toolEffect(name, session.queryGeometry(args));
    case "describe_command":
      return yield* toolEffect(
        name,
        decodeInput(DescribeCommandInput, name, args).pipe(
          Effect.flatMap((input) => describeCommand(input.type)),
        ),
      );
    case "preview_command":
      return yield* toolEffect(name, session.preview(args));
    case "commit_preview":
      return yield* toolEffect(name, session.commit(args));
    case "apply_batch":
      return yield* toolEffect(name, session.applyBatch(args));
    case "undo":
      return yield* toolEffect(name, session.undo(args));
    case "redo":
      return yield* toolEffect(name, session.redo(args));
    case "set_selection":
      return yield* toolEffect(name, session.setSelection(args));
    case "render_view": {
      const rendered = yield* session.render(args).pipe(
        Effect.match({
          onFailure: (error) => ({ error }),
          onSuccess: (value) => ({ value }),
        }),
      );
      if ("error" in rendered) {
        return yield* toolFailure(name, rendered.error);
      }
      const metadata = {
        bounds: rendered.value.bounds,
        height: rendered.value.height,
        mimeType: rendered.value.mimeType,
        preview: rendered.value.preview,
        revision: rendered.value.revision,
        selectedEntityIds: rendered.value.selectedEntityIds,
        sessionGeneration: rendered.value.sessionGeneration,
        viewBox: rendered.value.viewBox,
        visibleEntityIds: rendered.value.visibleEntityIds,
        warnings: rendered.value.warnings,
        width: rendered.value.width,
      };
      return yield* toolSuccess(name, metadata, {
        data: rendered.value.pngBase64,
        mimeType: "image/png",
        type: "image",
      });
    }
    case "open_project":
      return yield* toolEffect(
        name,
        decodeInput(ProjectPathInput, name, args).pipe(
          Effect.flatMap((input) =>
            session
              .authorize({
                action: "Open a project in the paired Studio",
                continuation: "replaceDocument",
                expectedGeneration: input.expectedGeneration,
                expectedRevision: input.expectedRevision,
                permissions: ["file", "importExport", "destructive", "write"],
                resource: input.path,
              })
              .pipe(
                Effect.flatMap((authorization) =>
                  files
                    .readProject(input.path)
                    .pipe(Effect.map((opened) => ({ authorization, opened }))),
                ),
                Effect.flatMap(({ authorization, opened }) =>
                  session
                    .replaceDocument({
                      ...(authorization.authorizationId
                        ? { authorizationId: authorization.authorizationId }
                        : {}),
                      document: opened.document,
                      expectedGeneration: input.expectedGeneration,
                      expectedRevision: input.expectedRevision,
                      resource: input.path,
                    })
                    .pipe(
                      Effect.map((overview) => ({
                        overview,
                        path: opened.path,
                      })),
                    ),
                ),
              ),
          ),
        ),
      );
    case "save_project":
      return yield* toolEffect(
        name,
        decodeInput(SaveProjectInput, name, args).pipe(
          Effect.flatMap((input) =>
            session
              .authorize({
                action: input.overwrite ? "Overwrite a project file" : "Save a project file",
                continuation: "markSaved",
                expectedGeneration: input.expectedGeneration,
                expectedRevision: input.expectedRevision,
                permissions: [
                  "file",
                  "importExport",
                  ...(input.overwrite ? (["destructive"] as const) : []),
                ],
                resource: input.path,
              })
              .pipe(
                Effect.flatMap((snapshot) =>
                  files
                    .saveProject({
                      document: snapshot.document,
                      overwrite: input.overwrite ?? false,
                      path: input.path,
                    })
                    .pipe(Effect.map((saved) => ({ saved, snapshot }))),
                ),
                Effect.flatMap(({ saved, snapshot }) =>
                  session
                    .markSavedRevision(
                      snapshot.revision,
                      snapshot.authorizationId
                        ? {
                            authorizationId: snapshot.authorizationId,
                            expectedGeneration: snapshot.sessionGeneration,
                            resource: input.path,
                          }
                        : undefined,
                    )
                    .pipe(
                      Effect.map((overview) => ({
                        currentRevision: overview.revision,
                        overview,
                        savedRevision: snapshot.revision,
                        ...saved,
                      })),
                    ),
                ),
              ),
          ),
        ),
      );
    case "export_svg":
      return yield* toolEffect(
        name,
        decodeInput(ExportSvgInput, name, args).pipe(
          Effect.flatMap((input) =>
            session
              .authorize({
                action: input.path
                  ? input.overwrite
                    ? "Overwrite an SVG export"
                    : "Write an SVG export"
                  : "Export SVG",
                continuation: "none",
                expectedGeneration: input.expectedGeneration,
                expectedRevision: input.expectedRevision,
                permissions: [
                  "importExport",
                  ...(input.path ? (["file"] as const) : []),
                  ...(input.overwrite ? (["destructive"] as const) : []),
                ],
                resource: input.path ?? "shape://export/current.svg",
              })
              .pipe(
                Effect.flatMap((snapshot) =>
                  files
                    .exportSvg({
                      document: snapshot.document,
                      overwrite: input.overwrite ?? false,
                      ...(input.path ? { path: input.path } : {}),
                    })
                    .pipe(
                      Effect.map((exported) => ({
                        exportedRevision: snapshot.revision,
                        ...exported,
                      })),
                    ),
                ),
              ),
          ),
        ),
      );
    default:
      return yield* toolFailure(
        name,
        AgentInputError.make({
          message: `Unknown Lupinum tool: ${name}`,
        }),
      );
  }
});

function tool(
  name: string,
  description: string,
  input: Schema.Top,
  annotations: NonNullable<Tool["annotations"]>,
  /** Listed instead of the full schema of these properties. */
  listed: Readonly<Record<string, object>> = {},
): Tool {
  return {
    annotations: {
      destructiveHint: annotations.destructiveHint ?? false,
      idempotentHint: annotations.idempotentHint ?? false,
      openWorldHint: false,
      readOnlyHint: annotations.readOnlyHint ?? false,
      title: name,
    },
    description,
    inputSchema: listedSchema(objectJsonSchema(input), listed),
    name,
    outputSchema,
  };
}

/** Swaps in the listed properties and drops definitions nothing points at any more. */
function listedSchema(
  schema: Tool["inputSchema"],
  listed: Readonly<Record<string, object>>,
): Tool["inputSchema"] {
  if (!Object.keys(listed).length) return schema;
  const definitions = isJsonObject(schema.$defs) ? schema.$defs : {};
  // The root may only point at its definition; the properties to swap are there.
  const named = typeof schema.$ref === "string" ? definitions[schema.$ref.slice(8)] : schema;
  const root = isJsonObject(named) ? named : schema;
  const properties = {
    ...(isJsonObject(root.properties) ? root.properties : {}),
    ...listed,
  } as NonNullable<Tool["inputSchema"]["properties"]>;
  const kept: Record<string, unknown> = {};
  const keep = (value: unknown) => {
    for (const [, name] of JSON.stringify(value).matchAll(/"#\/\$defs\/([^"]+)"/g)) {
      if (!name || name in kept) continue;
      kept[name] = definitions[name];
      keep(definitions[name]);
    }
  };
  keep(properties);
  return { ...root, type: "object", properties, $defs: kept };
}

function objectJsonSchema(schema: Schema.Top): Tool["inputSchema"] {
  // What a call would refuse, the listed schema refuses too.
  const document = Schema.toJsonSchemaDocument(schema, strictDecodeOptions);
  return { ...document.schema, $defs: document.definitions, type: "object" };
}

function decodeInput<S extends Schema.Top>(schema: S, toolName: string, input: unknown) {
  return Schema.decodeUnknownEffect(schema)(input, strictDecodeOptions).pipe(
    Effect.mapError(malformedInput(toolName)),
  );
}

function previewCommandTypes(): string[] {
  return PreviewCoreCommandSchema.members.map((member) => member.fields.type.literal).sort();
}

function describeCommand(
  type: string | undefined,
): Effect.Effect<Record<string, unknown>, AgentInputError> {
  const commandTypes = previewCommandTypes();
  if (type && !commandTypes.includes(type)) {
    return Effect.fail(
      AgentInputError.make({
        message: `Unknown CoreCommand type: ${type}`,
      }),
    );
  }
  if (!type) {
    return Effect.succeed({
      commandTypes,
      unavailableCommandTypes: ["replaceDocument"],
    });
  }
  const member = PreviewCoreCommandSchema.members.find(
    (candidate) => candidate.fields.type.literal === type,
  );
  if (!member) {
    return Effect.fail(
      AgentInputError.make({
        message: `CoreCommand type is unavailable through preview_command: ${type}`,
      }),
    );
  }
  const schema = objectJsonSchema(member);
  const definitions = isJsonObject(schema.$defs) ? schema.$defs : {};
  const wireExample = jsonSchemaExample(schema, definitions);
  return Effect.succeed({
    commandType: type,
    functionExample: `${type}(${JSON.stringify(
      isJsonObject(wireExample) && isJsonObject(wireExample.payload) ? wireExample.payload : {},
      null,
      2,
    )})`,
    schema,
    wireExample,
  });
}

function jsonSchemaExample(
  schema: unknown,
  definitions: Readonly<Record<string, unknown>>,
  seen: ReadonlySet<string> = new Set(),
): unknown {
  if (!isJsonObject(schema)) return null;
  if (typeof schema.$ref === "string") {
    const prefix = "#/$defs/";
    if (!schema.$ref.startsWith(prefix) || seen.has(schema.$ref)) return null;
    const key = schema.$ref.slice(prefix.length);
    const referenced = definitions[key];
    return jsonSchemaExample(referenced, definitions, new Set([...seen, schema.$ref]));
  }
  if ("const" in schema) return schema.const;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];
  const alternatives = Array.isArray(schema.anyOf)
    ? schema.anyOf
    : Array.isArray(schema.oneOf)
      ? schema.oneOf
      : null;
  if (alternatives && alternatives.length > 0) {
    return jsonSchemaExample(alternatives[0], definitions, seen);
  }
  if (schema.type === "object" || isJsonObject(schema.properties)) {
    const properties = isJsonObject(schema.properties) ? schema.properties : {};
    const required = new Set(Array.isArray(schema.required) ? schema.required : []);
    return Object.fromEntries(
      Object.entries(properties)
        .filter(([key]) => required.has(key))
        .map(([key, property]) => [key, jsonSchemaExample(property, definitions, seen)]),
    );
  }
  if (schema.type === "array") {
    return [jsonSchemaExample(schema.items, definitions, seen)];
  }
  if (schema.type === "boolean") return false;
  if (schema.type === "integer" || schema.type === "number") {
    return typeof schema.minimum === "number"
      ? schema.minimum
      : typeof schema.exclusiveMinimum === "number"
        ? schema.exclusiveMinimum + 1
        : 1;
  }
  if (schema.type === "string") {
    const title = typeof schema.title === "string" ? schema.title.toLowerCase() : "";
    if (title.includes("point")) return "p1";
    if (title.includes("constraint")) return "c1";
    if (title.includes("dimension")) return "d1";
    if (title.includes("region")) return "r1";
    if (title.includes("entity")) return "e1";
    return "value";
  }
  return null;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toolEffect<A, E extends AgentProtocolError, R>(
  name: string,
  effect: Effect.Effect<A, E, R>,
) {
  return effect.pipe(
    Effect.matchEffect({
      onFailure: (error) => toolFailure(name, error),
      onSuccess: (result) => toolSuccess(name, result),
    }),
  );
}

function toolSuccess(
  toolName: string,
  result: unknown,
  image?: {
    readonly data: string;
    readonly mimeType: string;
    readonly type: "image";
  },
) {
  const responseBytes = jsonBytes(result) + (image ? Buffer.byteLength(image.data, "utf8") : 0);
  if (responseBytes > maximumToolResponseBytes) {
    return toolFailure(
      toolName,
      AgentLimitError.make({
        actual: responseBytes,
        limit: maximumToolResponseBytes,
        message: `Tool response exceeds ${maximumToolResponseBytes} bytes`,
        operation: toolName,
      }),
    );
  }
  return encodeEnvelope({
    ok: true,
    protocolVersion: 1,
    result,
    tool: toolName,
  }).pipe(
    Effect.map((envelope) => ({
      content: [textContent(JSON.stringify(envelope)), ...(image ? [image] : [])],
      envelope,
      isError: false,
    })),
  );
}

function jsonBytes(value: unknown) {
  try {
    return Buffer.byteLength(JSON.stringify(value), "utf8");
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function toolFailure(toolName: string, error: AgentProtocolError) {
  return Schema.encodeUnknownEffect(AgentProtocolErrorSchema)(error).pipe(
    Effect.orDie,
    Effect.flatMap((encodedError) =>
      encodeEnvelope({
        error: encodedError,
        ok: false,
        protocolVersion: 1,
        tool: toolName,
      }),
    ),
    Effect.map((envelope) => ({
      content: [textContent(JSON.stringify(envelope))],
      envelope,
      isError: true,
    })),
  );
}

function encodeEnvelope(input: unknown) {
  return Schema.decodeUnknownEffect(AgentToolEnvelope)(input, strictDecodeOptions).pipe(
    Effect.flatMap((decoded) => Schema.encodeUnknownEffect(AgentToolEnvelope)(decoded)),
    Effect.orDie,
  );
}

function textContent(text: string): {
  readonly text: string;
  readonly type: "text";
} {
  return { text, type: "text" };
}

function factMetadata(fact: Fact) {
  const round = (value: number) => Math.round(value * 10_000) / 10_000;
  return {
    id: fact.id,
    kind: fact.kind,
    provenance: fact.provenance,
    tier: fact.tier,
    deviation: round(fact.deviation),
    support: round(fact.support),
    focus: { x: round(fact.focus.x), y: round(fact.focus.y), radius: round(fact.focus.radius) },
    values: Object.fromEntries(
      Object.entries(fact.values).map(([key, value]) => [key, round(value)]),
    ),
    sentence: fact.sentence,
  };
}
