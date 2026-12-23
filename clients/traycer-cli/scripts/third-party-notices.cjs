"use strict";

// The licence and NOTICE texts of every third-party package an esbuild bundle
// carries, for publishing beside that bundle. A bundle inlines its
// dependencies, so their licences' notice conditions travel with it. The
// package set comes from the build's own metafile: a package is listed when
// some file of it contributes bytes to an emitted output (a file esbuild loads
// and then drops is not listed). This repository's own workspaces resolve
// outside `node_modules` and are not listed.

const fs = require("node:fs");
const path = require("node:path");

const NODE_MODULES = "node_modules/";
const LICENSE_FILE = /^(licen[cs]e|copying)(\.|$)/i;
const NOTICE_FILE = /^notice(\.|$)/i;
const SEPARATOR = "-".repeat(72);

// `inputPath` is relative to `cwd`, as esbuild writes metafile inputs.
function packageDirOf(inputPath, cwd) {
  const normalized = inputPath.split(path.sep).join("/");
  const index = normalized.lastIndexOf(NODE_MODULES);
  if (index < 0) return null;
  const segments = normalized.slice(index + NODE_MODULES.length).split("/");
  const nameSegments = segments[0].startsWith("@")
    ? segments.slice(0, 2)
    : segments.slice(0, 1);
  return path.resolve(
    cwd,
    normalized.slice(0, index + NODE_MODULES.length),
    ...nameSegments,
  );
}

function readMatching(dir, pattern) {
  return fs
    .readdirSync(dir)
    .filter((name) => pattern.test(name))
    .sort()
    .map((name) => fs.readFileSync(path.join(dir, name), "utf8").trim());
}

function thirdPartyNotices(metafile, cwd) {
  const dirs = new Set();
  for (const output of Object.values(metafile.outputs)) {
    for (const [inputPath, input] of Object.entries(output.inputs)) {
      if (input.bytesInOutput === 0) continue;
      const dir = packageDirOf(inputPath, cwd);
      if (dir !== null) dirs.add(dir);
    }
  }
  const entries = [...dirs].map((dir) => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(dir, "package.json"), "utf8"),
    );
    return {
      name: manifest.name,
      version: manifest.version,
      license: typeof manifest.license === "string" ? manifest.license : "",
      licenseTexts: readMatching(dir, LICENSE_FILE),
      noticeTexts: readMatching(dir, NOTICE_FILE),
    };
  });
  entries.sort(
    (a, b) =>
      a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  );
  const sections = entries.map((entry) => {
    const texts =
      entry.licenseTexts.length > 0
        ? entry.licenseTexts
        : [
            `This package ships no licence file; its package.json declares the licence "${entry.license}".`,
          ];
    return [
      SEPARATOR,
      `${entry.name}@${entry.version} (${entry.license})`,
      SEPARATOR,
      ...texts,
      ...entry.noticeTexts,
    ].join("\n\n");
  });
  return [
    "This package bundles the following third-party software.",
    ...sections,
  ]
    .join("\n\n")
    .concat("\n");
}

module.exports = { thirdPartyNotices };
