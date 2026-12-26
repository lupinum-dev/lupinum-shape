import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite-plus";
import { sourceAliases } from "../../vite.config";
import { version } from "./package.json" with { type: "json" };

export default defineConfig(({ command }) => ({
  // The documentation site serves the build at this address.
  base: command === "build" ? "/studio/" : "/",
  define: { __APP_VERSION__: JSON.stringify(version) },
  plugins: [vue()],
  resolve: { alias: sourceAliases },
}));
