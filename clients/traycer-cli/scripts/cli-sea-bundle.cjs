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
 * Writes the one CommonJS source the CLI's SEA blob carries: `entry` bundled
 * with the version shim in front, refused unless V8 can hold it one byte per
 * character.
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
  cliVersion,
  defines,
  sourcemap,
  plugins,
}) {
  await bundleCjs({
    entry,
    outfile,
    tsconfig: path.join(workspaceRoot, "tsconfig.json"),
    externals: ["bun:sqlite"],
    bannerJs: "",
    cwd: workspaceRoot,
    defines,
    sourcemap,
    plugins: [...plugins, lateImportsThroughRequire],
    charset: "ascii",
    minifyWhitespace: true,
  });

  // Runtime version shim (see the cliVersion comment in build-cli-sea.cjs for
  // why the esbuild `define` is dead through the `readonlyEnv()` indirection).
  // Strip any hashbang esbuild preserved from the entry and put the baked
  // build version there before any CLI logic runs, so ambient shell state
  // cannot make a released binary report a local/dev version. The source map
  // is already written and uploaded, so no line may move: the shim takes the
  // hashbang's line, or shares the first one when there is none (the release
  // plugin's wrapper hides the entry's).
  const versionShim = `"use strict";process.env.TRAYCER_CLI_VERSION=${JSON.stringify(cliVersion)};`;
  const source = fs
    .readFileSync(outfile, "utf8")
    .replace(/^(#![^\n]*\n)?/, (hashbang) =>
      hashbang === "" ? versionShim : `${versionShim}\n`,
    );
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
