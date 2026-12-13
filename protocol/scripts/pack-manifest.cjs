"use strict";

// Makes a packed `@traycer/protocol` resolve against the files it contains.
//
// In the repository `exports` and `types` point at TypeScript source so no
// build is needed to type-check, test or bundle. `files` ships only `dist`, so
// a tarball carrying that manifest fails Node ESM resolution on every subpath.
// npm does not apply `publishConfig.exports` on pack. This script copies the
// `publishConfig` entries to the top level for the pack (`prepack`) and puts
// the original manifest back afterwards (`postpack`).
//
//   node scripts/pack-manifest.cjs apply     [<package dir>]
//   node scripts/pack-manifest.cjs restore   [<package dir>]

const fs = require("node:fs");
const path = require("node:path");

const PUBLISHED_FIELDS = ["exports", "types"];

/** The manifest a tarball must carry: the publish-time fields at top level. */
function publishManifest(manifest) {
  const published = { ...manifest };
  const overrides = manifest.publishConfig ?? {};
  for (const field of PUBLISHED_FIELDS) {
    if (overrides[field] === undefined) {
      throw new Error(`publishConfig.${field} is missing`);
    }
    published[field] = overrides[field];
  }
  return published;
}

function paths(packageDir) {
  return {
    manifest: path.join(packageDir, "package.json"),
    // Under node_modules so a left-over copy is never packed or committed.
    backup: path.join(
      packageDir,
      "node_modules",
      ".tmp",
      "package.json.prepack",
    ),
  };
}

function restore(packageDir) {
  const { manifest, backup } = paths(packageDir);
  if (!fs.existsSync(backup)) {
    return false;
  }
  fs.copyFileSync(backup, manifest);
  fs.rmSync(backup);
  return true;
}

function apply(packageDir) {
  // A pack that died before `postpack` leaves the rewritten manifest in place.
  restore(packageDir);
  const { manifest, backup } = paths(packageDir);
  const original = fs.readFileSync(manifest, "utf8");
  const published = publishManifest(JSON.parse(original));
  fs.mkdirSync(path.dirname(backup), { recursive: true });
  fs.writeFileSync(backup, original);
  fs.writeFileSync(manifest, `${JSON.stringify(published, null, 2)}\n`);
}

if (require.main === module) {
  const [command, dir] = process.argv.slice(2);
  const packageDir = path.resolve(dir ?? path.join(__dirname, ".."));
  if (command === "apply") {
    apply(packageDir);
  } else if (command === "restore") {
    restore(packageDir);
  } else {
    console.error("usage: pack-manifest.cjs apply|restore [<package dir>]");
    process.exit(2);
  }
}

module.exports = { apply, publishManifest, restore };
