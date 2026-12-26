# @lupinum/shape-mcp

An MCP server that lets an AI agent design logos from exact geometry: sketches, clean marks, client slides, mockups and delivery files.

![The construction of Fermata, a Pegel business card and the Tandem app icon, made by an agent](https://raw.githubusercontent.com/lupinum-dev/lupinum-shape/main/docs/public/images/overview.png)

## Use

Run this in the folder where your logos should live. You need Node.js 22.18 or later, 24 or 26.

```bash
claude mcp add shape -- npx -y @lupinum/shape-mcp
```

For agents with a JSON configuration:

```json
{
  "mcpServers": {
    "shape": { "command": "npx", "args": ["-y", "@lupinum/shape-mcp"] }
  }
}
```

Start a new session and write: "Design a logo with the shape tools", followed by your brief. In Claude Code, `/mcp__shape__logo` starts the same with the working method included.

The server reads and writes only one folder, `logos` by default. Change it with `--file-root`.

## Documentation

- [Make your first logo](https://shape.lupinum.com/docs/get-started)
- [Logo tools](https://shape.lupinum.com/docs/logo-tools) and [logo format](https://shape.lupinum.com/docs/logo-format)
- [Work with an agent in Shape Studio](https://shape.lupinum.com/docs/connect-an-agent-to-studio)
- [Server options](https://shape.lupinum.com/docs/server-options)

The package also contains these pages for the installed version, in `dist/agent/AGENTS.md`, and the working method as a skill, in `skills/logo/SKILL.md`.

## Agent setup

`@lupinum/shape-mcp` ships its documentation inside the package for coding
agents such as Claude Code, Codex and Cursor. The pages match the installed
version, so an agent does not follow the website for a different version.

To set it up, give your coding agent this task:

```text
Set up @lupinum/shape-mcp for coding agents as described under "Agent setup" in its README.
```

### Steps for the agent

1. Find `node_modules/@lupinum/shape-mcp/dist/agent/AGENTS.md`. Look in the
   directory of the project that depends on `@lupinum/shape-mcp` first, then
   in its parent directories up to the repository root (workspaces can hoist
   packages). Read it; it lists the documentation pages.
2. Add the section below to the project's agent instructions: `AGENTS.md`, or
   `CLAUDE.md` if the project has only that file. If it has neither, create
   `AGENTS.md`. Write the path relative to the repository root, through
   `node_modules/@lupinum/shape-mcp` (for example
   `apps/web/node_modules/@lupinum/shape-mcp/...` in a workspace). Never write
   a resolved path such as `node_modules/.pnpm/...`: it contains the version and
   breaks after an upgrade. If a section for `@lupinum/shape-mcp` already
   exists, leave it as it is.

   Use the path you found in place of the sample path:

   ```md
   ## @lupinum/shape-mcp

   Before you change code that uses @lupinum/shape-mcp, read
   `node_modules/@lupinum/shape-mcp/dist/agent/AGENTS.md` and the pages it
   lists. They document the installed version. Prefer them over what you
   remember about this package and over the website.
   ```

3. Do not copy the documentation into the project and do not install a skill.
   The section points into the installed package, so it stays correct after
   every upgrade or downgrade.

If the file does not exist, the installed version has no packaged
documentation. Read the package README and its TypeScript types instead.

## License

[MIT](https://github.com/lupinum-dev/lupinum-shape/blob/main/LICENSE) © Lupinum OG.
