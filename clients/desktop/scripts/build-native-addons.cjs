"use strict";
// Builds the shell's first-party native addons and drops them beside the main
// bundle (`dist/main/native/`). Both addons are macOS-only.
//
// Each addon uses Node-API, so the binary built against this Node's headers
// loads unchanged inside Electron (Node-API is ABI-stable across both); no
// Electron-header download or `@electron/rebuild` step is needed. The two
// arches are built separately and lipo'd into one universal file so the same
// `dist/` serves electron-builder's arm64 and x64 targets.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const desktopRoot = path.resolve(__dirname, "..");
const outputDir = path.join(desktopRoot, "dist", "main", "native");

function main() {
  if (process.platform !== "darwin") {
    console.log("[build-native-addons] nothing to build off macOS");
    return;
  }
  const nodeGypEntry = require.resolve("node-gyp/bin/node-gyp.js");
  // node-gyp downloads this Node's headers from nodejs.org unless it is told
  // where they are, and that download is the build's only network step. A Node
  // install that ships its headers is used as is; one without them keeps the
  // download.
  const nodePrefix = path.resolve(
    path.dirname(fs.realpathSync(process.execPath)),
    "..",
  );
  const headerArgs = fs.existsSync(
    path.join(nodePrefix, "include", "node", "node.h"),
  )
    ? [`--nodedir=${nodePrefix}`]
    : [];
  buildAddon(
    "trackpad-scroll-phase",
    "trackpad_scroll_phase",
    nodeGypEntry,
    headerArgs,
  );
  buildAddon("exit-deadline", "exit_deadline", nodeGypEntry, headerArgs);
}

function buildAddon(directory, addonName, nodeGypEntry, headerArgs) {
  const addonDir = path.join(desktopRoot, "native", directory);
  // `rebuild` wipes the addon's build/ each time, so per-arch slices are
  // parked outside it until lipo has both.
  const sliceDir = fs.mkdtempSync(path.join(os.tmpdir(), "traycer-native-"));
  const slices = [];
  for (const arch of ["arm64", "x64"]) {
    execFileSync(
      process.execPath,
      [
        nodeGypEntry,
        "rebuild",
        "--directory",
        addonDir,
        `--arch=${arch}`,
        ...headerArgs,
      ],
      { cwd: desktopRoot, stdio: "inherit" },
    );
    const built = path.join(addonDir, "build", "Release", `${addonName}.node`);
    const slice = path.join(sliceDir, `${addonName}-${arch}.node`);
    fs.copyFileSync(built, slice);
    slices.push(slice);
  }
  fs.mkdirSync(outputDir, { recursive: true });
  const universal = path.join(outputDir, `${addonName}.node`);
  execFileSync("lipo", ["-create", ...slices, "-output", universal], {
    stdio: "inherit",
  });
  fs.rmSync(sliceDir, { recursive: true, force: true });
  console.log(
    `[build-native-addons] wrote ${path.relative(desktopRoot, universal)}`,
  );
}

main();
