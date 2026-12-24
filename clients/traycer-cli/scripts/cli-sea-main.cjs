"use strict";

// What the `traycer` executable runs first. The executable carries two forms
// of the CLI as assets: `cli.cjs`, the whole program in one text, and the
// supervisor's parts, which hold only what `host start` needs. V8 keeps a
// program's text for as long as the process lives, and the supervisor lives as
// long as the host, so it loads its parts and never the whole.

const sea = require("node:sea");
const path = require("node:path");
const vm = require("node:vm");
const { startsSupervisor } = require("./cli-sea-choice.cjs");

const PARAMETERS = ["exports", "require", "module", "__filename", "__dirname"];

/** Runs an asset as the CommonJS module `filename`, filling `module`. */
function run(asset, filename, load, module) {
  vm.compileFunction(sea.getAsset(asset, "utf8"), PARAMETERS, { filename })(
    module.exports,
    load,
    module,
    process.execPath,
    path.dirname(process.execPath),
  );
}

const loaded = new Map();

/** Loads a part once. A part names its siblings as `./<name>`. */
function loadPart(name) {
  const known = loaded.get(name);
  if (known !== undefined) return known.exports;
  const module = { exports: {} };
  loaded.set(name, module);
  // Each part has a name of its own: a crash report finds a text's source map
  // by the file name in the stack.
  run(
    `supervisor/${name}`,
    `/traycer/${name}`,
    (request) =>
      request.startsWith("./") ? loadPart(request.slice(2)) : require(request),
    module,
  );
  return module.exports;
}

// Set for both forms, and over whatever the shell carries, so a released
// executable never reports another version than its own.
process.env.TRAYCER_CLI_VERSION = sea.getAsset("version", "utf8");

if (startsSupervisor(process.argv.slice(2))) {
  loadPart("host-start-entry.js");
} else {
  run("cli.cjs", process.execPath, require, { exports: {} });
}
