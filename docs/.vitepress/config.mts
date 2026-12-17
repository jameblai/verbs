import { defineConfig } from "vitepress";
import { withMermaid } from "vitepress-plugin-mermaid";

const config = withMermaid(
  defineConfig({
    title: "Verbs",
    description:
      "Connect assistants and scripts to Linux desktop apps with type-safe actions.",
    themeConfig: {
      search: { provider: "local" },
      outline: [2, 3],
      nav: [
        { text: "Start here", link: "/start/install" },
        { text: "Build apps", link: "/build/providers" },
        {
          text: "How it works",
          link: "/concepts/connections-and-confirmation",
        },
        { text: "Rationale", link: "/rationale" },
        { text: "Source", link: "https://git.blair.nz/jamesblair/verbs" },
      ],
      sidebar: [
        {
          text: "Start here",
          items: [
            { text: "Install", link: "/start/install" },
            { text: "MCP bridge", link: "/start/mcp-bridge" },
            { text: "CLI", link: "/start/cli" },
            { text: "Notes demo", link: "/start/notes-demo" },
          ],
        },
        {
          text: "Build apps",
          items: [
            { text: "TypeScript providers", link: "/build/providers" },
            { text: "TypeScript clients", link: "/build/clients" },
            {
              text: "Action schemas and results",
              link: "/build/actions-and-schemas",
            },
          ],
        },
        {
          text: "How Verbs works",
          items: [
            {
              text: "Connections and confirmation",
              link: "/concepts/connections-and-confirmation",
            },
            { text: "Prompts", link: "/concepts/prompts" },
            {
              text: "Identity and security",
              link: "/concepts/identity-and-security",
            },
          ],
        },
        {
          text: "Reference",
          items: [
            { text: "D-Bus interfaces", link: "/reference/dbus" },
            { text: "Limits and errors", link: "/reference/limits-and-errors" },
          ],
        },
        {
          text: "Rationale",
          items: [{ text: "Why Verbs works this way", link: "/rationale" }],
        },
      ],
    },
  }),
);

// vitepress-plugin-mermaid lists transitive mermaid deps bare in
// optimizeDeps.include, which fails under Bun's isolated node_modules layout.
const mermaidTransitiveDeps = new Set([
  "@braintree/sanitize-url",
  "dayjs",
  "debug",
  "cytoscape-cose-bilkent",
  "cytoscape",
]);
config.vite ??= {};
config.vite.optimizeDeps ??= {};
config.vite.optimizeDeps.include = [
  "mermaid",
  ...(config.vite.optimizeDeps.include ?? []).map((dep) =>
    mermaidTransitiveDeps.has(dep) ? `mermaid > ${dep}` : dep,
  ),
];

export default config;
