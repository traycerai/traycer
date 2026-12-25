// Writes loader.generated.ts: the sandbox document the web app frames every
// MCP App in. Run `bun build.mjs` here after a change to
// clients/gui-app/src/lib/sandbox/sandbox-loader.ts or what it bundles.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildSandboxIndex } from "../../../../../../../gui-app/vite/sandbox-assets.ts";

// The bundler names each font by its path on the building machine.
const html = (await buildSandboxIndex()).replace(
  /(\/\/ sandbox-font:)\S*\/node_modules\//g,
  "$1",
);
await writeFile(
  join(import.meta.dirname, "loader.generated.ts"),
  "// Written by build.mjs from the gui-app sandbox loader. Do not edit.\n" +
    `export const appLoader =\n  ${JSON.stringify(html)};\n`,
);
console.log(`${Math.round(html.length / 1024)} KB`);
