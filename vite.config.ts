import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite-plus";

const source = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** Tests and Studio read the packages from their source, so no build is needed first. */
export const sourceAliases = [
  {
    find: /^@lupinum\/shape-mcp\/attached-protocol$/,
    replacement: source("./packages/shape-mcp/src/attached/attachedProtocol.ts"),
  },
  { find: /^@lupinum\/shape$/, replacement: source("./packages/shape/src/index.ts") },
  { find: /^@lupinum\/shape\/(.+)$/, replacement: source("./packages/shape/src/$1.ts") },
];

const generated = [
  "**/.nuxt/**",
  "**/.output/**",
  "**/dist/**",
  "docs/.ginko/**",
  "docs/public/examples/**",
];

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify("test") },
  fmt: {
    ignorePatterns: [
      ...generated,
      // Changesets writes the changelogs in the release job, which runs no formatter.
      "**/CHANGELOG.md",
      "pnpm-lock.yaml",
      // Kept identical to the Lupinum OSS starter.
      ".github/**",
      ".changeset/**",
      "scripts/*.mjs",
      "docs/scripts/**",
      // Written by the logo tools and Studio.
      "examples/**",
    ],
  },
  lint: {
    ignorePatterns: [...generated, "scripts/*.mjs", "docs/**"],
    options: { typeAware: true, typeCheck: true },
    // Reading `ref.value` alone in a computed is how Vue learns about a dependency.
    rules: { "no-unused-expressions": "off" },
  },
  plugins: [vue()],
  resolve: { alias: sourceAliases },
  test: {
    include: ["apps/*/src/**/*.test.ts", "packages/*/{src,eval}/**/*.test.ts"],
    // The solver tests take a few seconds alone and longer when every core is busy.
    testTimeout: 30_000,
  },
});
