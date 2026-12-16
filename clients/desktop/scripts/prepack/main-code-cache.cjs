/* eslint-disable @typescript-eslint/no-require-imports */
"use strict";

// Used by both the extracted Electron at package time and the packaged main
// process. Keep CommonJS parameters and dynamic imports identical in both.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createHash } = require("node:crypto");

function compile(source, filename, cachedData) {
  return vm.compileFunction(
    source.toString("utf8"),
    ["exports", "require", "module", "__filename", "__dirname"],
    {
      filename,
      cachedData,
      produceCachedData: cachedData === undefined,
      importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
    },
  );
}

// The app archive is the trust boundary. These digests detect stale pairs
// and damaged bytes before handing anything to V8, which checks source
// length but may accept a different program of the same length.
function digest(bytes) {
  return createHash("sha256").update(bytes).digest();
}

function encode(source, payload) {
  return Buffer.concat([digest(source), digest(payload), payload]);
}

function readCompiled(source, filename) {
  try {
    const data = fs.readFileSync(
      path.join(path.dirname(filename), "main.v8cache"),
    );
    const payload = data.subarray(64);
    if (
      !payload.length ||
      !digest(source).equals(data.subarray(0, 32)) ||
      !digest(payload).equals(data.subarray(32, 64))
    )
      return null;
    // On rejection V8 already compiled the source. Run that function once
    // at startup. Packaging still requires an actual cache hit.
    return compile(source, filename, payload);
  } catch {
    return null;
  }
}

function start(main, localRequire) {
  const filename = main.filename;
  const dir = path.dirname(filename);
  const source = fs.readFileSync(path.join(dir, "main.source"));
  const fn = readCompiled(source, filename);
  // Keep the original entry's module record, filename and stack positions.
  // Evaluation is outside the catch: a startup failure must propagate once.
  if (!fn) {
    main._compile(source.toString("utf8"), filename);
    return;
  }
  fn.call(main.exports, main.exports, localRequire, main, filename, dir);
}

module.exports = { compile, encode, readCompiled, start };
