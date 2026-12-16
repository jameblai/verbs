import { defineConfig } from "vitepress";
import { withMermaid } from "vitepress-plugin-mermaid";

export default withMermaid(
  defineConfig({
    title: "Verbs",
    description:
      "Draft specification for Linux desktop applications to expose actions over D-Bus through a user-session broker.",
    markdown: {
      anchor: {
        // VitePress prefixes numeric headings (e.g. "1. Conventions") with "_",
        // which breaks the Contents links in spec/verbs.md.
        slugify: (s) =>
          s
            .trim()
            .toLowerCase()
            .replace(/[^\w\s-]/g, "")
            .replace(/\s+/g, "-"),
      },
    },
    themeConfig: {
      search: { provider: "local" },
      outline: [2, 3],
      nav: [
        { text: "Specification", link: "/verbs" },
        { text: "Rationale", link: "/rationale" },
        { text: "Source", link: "https://git.blair.nz/jamesblair/verbs" },
      ],
      sidebar: [
        { text: "Specification", link: "/verbs" },
        { text: "Rationale", link: "/rationale" },
      ],
    },
  }),
);
