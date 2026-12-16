import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { desktopEntry } from "@verbs/verbs";
import { APP_ID } from "./actions.ts";

const applications = join(
  process.env["XDG_DATA_HOME"] || join(homedir(), ".local/share"),
  "applications",
);
const path = join(applications, `${APP_ID}.desktop`);
const quote = (arg: string) =>
  `"${arg.replace(/["`$\\]/g, "\\$&").replaceAll("%", "%%")}"`;

if (process.argv[2] === "uninstall") {
  rmSync(path, { force: true });
  console.log(`Removed ${path}`);
} else {
  mkdirSync(applications, { recursive: true });
  const exec = [
    process.execPath,
    "run",
    "--cwd",
    resolve(import.meta.dir, ".."),
    "start",
  ];
  writeFileSync(
    path,
    desktopEntry({
      appId: APP_ID,
      name: "Verbs Notes",
      comment: "Notes that assistants can read and change through Verbs",
      icon: "accessories-text-editor",
      exec: exec.map(quote).join(" "),
    }),
  );
  console.log(`Installed ${path}`);
}
