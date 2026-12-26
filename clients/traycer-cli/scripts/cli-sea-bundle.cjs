"use strict";

const fs = require("node:fs");
const path = require("node:path");
const {
  bundleCjs,
} = require("../../../scripts/native-packaging/sea-toolchain.cjs");

const workspaceRoot = path.resolve(__dirname, "..");

/**
 * The executable's loader runs this source as text, and Node resolves no
 * `import()` there. The ones left name modules built into Node, which its
 * `require` has.
 */
const lateImportsThroughRequire = {
  name: "late-imports-through-require",
  setup(build) {
    build.initialOptions.supported = { "dynamic-import": false };
  },
};

/**
 * Writes the whole CLI as the one CommonJS source the executable carries as
 * `cli.cjs`, refused unless V8 can hold it one byte per character.
 *
 * No externals - the CLI bundle is intentionally self-contained so the SEA
 * blob can ship as a single file with no companion directory. `bun:sqlite` is
 * not a counter-example to that. It is a virtual module that exists only
 * inside the Bun runtime, so there is no file to bundle and esbuild would fail
 * the build trying to resolve it. The chat-store survey imports it dynamically
 * and only when `process.versions.bun` is set, which a Node SEA never is - so
 * this leaves a `require` the binary cannot reach, and adds no companion file.
 *
 * The `host start` supervisor keeps this source for the host's whole life, and
 * V8 holds a source one byte per character only while every character is
 * Latin-1. `charset` escapes strings and untagged templates; esbuild keeps
 * comments in unminified output, so whitespace is minified to drop them. The
 * licence comments it collects at the end stay, and are Latin-1.
 */
async function bundleCliSource({
  entry,
  outfile,
  defines,
  sourcemap,
  plugins,
}) {
  await bundleCjs({
    entry,
    outfile,
    tsconfig: path.join(workspaceRoot, "tsconfig.json"),
    externals: ["bun:sqlite"],
    // The loader's own strict mode does not reach text it compiles.
    bannerJs: '"use strict";',
    cwd: workspaceRoot,
    defines,
    sourcemap,
    plugins: [...plugins, lateImportsThroughRequire],
    charset: "ascii",
    minifyWhitespace: true,
    target: "node24",
  });

  // A function body takes no hashbang. Its line stays, empty: the source map
  // is already written and uploaded, so nothing may move.
  const source = fs.readFileSync(outfile, "utf8").replace(/^#![^\n]*/, "");
  assertOneByteSource(source, outfile);
  fs.writeFileSync(outfile, source);
}

/**
 * Refuses a source holding a character above U+00FF, which makes V8 keep the
 * whole of it as UTF-16. esbuild prints a regular expression literal or a
 * tagged template as written, so that is where one can still come from. Names
 * the position only: the bundle inlines build-time values.
 */
function assertOneByteSource(source, file) {
  let at = -1;
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) > 0xff) {
      at = i;
      break;
    }
  }
  if (at === -1) return;
  const preceding = source.slice(0, at);
  const line = preceding.split("\n").length;
  const column = at - preceding.lastIndexOf("\n");
  const codePoint = source.codePointAt(at) ?? 0;
  const name = `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;
  throw new Error(
    `${file}:${line}:${column} holds ${name}, above U+00FF, which makes V8 keep the whole CLI bundle as UTF-16. esbuild prints regular expression literals and tagged templates as written.`,
  );
}

module.exports = { assertOneByteSource, bundleCliSource };
