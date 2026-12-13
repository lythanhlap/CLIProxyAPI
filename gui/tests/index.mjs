// Entry point so `node --test gui/tests/` works: Node resolves a directory argument through
// this package's "main". It loads every *.test.mjs file in this folder into one test run.
// (`node --test "gui/tests/*.test.mjs"` runs each file in its own process instead.)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
for (const f of fs.readdirSync(here).filter((n) => n.endsWith(".test.mjs")).sort()) {
  await import(pathToFileURL(path.join(here, f)).href);
}
