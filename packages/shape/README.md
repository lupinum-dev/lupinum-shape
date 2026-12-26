# @lupinum/shape

Exact 2D geometry for logos in TypeScript: typed commands, dimensions and relations, undo, slides and clean SVG. It is the engine of [Lupinum Shape](https://shape.lupinum.com). It has no user interface and needs no browser.

## Installation

You need Node.js 22.18 or later, 24 or 26, or a bundler. The package is ES modules only.

```bash
pnpm add @lupinum/shape effect
```

## Quick start

```ts
import { createDocument, executeCommand, exportSketchSvg } from "@lupinum/shape";

const result = executeCommand(createDocument({ title: "Circle" }), {
  type: "createCircle",
  payload: {
    center: { kind: "new", point: { x: 0, y: 0 } },
    construction: false,
    radius: 25,
  },
});

if (result.status === "committed") console.log(exportSketchSvg(result.after.sketch).svg);
else if (result.status === "rejected") console.error(result.diagnostics);
```

A command never changes the document you pass in. A change that breaks a rule is `rejected` with a reason, and nothing is thrown.

## Documentation

- [Use the library](https://shape.lupinum.com/docs/use-the-library)
- [Entry points, limits and SVG import](https://shape.lupinum.com/docs/library)

## Agent setup

`@lupinum/shape` ships its documentation inside the package for coding
agents such as Claude Code, Codex and Cursor. The pages match the installed
version, so an agent does not follow the website for a different version.

To set it up, give your coding agent this task:

```text
Set up @lupinum/shape for coding agents as described under "Agent setup" in its README.
```

### Steps for the agent

1. Find `node_modules/@lupinum/shape/dist/agent/AGENTS.md`. Look in the
   directory of the project that depends on `@lupinum/shape` first, then
   in its parent directories up to the repository root (workspaces can hoist
   packages). Read it; it lists the documentation pages.
2. Add the section below to the project's agent instructions: `AGENTS.md`, or
   `CLAUDE.md` if the project has only that file. If it has neither, create
   `AGENTS.md`. Write the path relative to the repository root, through
   `node_modules/@lupinum/shape` (for example
   `apps/web/node_modules/@lupinum/shape/...` in a workspace). Never write
   a resolved path such as `node_modules/.pnpm/...`: it contains the version and
   breaks after an upgrade. If a section for `@lupinum/shape` already
   exists, leave it as it is.

   Use the path you found in place of the sample path:

   ```md
   ## @lupinum/shape

   Before you change code that uses @lupinum/shape, read
   `node_modules/@lupinum/shape/dist/agent/AGENTS.md` and the pages it
   lists. They document the installed version. Prefer them over what you
   remember about this package and over the website.
   ```

3. Do not copy the documentation into the project and do not install a skill.
   The section points into the installed package, so it stays correct after
   every upgrade or downgrade.

If the file does not exist, the installed version has no packaged
documentation. Read the package README and its TypeScript types instead.

## License

[MIT](https://github.com/lupinum-dev/lupinum-shape/blob/main/LICENSE) © Lupinum OG. The bundled fonts have their own open licences, see `FONT-LICENSES.txt`.
