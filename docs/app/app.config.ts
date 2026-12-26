// Options of the docs layer. Link texts live in i18n/en.json (`docs.footer.<id>`).
export default defineAppConfig({
  docs: {
    logo: { light: "/icon-light.svg", dark: "/icon-dark.svg" },
    nav: [{ id: "studio", href: "https://shape.lupinum.com/studio/" }],
    social: [
      {
        icon: "docs:github",
        href: "https://github.com/lupinum-dev/lupinum-shape",
        label: "GitHub",
      },
      { icon: "docs:discord", href: "https://discord.lupinum.com", label: "Discord" },
    ],
    repository: { url: "https://github.com/lupinum-dev/lupinum-shape", branch: "main" },
    footer: {
      links: [
        { id: "imprint", href: "https://lupinum.com/impressum" },
        { id: "privacy", href: "https://lupinum.com/datenschutz" },
      ],
    },
  },
});
