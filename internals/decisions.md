# Decisions

A short, dated log of choices a future maintainer or agent might otherwise undo.
Add one line per decision: `Dn (YYYY-MM-DD): decision — why.` Replace a line
when a decision changes; git keeps the history.

- D1 (2026-12-26): Start from the Lupinum OSS `library-monorepo` starter — every Lupinum repository shares one release, security and CI setup, so fixes to the standard apply everywhere.
- D2 (2026-12-26): `@lupinum/shape-mcp` starts in `logo` mode without options — most people come to design a logo, and one command must be enough.
- D3 (2026-12-26): Studio is a static app that the docs site serves at `/studio/` — one domain, one deployment, and the agent connection can name one fixed origin.
- D4 (2026-12-26): The server writes only inside one folder and knows no environment variables — what it may touch is visible in the command that starts it.
- D5 (2026-12-26): Examples are real tool output, and docs and README show those files — a picture cannot promise what the tools do not do. The companies in them are invented.
- D6 (2026-12-26): Only fonts with an open licence are bundled — users may use the results without buying anything.
- D7 (2026-12-26): Mockups are flat drawings, not photos — they show size and colour honestly and stay editable.
- D8 (2026-12-26): CI also runs the MCP, packed-package and browser checks — each guards something users touch that unit tests cannot see.
- D9 (2026-12-26): Every picture goes through `packages/shape-mcp/src/raster/rasterize.ts` — the renderer ends the process when a layer lies outside the picture, and one guard in one place prevents that.
