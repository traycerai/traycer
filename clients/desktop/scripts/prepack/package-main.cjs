/* eslint-disable @typescript-eslint/no-require-imports */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { compile, encode, readCompiled } = require("./main-code-cache.cjs");

function stageEntry(dir, source, companion) {
  fs.writeFileSync(path.join(dir, "main.source"), source);
  fs.writeFileSync(path.join(dir, "main.v8cache"), companion);
  fs.copyFileSync(
    path.join(__dirname, "main-code-cache.cjs"),
    path.join(dir, "main-code-cache.cjs"),
  );
  fs.writeFileSync(
    path.join(dir, "index.js"),
    'require("./main-code-cache.cjs").start(module, require);\n',
  );
}

// electron-builder has extracted the target runtime but has not copied
// application files, changed fuses, assembled app.asar or signed it yet.
exports.afterExtract = async function afterExtract(context) {
  const { Arch } = require("electron-builder");
  const { appOutDir, electronPlatformName: platform, packager } = context;
  const arch = Arch[context.arch];
  const dist = path.join(packager.info.appDir, "dist");
  const original = path.join(dist, "main", "index.js");
  const dir = path.join(
    dist,
    "packaged-main",
    packager.platform.buildConfigurationKey + "-" + arch,
  );
  const binary = {
    darwin: "Electron.app/Contents/MacOS/Electron",
    linux: "electron",
    win32: "electron.exe",
  }[platform];

  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  // V8's code cache tag is architecture-specific, and spawning a cross-arch
  // Electron binary on a native runner stalls until `timeout` when translation
  // is unavailable or cold. Only the native target generates a companion.
  if (platform === process.platform && arch === process.arch && binary) {
    try {
      for (const action of ["generate", "verify"]) {
        const result = execFileSync(
          path.join(appOutDir, binary),
          [__filename, action, arch, original, dir],
          {
            env: { ELECTRON_RUN_AS_NODE: "1" },
            encoding: "utf8",
            stdio: "pipe",
            timeout: 30000,
          },
        );
        if (result !== action)
          throw new Error(
            "Target Electron did not complete the requested step",
          );
      }
      console.log(
        "[desktop] verified main companion for " + platform + "-" + arch,
      );
      return;
    } catch {
      // Cross-architecture packaging can lack a runnable target Electron.
      // Never pick up bytes from a previous pack or a partial generation.
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
    }
  }
  console.warn(
    "[desktop] no verified main companion for " +
      platform +
      "-" +
      arch +
      ", packaging ordinary entry",
  );
  fs.copyFileSync(original, path.join(dir, "index.js"));
};

exports.stageEntry = stageEntry;

if (require.main === module) {
  const [action, arch, original, dir] = process.argv.slice(2);
  if (!process.versions.electron || process.arch !== arch)
    throw new Error("Wrong target runtime");
  const filename = path.join(dir, "index.js");
  const source = fs.readFileSync(original);
  if (action === "generate") {
    stageEntry(
      dir,
      source,
      encode(source, compile(source, filename).cachedData),
    );
  } else if (
    !fs.readFileSync(path.join(dir, "main.source")).equals(source) ||
    readCompiled(source, filename)?.cachedDataRejected !== false
  ) {
    throw new Error("Main companion verification failed");
  }
  process.stdout.write(action);
}
