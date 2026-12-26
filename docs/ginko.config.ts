// The docs: Markdown in content/ (home.md and docs/), the frame from @lupinum/ginko-docs.
// The site reads only files; it needs no Ginko platform.
import { defineSite } from "@lupinum/ginko";
import { components, docsCollection, docsHome } from "@lupinum/ginko-docs/config";

export default defineSite({
  name: "Lupinum Shape",
  url: "https://shape.lupinum.com",
  timeZone: "Europe/Vienna",
  week: { firstDay: "mo", workdays: ["mo", "tu", "we", "th", "fr"] },
  locales: ["en"],
  currency: "EUR",
  seo: {
    description:
      "Lupinum Shape gives an AI agent the tools to design logos from exact geometry: sketches, clean marks, client slides, mockups and files.",
    color: "#c2410c",
  },
  agents: { description: "Use this site to learn and operate Lupinum Shape." },
  // A link to a missing heading fails the build (the default is a warning).
  linkCheck: { anchors: "error" },
  pages: { home: "/" },
  entries: { docs: "/docs/[slug]" },
  components,
  studio: { id: "lupinum-shape-docs", bricks: [] },
  bricks: { home: docsHome(), docs: docsCollection() },
});
