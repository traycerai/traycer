"use strict";

const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");
const { assertOneByteSource } = require("./cli-sea-bundle.cjs");

const workspaceRoot = path.resolve(__dirname, "..");

/**
 * What the supervisor may load before anything asks for the host contract. It
 * keeps this text for the host's whole life. Raise it only for code `host
 * start` itself runs; anything else belongs behind a late import.
 */
const MAX_START_BYTES = 3_750_000;

/** Never loaded at start: the host contract, and the whole CLI's own entry. */
const LATE_ONLY = new Set([
  path.resolve(workspaceRoot, "../../protocol/src/host/registry.ts"),
  path.join(workspaceRoot, "src", "index.ts"),
]);

/**
 * Leaves the parts' imports of each other for the loader. By specifier, not by
 * esbuild's `external: ["./*"]`: that also matches every file under the working
 * directory, the parts themselves included when `outDir` is in there.
 */
const siblingPartsStayApart = {
  name: "sibling-parts-stay-apart",
  setup(build) {
    build.onResolve({ filter: /^\.\// }, (args) => ({
      path: args.path,
      external: true,
    }));
  },
};

/**
 * Writes `entry`, the program of the `host start` supervisor, into `outDir` as
 * parts and returns their file names. The part to run is named after `entry`.
 *
 * Two passes. The first splits the program where it imports late, which
 * esbuild does for ES modules only. The second turns each part into the
 * CommonJS the executable's loader runs; every part is an entry of its own
 * there, which is what makes the release plugin give each one a debug id and
 * upload its source map. A crash report is unreadable without them.
 */
async function buildSupervisorParts({
  entry,
  outDir,
  defines,
  sourcemap,
  plugins,
}) {
  const entryName = path.basename(entry, path.extname(entry));
  const shared = {
    bundle: true,
    platform: "node",
    target: "node24",
    absWorkingDir: workspaceRoot,
    charset: "ascii",
    minifyWhitespace: true,
    logOverride: { "import-is-undefined": "silent" },
  };
  const splitDir = `${outDir}-esm`;
  fs.rmSync(splitDir, { recursive: true, force: true });
  fs.rmSync(outDir, { recursive: true, force: true });
  try {
    const split = await esbuild.build({
      ...shared,
      entryPoints: { [entryName]: entry },
      splitting: true,
      format: "esm",
      outdir: splitDir,
      tsconfig: path.join(workspaceRoot, "tsconfig.json"),
      external: ["bun:sqlite"],
      define: defines,
      sourcemap: sourcemap ? "inline" : false,
      metafile: true,
    });
    const parts = Object.keys(split.metafile.outputs).map((file) =>
      path.basename(file),
    );
    await esbuild.build({
      ...shared,
      entryPoints: parts.map((name) => path.join(splitDir, name)),
      format: "cjs",
      // The parts come from ES modules, which are strict without saying so.
      banner: { js: '"use strict";' },
      // Late imports go through the loader too: the executable has no files to
      // import from.
      supported: { "dynamic-import": false },
      outdir: outDir,
      external: ["bun:sqlite"],
      sourcemap,
      plugins: [siblingPartsStayApart, ...plugins],
    });
    for (const name of parts) {
      const file = path.join(outDir, name);
      assertOneByteSource(fs.readFileSync(file, "utf8"), file);
    }
    assertStartLoad(split.metafile, `${entryName}.js`, outDir);
    return parts;
  } finally {
    fs.rmSync(splitDir, { recursive: true, force: true });
  }
}

/** Refuses a supervisor that loads a late part, or too much text, at start. */
function assertStartLoad(metafile, entryPart, outDir) {
  const outputs = Object.entries(metafile.outputs).map(([file, output]) => ({
    name: path.basename(file),
    output,
  }));
  const byName = new Map(outputs.map((part) => [part.name, part]));
  const entry = byName.get(entryPart).output.entryPoint;
  const importedBy = new Map([[entry, null]]);
  for (const file of importedBy.keys()) {
    for (const edge of metafile.inputs[file]?.imports ?? []) {
      if (edge.kind === "dynamic-import" || edge.external) continue;
      if (!importedBy.has(edge.path)) importedBy.set(edge.path, file);
    }
  }
  const chainTo = (file) => {
    const chain = [];
    for (let at = file; at !== null; at = importedBy.get(at)) chain.unshift(at);
    return chain.join("\n  > ");
  };
  for (const file of importedBy.keys()) {
    if (LATE_ONLY.has(path.resolve(workspaceRoot, file))) {
      throw new Error(
        `\`traycer host start\` would load ${file} at start and keep it for as long as the host runs. Import it late (src/internal/host-contract.ts):\n  ${chainTo(file)}`,
      );
    }
  }
  const atStart = new Set([entryPart]);
  for (const name of atStart) {
    for (const edge of byName.get(name)?.output.imports ?? []) {
      if (edge.kind === "import-statement" && !edge.external)
        atStart.add(path.basename(edge.path));
    }
  }
  const bytes = [...atStart].reduce(
    (sum, name) => sum + fs.statSync(path.join(outDir, name)).size,
    0,
  );
  if (bytes <= MAX_START_BYTES) return;
  const largest = outputs
    .filter((part) => atStart.has(part.name))
    .flatMap((part) => Object.entries(part.output.inputs))
    .sort((a, b) => b[1].bytesInOutput - a[1].bytesInOutput)
    .slice(0, 5)
    .map(
      ([file, input]) => `${input.bytesInOutput} bytes:\n  ${chainTo(file)}`,
    );
  throw new Error(
    `\`traycer host start\` would load ${bytes} bytes of program text at start, over the ${MAX_START_BYTES} it may keep for as long as the host runs. Its largest files, and what imports them:\n${largest.join("\n")}`,
  );
}

module.exports = { buildSupervisorParts, MAX_START_BYTES };
