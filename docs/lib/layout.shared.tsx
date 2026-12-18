import type { BaseLayoutProps, LinkItemType } from "fumadocs-ui/layouts/shared";
import { appName, sourceRepositoryUrl } from "./shared";

const sourceLink: LinkItemType = {
  text: "Source",
  url: sourceRepositoryUrl,
  external: true,
};

// Docs pages get section navigation from the page tree, so only the home
// layout lists the sections as links. Listing them in DocsLayout too would
// duplicate the tree and highlight two sidebar items on the same page.
const sectionLinks: LinkItemType[] = [
  { text: "Start here", url: "/start" },
  { text: "Build apps", url: "/build" },
  { text: "How it works", url: "/concepts" },
  { text: "Rationale", url: "/rationale" },
];

export function docsLayoutOptions(): BaseLayoutProps {
  return {
    nav: { title: appName },
    links: [sourceLink],
  };
}

export function homeLayoutOptions(): BaseLayoutProps {
  return {
    nav: { title: appName },
    links: [...sectionLinks, sourceLink],
  };
}
