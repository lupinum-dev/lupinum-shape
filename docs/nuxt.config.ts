import { fileURLToPath } from "node:url";
import ginko from "./ginko.config.ts";

export default defineNuxtConfig({
  extends: ["@lupinum/ginko-docs"],
  modules: ["@lupinum/ginko/nuxt"],
  app: {
    head: {
      link: [
        { rel: "icon", type: "image/svg+xml", href: "/icon.svg" },
        { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
      ],
      meta: [
        { property: "og:image", content: "https://shape.lupinum.com/og-image.png" },
        { name: "twitter:card", content: "summary_large_image" },
      ],
    },
  },
  css: ["~/assets/css/main.css"],
  // Shape Studio, from its own build (`pnpm docs:build` makes it first).
  nitro: {
    publicAssets: [
      {
        dir: fileURLToPath(new URL("../apps/studio/dist", import.meta.url)),
        baseURL: "/studio",
        maxAge: 0,
      },
    ],
  },
  compatibilityDate: "2026-12-01",
  ginko,
});
