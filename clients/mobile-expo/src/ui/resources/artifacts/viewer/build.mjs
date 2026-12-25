// Writes ../page.generated.ts: the viewer page with its script and styles in
// one text. Run `bun build.mjs` here after a change under page/, or to the
// gui-app sandbox and canvas sources it bundles.
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../../../../../../..");

/** `font.woff2?inline`, as Vite reads it. */
const inlineFiles = {
  name: "inline-files",
  setup(build) {
    build.onResolve({ filter: /\?inline$/ }, async (args) => {
      const found = await build.resolve(args.path.replace(/\?inline$/, ""), {
        kind: args.kind,
        resolveDir: args.resolveDir,
        importer: args.importer,
      });
      return { path: found.path, namespace: "inline" };
    });
    build.onLoad({ filter: /.*/, namespace: "inline" }, async (args) => ({
      contents: await readFile(args.path),
      loader: "dataurl",
    }));
  },
};

/** The slides take one number from a module that draws the desktop's viewer. */
const slideGutter = {
  name: "slide-gutter",
  setup(build) {
    build.onLoad({ filter: /shadow-document-viewer\.tsx$/ }, async (args) => {
      const source = await readFile(args.path, "utf8");
      const [line] =
        /export const SHADOW_DOCUMENT_PAGE_GUTTER_PX = \d+;/.exec(source) ?? [];
      if (line === undefined) throw new Error("The slide gutter has moved.");
      return { contents: line, loader: "ts" };
    });
  },
};

const result = await build({
  entryPoints: [join(here, "page/main.ts")],
  bundle: true,
  write: false,
  metafile: true,
  minify: true,
  // The page scripts are written into each artifact from their own source
  // text, so nothing in them may lean on a helper outside.
  target: "safari16.4",
  format: "iife",
  legalComments: "none",
  tsconfig: join(root, "clients/gui-app/tsconfig.json"),
  plugins: [inlineFiles, slideGutter],
  define: {
    "process.env.NODE_ENV": '"production"',
    "import.meta.env": "{}",
  },
});
const script = result.outputFiles[0].text.replaceAll("</script", "<\\/script");
const { code: style } = await import("esbuild").then(({ transform }) =>
  readFile(join(here, "page/style.css"), "utf8").then((css) =>
    transform(css, { loader: "css", minify: true }),
  ),
);
await writeFile(
  join(here, "page.generated.ts"),
  "// Written by build.mjs from page/. Do not edit.\n" +
    `export const viewerStyle = ${JSON.stringify(style)};\n` +
    `export const viewerScript = ${JSON.stringify(script)};\n`,
);
const parts = Object.entries(Object.values(result.metafile.outputs)[0].inputs)
  .sort(([, a], [, b]) => b.bytesInOutput - a.bytesInOutput)
  .slice(0, 12);
console.log(`${Math.round(script.length / 1024)} KB`);
for (const [path, { bytesInOutput }] of parts)
  console.log(`${Math.round(bytesInOutput / 1024)} KB  ${path}`);
