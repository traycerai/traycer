// Bundles the page that draws diagrams into `generated.ts`, which the app ships
// as text. Run after a change in this folder:
// bun src/ui/chat/markdown/diagram/page/build.mjs
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));

/** Its formulas need HTML inside the drawing, which cannot become a picture. */
const noFormulas = {
  name: "no-formulas",
  setup(build) {
    build.onResolve({ filter: /^katex$/ }, () => ({
      path: "katex",
      namespace: "none",
    }));
    build.onLoad({ filter: /.*/, namespace: "none" }, () => ({
      contents: "export default { renderToString: (text) => text }",
    }));
  },
};

const result = await build({
  entryPoints: [join(here, "entry.ts")],
  bundle: true,
  write: false,
  minify: true,
  target: "safari16.4",
  format: "iife",
  legalComments: "none",
  tsconfig: join(here, "../../../../../../../gui-app/tsconfig.json"),
  plugins: [noFormulas],
});
const script = result.outputFiles[0].contents;
const packed = gzipSync(script, { level: 9 }).toString("base64");
await writeFile(
  join(here, "generated.ts"),
  "// Written by build.mjs. Do not edit.\n" +
    `export const packedScript = ${JSON.stringify(packed)};\n`,
);
console.log(
  `${Math.round(script.length / 1024)} KB, ${Math.round(packed.length / 1024)} KB packed`,
);
