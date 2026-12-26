import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    dts: true,
    entry: [
      "src/index.ts",
      "src/commands.ts",
      "src/constraints.ts",
      "src/export.ts",
      "src/geometry.ts",
      "src/model.ts",
      "src/schema.ts",
      "src/transactions.ts",
    ],
    format: ["esm"],
    sourcemap: true,
  },
});
