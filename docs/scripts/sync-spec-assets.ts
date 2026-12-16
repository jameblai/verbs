import { cpSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const docsDir = resolve(import.meta.dir, "..");
const specDir = resolve(docsDir, "..", "spec");
const publicDir = resolve(docsDir, "public");

for (const dir of ["dbus", "schema"]) {
  const dest = resolve(publicDir, dir);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  cpSync(resolve(specDir, dir), dest, { recursive: true });
}
