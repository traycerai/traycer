/* eslint-disable @typescript-eslint/no-require-imports */
"use strict";

const { readFileSync } = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");

const workspaceRoot = path.resolve(__dirname, "..");
const protocolRoot = path.resolve(workspaceRoot, "../../protocol");

/**
 * Every bundle the main process and its windows load: `entry` from the
 * desktop root, `output` from `dist/`. Output layout matches what
 * `main-process.ts:resolvePreloadPath`,
 * `first-launch-setup.ts:resolveSplashPreloadPath`, and `package.json:main`
 * expect.
 */
const desktopBundles = [
  {
    label: "electron-main",
    entry: "src/electron-main/main-process.ts",
    output: "main/index.js",
  },
  {
    label: "electron-preload",
    entry: "src/electron-preload/preload-bridge.ts",
    output: "preload/index.js",
  },
  {
    label: "guest-prompt-preload",
    entry: "src/electron-preload/guest-prompt-preload.ts",
    output: "preload/guest-prompt.js",
  },
];

const zodLanguage = /[\\/]zod[\\/](?:.*[\\/])?locales[\\/]([^\\/]+)\.[cm]?js$/;

/**
 * Leaves zod's error texts in English only. zod reaches its list of about
 * fifty languages through namespace exports, which esbuild keeps whole and
 * runs at start, and no desktop code selects a language.
 */
const zodInEnglish = {
  name: "zod-in-english",
  setup(build) {
    build.onLoad(
      { filter: /[\\/]zod[\\/]v4[\\/]locales[\\/]index\.js$/ },
      (args) => ({
        contents: 'export { default as en } from "./en.js";\n',
        loader: "js",
        resolveDir: path.dirname(args.path),
      }),
    );
  },
};

/** Refuses a bundle that still holds one of zod's other languages. */
function assertZodInEnglish(metafile, file) {
  const others = Object.keys(metafile.inputs).filter((input) => {
    const language = zodLanguage.exec(input)?.[1];
    return language !== undefined && !["en", "index"].includes(language);
  });
  if (others.length === 0) return;
  throw new Error(
    `${file} holds ${others.length} of zod's languages besides English, such as ${others[0]}; the file \`zodInEnglish\` replaces has moved.`,
  );
}

/**
 * The esbuild options shared by the main-process and preload bundles.
 *
 * Externals:
 *   - `electron`            (Electron runtime - provided at load time)
 *   - `*.node`              (native bindings, future-proofing - none today)
 *   - `font-list`           (spawns a compiled sidecar binary/script via
 *     `__dirname`-relative `execFile` - inlining it breaks both that path
 *     resolution and its ESM `createRequire(import.meta.url)` entry, which
 *     esbuild reduces to `createRequire(undefined)` when squashed into a
 *     CJS bundle. Left as a real `require("font-list")` so Node resolves it
 *     from `node_modules` at runtime; `package.json`'s `files`/`asarUnpack`
 *     ship it alongside the packaged app.)
 */
const bundleOptions = {
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  tsconfig: path.resolve(workspaceRoot, "tsconfig.main.json"),
  external: ["electron", "*.node", "font-list"],
  alias: {
    // Its CommonJS entry is a UMD wrapper that loads its siblings through a
    // `require` parameter, which esbuild cannot follow.
    "jsonc-parser": "jsonc-parser/lib/esm/main.js",
    // The CommonJS build, which esbuild wraps in a function of its own. The ES
    // build fills a table of 32,768 entries in the bundle's start code, and one
    // long loop there makes V8 compile that whole function to machine code,
    // about 4 MB it never frees.
    fflate: require.resolve("fflate", { paths: [protocolRoot] }),
  },
  // Source maps are useful when the packaged app surfaces a stack trace
  // through electron-log; "external" keeps them out of app.asar.
  sourcemap: "external",
  legalComments: "none",
  // V8 holds a script's source for the life of the process, one byte per
  // character only while every character is Latin-1: one character above
  // U+00FF stores the whole bundle as UTF-16. `charset` escapes strings and
  // untagged templates; esbuild keeps comments in unminified output, so
  // whitespace is minified to drop them. `assertAsciiBundle` refuses the rest.
  charset: "ascii",
  minifyWhitespace: true,
  // No `keepNames`, and no bytecode step after this: main sends the source of
  // `guest-frames.ts` functions into web pages, which have none of esbuild's
  // helpers.
  // Sentry's proxy module emits this warning for entry points with no
  // default export. The proxy is never imported for its default.
  logOverride: { "import-is-undefined": "silent" },
  metafile: true,
  define: {
    "process.env.VITE_TRAYCER_DESKTOP_UPDATE_REPO": JSON.stringify(
      process.env.VITE_TRAYCER_DESKTOP_UPDATE_REPO ?? "",
    ),
    "process.env.VITE_TRAYCER_DESKTOP_UPDATE_TOKEN": JSON.stringify(
      process.env.VITE_TRAYCER_DESKTOP_UPDATE_TOKEN ?? "",
    ),
  },
};

/**
 * Refuses a written bundle holding any byte outside ASCII. esbuild prints a
 * regular expression literal and a tagged template verbatim, since an escape
 * would change what `.source` or `String.raw` reads back, so those reach the
 * output as written. Names the position only: the bundle inlines build-time
 * values.
 */
function assertAsciiBundle(file) {
  const bytes = readFileSync(file);
  const at = bytes.findIndex((byte) => byte > 0x7f);
  if (at === -1) return;
  const preceding = bytes.subarray(0, at).toString("latin1");
  const line = preceding.split("\n").length;
  const column = at - preceding.lastIndexOf("\n");
  const codePoint = bytes
    .subarray(at, at + 4)
    .toString("utf8")
    .codePointAt(0);
  const name = `U+${(codePoint ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;
  throw new Error(
    `${file}:${line}:${column} holds ${name}; desktop bundles must be ASCII, because one character above U+00FF makes V8 keep a whole bundle as UTF-16. esbuild prints regular expression literals and tagged templates as written.`,
  );
}

/**
 * Builds one bundle with the shared options, refuses it unless ASCII and
 * without zod's other languages, and answers esbuild's account of what is in
 * it.
 */
async function buildDesktopBundle({ entry, outfile, plugins }) {
  const { metafile } = await esbuild.build({
    ...bundleOptions,
    entryPoints: [entry],
    outfile,
    absWorkingDir: workspaceRoot,
    plugins: [zodInEnglish, ...plugins],
  });
  assertAsciiBundle(outfile);
  assertZodInEnglish(metafile, outfile);
  return metafile;
}

module.exports = { desktopBundles, buildDesktopBundle };
