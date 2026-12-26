<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/public/icon-dark.svg">
    <img src="docs/public/icon-light.svg" width="96" alt="Lupinum Shape icon">
  </picture>
</p>
<h1 align="center">Lupinum Shape</h1>
<p align="center">Give your AI agent a drawing board for logos: exact geometry, client slides, mockups and files.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@lupinum/shape-mcp"><img alt="npm" src="https://img.shields.io/npm/v/@lupinum/shape-mcp"></a>
  <a href="https://github.com/lupinum-dev/lupinum-shape/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/lupinum-dev/lupinum-shape/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/lupinum-dev/lupinum-shape/blob/main/LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <a href="https://discord.lupinum.com"><img alt="Discord" src="https://img.shields.io/badge/Discord-join%20the%20chat-5865F2?logo=discord&logoColor=white"></a>
</p>

![From left to right: the construction of Fermata, a Pegel business card and the Tandem app icon, made by an agent](docs/public/images/overview.png)

## Why use Lupinum Shape?

An agent that writes SVG by hand guesses coordinates. With Lupinum Shape it describes circles, lines and gaps, and the tools compute the outline, measure it and send back a picture. So curves are true arcs, gaps are equal, and one number changes them all.

You get a full logo project from one conversation:

1. a numbered sheet of 16 to 24 rough ideas, from which you choose;
2. a clean mark with its name, checked down to 16 px;
3. a presentation (PDF, SVG, PNG) whose numbers are measured in the mark;
4. mockups with real words, from the business card to the shop sign;
5. a delivery folder with mark, wordmark, lockups, app icon and favicon.

## Installation

You need Node.js 22.18 or later, 24 or 26, and an agent that supports [MCP](https://modelcontextprotocol.io) and shows images.

Run this in the folder where your logos should live:

```bash
claude mcp add shape -- npx -y @lupinum/shape-mcp
```

For Codex, Cursor and other agents, see [Make your first logo](https://shape.lupinum.com/docs/get-started).

## Quick start

Start a new session of your agent and give it a brief:

```text
Design a logo with the shape tools.

Pegel builds river gauges and flood warning software for councils.
It must look calm and exact. People see it on metal boxes at the river,
in an app, and on reports. No wave and no water drop.

Sketch first and show me the sheet. I choose by number.
```

![The sheet of sketches the agent shows](examples/logos/pegel/sketches.png)

Answer with a number, then ask for the presentation, the mockups and the files. Everything is written into the folder `logos`.

## Examples

[Pegel, Fermata and Tandem](examples/README.md) are complete projects with brief, description, slides and mockups. The companies are invented.

## Draw by hand

[Shape Studio](https://shape.lupinum.com/studio/) runs in the browser, without an account. It opens every logo an agent made, or you draw your own with dimensions, relations and construction lines. An agent can also [join you in the open drawing](https://shape.lupinum.com/docs/connect-an-agent-to-studio).

![Shape Studio](docs/public/images/studio-build.png)

## Packages

| Package                                    | What it is                                                |
| ------------------------------------------ | --------------------------------------------------------- |
| [`@lupinum/shape-mcp`](packages/shape-mcp) | The MCP server for agents                                 |
| [`@lupinum/shape`](packages/shape)         | The TypeScript library: commands, rules, undo, SVG export |

Shape Studio is in [`apps/studio`](apps/studio). It is not published to npm.

## What it does not do

It does not judge taste, and it does not search for similar trademarks. A person chooses the idea, and someone should check the mark before you register it. It is not made for illustrations.

## Documentation

Read the full documentation at [shape.lupinum.com](https://shape.lupinum.com). The project is young: before 1.0, minor versions can change the API and the file formats.

## Agent setup

This is for projects that use the TypeScript library in their code.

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

## Contributing

Read [CONTRIBUTING.md](.github/CONTRIBUTING.md). Run `pnpm verify` before you open a pull request.

## Support and security

Ask questions in the [Lupinum OSS Discord](https://discord.lupinum.com). Report vulnerabilities privately as described in [SECURITY.md](.github/SECURITY.md).

## License

[MIT](LICENSE) © Lupinum OG. The bundled fonts have their own open licences, see [FONT-LICENSES.txt](packages/shape/FONT-LICENSES.txt).
