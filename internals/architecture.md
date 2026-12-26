# Architecture

One rule carries the design: a checked command is applied to an immutable document and gives a committed, a no-op or a rejected result. A committed result holds the evidence to repeat and to reverse the change. Studio, the MCP server and the logo tools all go through it.

## Packages and what they own

| Unit                 | Owns                                                                                        | Must not own                            |
| -------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------- |
| `packages/shape`     | Documents, schemas, commands, rules, geometry, transactions, slides, SVG and project export | Vue, the DOM, session state, MCP        |
| `packages/shape-mcp` | The MCP boundary, logo projects, the drawing session, the gateway to Studio, file access    | Its own command rules, Studio state     |
| `apps/studio`        | Interaction, the open document, browser files, the user's side of the agent connection      | Its own command rules, Node file access |

`shape` knows neither of the others. Studio and the server import only its public entry points, and Studio takes only `@lupinum/shape-mcp/attached-protocol` from the server.

## `packages/shape`

| Folder         | Content                                                                |
| -------------- | ---------------------------------------------------------------------- |
| `model`        | Documents, entities, ids, parameters, dimensions                       |
| `schema`       | Effect schemas for everything durable. TypeScript types come from them |
| `geometry`     | Geometry and topology questions                                        |
| `constraints`  | One record of behaviour per rule kind, equations and the solver        |
| `commands`     | Command types, one handler per command, undo steps                     |
| `transactions` | Patches, their reversal and their check                                |
| `analysis`     | What a mark is built from, in words, and when a ratio may be named     |
| `fit`          | Free curves read as exact arcs and lines (Make exact)                  |
| `export`       | SVG, project files, SVG import; `export/deck` renders slides           |

The files in `src/*.ts` are the public entry points. A value is public only when Studio, the server or a user needs it.

A command runs like this:

```text
executeCommand(before, command)
  -> handler: patches for this command
  -> solve all connected rules, or reject and keep `before`
  -> drop patches without effect
  -> derive the reverse, apply both ways, compare
  -> validate the document
  -> committed | no-op | rejected
```

A refused change is data. An exception is a bug.

A new rule kind does not compile until it says how it is checked and solved. The solver is bounded and deterministic; there is no fallback.

## Logo projects: `packages/shape-mcp/src/logo`

```text
.logo.json (spec.ts)
  -> build.ts: exact outline and a ShapeDocument
     -> draw, sketch, sheet, compare, measure: pictures and measured facts
     -> present: slides through the deck renderer of packages/shape
     -> mockups, export: pictures, delivery files, .lshape.json for Studio
```

The description is the only source; everything in the logo's folder can be written again from it and from `settings.json`. Nothing in a description runs as code. A slide names a ratio only when `analysis/ratios.ts` in `packages/shape` says it is true.

The working method for agents exists once, in `skills/logo/SKILL.md`. The server's `logo` prompt hands out that file. The format exists once for agents, in the description of `draw` (`tools.ts`); the docs page "Logo format" explains it to people. Change both together.

## Exact drawing: `src/document` and `src/attached`

One set of tools works on two owners of the document:

- `drawing` mode: the server owns one document, its selection and its history.
- `studio` mode: Studio owns everything. The server asks for a fresh snapshot for each operation and keeps no copy. The connection is a WebSocket on the loopback address, paired once with a short-lived secret.

Every change names the revision it was made for. A preview is signed; the commit runs the command again and compares the evidence. If anything changed in between, it is refused.

`src/evidence` keeps a bounded log of the session without documents, paths or secrets.

## Shape Studio: `apps/studio/src`

| Folder  | Content                                                                       |
| ------- | ----------------------------------------------------------------------------- |
| `core`  | Camera, snapping, handles, tools, delivery files. No Vue                      |
| `state` | The open document, history, autosave, agent bridge. Every change is a command |
| `agent` | The socket to an agent, protocol checks and limits                            |
| `ui`    | Vue components for Build, Preview and Present                                 |

## Where to add things

| Change                | Start in                                      | It also needs                                        |
| --------------------- | --------------------------------------------- | ---------------------------------------------------- |
| Command               | `shape/src/schema/coreCommand.ts`             | A handler, history tests                             |
| Rule kind             | `shape/src/constraints`                       | Its check and equations, solver tests                |
| Durable data          | `shape/src/schema`                            | A round-trip test, a format decision                 |
| Shape of a logo       | `shape-mcp/src/logo/spec.ts`, `shapes.ts`     | The guide in `tools.ts`, the docs page "Logo format" |
| Slide or mockup       | `shape-mcp/src/logo/present.ts`, `mockups.ts` | A look at the picture, the docs page "Logo tools"    |
| MCP tool for drawings | `shape-mcp/src/document/tools.ts`             | A strict schema, the contract check in `eval`        |
| Studio operation      | `apps/studio/src/state/operations.ts`         | One undo step, the docs page "Studio tools"          |

## Known limits

- `studio.ts`, `StudioCanvas.vue`, `StudioInspector.vue` and `logo/present.ts` have 1,500 to 1,900 lines each. Each is the one owner of one thing. Split one when a part gets a second user, not for its length.
- Limits for agents (`src/document/resourceLimits.ts`) bound document size, numbers and evaluation time. Evaluation cannot be interrupted; a result that took too long is thrown away.
- Studio reads its slide fonts from `packages/shape`, where `scripts/build-fonts.ts` writes them.
