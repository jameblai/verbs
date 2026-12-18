import { copyFile, readdir } from "node:fs/promises";
import path from "node:path";

const outDir = path.join(import.meta.dirname, "../out");

const skippedDirs = new Set(["_next", "_not-found", "404"]);

// The VitePress site linked to /start/install.html, so keep that URL working
// next to /start/install/index.html.
async function copyDirectoryIndexAsHtml(dir: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  if (dir !== outDir && entries.some((entry) => entry.name === "index.html")) {
    await copyFile(path.join(dir, "index.html"), `${dir}.html`);
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || skippedDirs.has(entry.name)) continue;
    await copyDirectoryIndexAsHtml(path.join(dir, entry.name));
  }
}

await copyDirectoryIndexAsHtml(outDir);
