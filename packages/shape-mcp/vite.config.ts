import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    dts: true,
    entry: ["src/attached/attachedProtocol.ts", "src/server.ts"],
    format: ["esm"],
    sourcemap: true,
  },
});
