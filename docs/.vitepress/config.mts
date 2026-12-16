import { defineConfig } from "vitepress";
import { withMermaid } from "vitepress-plugin-mermaid";

export default withMermaid(
  defineConfig({
    title: "Verbs",
    description:
      "Draft specification for Linux desktop applications to expose actions over D-Bus through a user-session broker.",
    markdown: {
      anchor: {
        slugify: (str) =>
          str
            .trim()
            .toLowerCase()
            .replace(/[^\w\s-]/g, "")
            .replace(/\s+/g, "-"),
      },
    },
    themeConfig: {
      search: {
        provider: "local",
      },
      outline: {
        level: [2, 3],
      },
      nav: [
        { text: "Specification", link: "/verbs" },
        { text: "Rationale", link: "/rationale" },
      ],
      sidebar: [
        {
          text: "Documentation",
          items: [
            { text: "Specification", link: "/verbs" },
            { text: "Rationale", link: "/rationale" },
          ],
        },
      ],
    },
  }),
);
