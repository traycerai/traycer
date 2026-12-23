#!/usr/bin/env bun
/* eslint-disable @typescript-eslint/no-require-imports */
"use strict";

/**
 * Precheck invoked before `electron-builder`. The CLI (single-file SEA, per
 * platform/arch) is staged into `resources/cli/<platform>-<arch>/`, and the
 * host archive rides in that same directory through the existing
 * extraResources mapping, whose filter already copies every file.
 * `resources/host` stays the empty placeholder. Release-matrix mode requires
 * the host siblings beside the binary: the archive (Windows keeps the signed
 * asset's real extension), its `.minisig`, the descriptor, the descriptor
 * `.minisig`, and each `.minisig`'s ML-DSA `.minisig.mldsa` sidecar, which a
 * released CLI requires before it trusts its bundled host. Host mode
 * (`make install-desktop`) only requires the CLI.
 *
 * NP-7 publishes per-platform/arch binaries (`traycer-darwin-arm64`,
 * `traycer-win32-x64.exe`, ...). The desktop release workflows rename and
 * place each binary into a matching `resources/cli/<platform>-<arch>/`
 * directory so the renderer can resolve the binary for the current
 * `process.platform`/`process.arch` at runtime. `package.json` maps ONLY
 * `resources/cli/<platform>-${arch}/` into the bundle (electron-builder's
 * per-arch file macro, so an arm64 app never carries the x64 SEA - see
 * traycerai/traycer#1528). A binary dropped flat at `resources/cli/<traycer>`
 * is therefore never packaged, and this precheck refuses it rather than
 * reporting a green that ships no CLI.
 *
 * Pass `--platform <darwin|linux|win32>` and `--arch <arm64|x64|...>`
 * (each can be repeated) to require specific platform/arch binaries
 * - release workflows pin the matrix they expect to ship. Without
 * those flags the precheck only verifies SOMETHING usable exists for
 * the current host (sufficient for `make install-desktop`).
 */

const {
  existsSync,
  statSync,
  readdirSync,
  readFileSync,
  accessSync,
  constants,
} = require("node:fs");
const { resolve, join } = require("node:path");

const CLI_DIR = resolve(__dirname, "..", "..", "resources", "cli");
const PLACEHOLDERS = new Set([".gitkeep", "README.md"]);
const VERSION_METADATA_FILENAME = "version.json";

function parseArgs(argv) {
  const platforms = [];
  const archs = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--platform" && i + 1 < argv.length) {
      platforms.push(argv[i + 1]);
      i++;
    } else if (argv[i] === "--arch" && i + 1 < argv.length) {
      archs.push(argv[i + 1]);
      i++;
    }
  }
  return { platforms, archs };
}

function cliBinaryName(platform) {
  return platform === "win32" ? "traycer.exe" : "traycer";
}

// Same names as `bundledHostArchiveNames` in the CLI. Windows arm64 resolves
// to the x64 host. The drift test imports that function and requires this
// list to match it, including the arm64 remap and the tar.gz-then-zip order.
function bundledHostSiblingNames(platform, arch) {
  const resolvedArch = platform === "win32" && arch === "arm64" ? "x64" : arch;
  const platformKey = `${platform}-${resolvedArch}`;
  const extensions = platform === "win32" ? [".tar.gz", ".zip"] : [".tar.gz"];
  return {
    platformKey,
    archives: extensions.map(
      (extension) => `host-runtime-${platformKey}${extension}`,
    ),
    descriptor: `host-runtime-${platformKey}.descriptor.json`,
  };
}

function isExecutable(path) {
  let info;
  try {
    info = statSync(path);
  } catch {
    return false;
  }
  if (!info.isFile()) return false;
  if (process.platform === "win32") {
    // Windows doesn't expose POSIX X_OK semantics - existence + isFile
    // (checked above) is the strongest we can do here.
    return true;
  }
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Validate the bundled CLI `version.json` staged next to the SEA binary.
 * Returns an empty string when the metadata is valid, otherwise a human-
 * readable failure reason that the caller surfaces in the matrix-mode
 * failure list. We accept any non-empty `version` string; the release
 * workflow writes the resolved `cli-v<version>` tag derivative and the
 * local installer writes a `0.0.0-local` sentinel - both are valid.
 */
function validateVersionMetadata(path) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return `version metadata missing at ${path}`;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return `version metadata is not valid JSON at ${path}`;
  }
  if (parsed === null || typeof parsed !== "object") {
    return `version metadata is not a JSON object at ${path}`;
  }
  if (typeof parsed.version !== "string" || parsed.version.length === 0) {
    return `version metadata missing non-empty "version" field at ${path}`;
  }
  return "";
}

function fail(message) {
  console.error(
    `[desktop] ${message}\n` +
      `         Stage a CLI binary into ${CLI_DIR} (see clients/desktop/RELEASE.md)\n` +
      `         or run the release pipeline in CI (.github/workflows/release-desktop-*.yaml),\n` +
      `         which downloads the bundled CLI from the matching 'cli-v<version>' GitHub\n` +
      `         Release before invoking electron-builder.`,
  );
  process.exit(1);
}

function main() {
  if (!existsSync(CLI_DIR)) {
    fail(
      `CLI resource directory is missing at ${CLI_DIR}.\n` +
        `         The desktop build refuses to package without a bundled CLI binary.`,
    );
  }

  const { platforms, archs } = parseArgs(process.argv.slice(2));

  // Explicit-matrix mode: every (platform, arch) pair must have a real
  // executable at resources/cli/<platform>-<arch>/<binary> AND a sibling
  // `version.json` so Desktop's `readBundledCliVersion()` resolves to the
  // actual bundled release version instead of the `0.0.0-local` fallback.
  // Release workflows drive this - both the rename step and the
  // version-metadata staging must land before electron-builder runs.
  if (platforms.length > 0 && archs.length > 0) {
    const problems = [];
    for (const p of platforms) {
      for (const a of archs) {
        const archDir = join(CLI_DIR, `${p}-${a}`);
        const binaryPath = join(archDir, cliBinaryName(p));
        if (!isExecutable(binaryPath)) {
          problems.push(`missing or non-executable binary: ${binaryPath}`);
          // Skip metadata check when the binary itself is absent - the
          // workflow has bigger problems and the metadata-missing message
          // would just be noise.
          continue;
        }
        const versionPath = join(archDir, VERSION_METADATA_FILENAME);
        const versionProblem = validateVersionMetadata(versionPath);
        if (versionProblem.length > 0) {
          problems.push(versionProblem);
        }
        const siblings = bundledHostSiblingNames(p, a);
        const present = siblings.archives.filter((name) =>
          existsSync(join(archDir, name)),
        );
        if (present.length !== 1) {
          problems.push(
            `expected exactly one host archive beside ${binaryPath} (${siblings.archives.join(" or ")}); found ${present.length}`,
          );
          continue;
        }
        const archivePath = join(archDir, present[0]);
        for (const sidecar of [
          `${archivePath}.minisig`,
          `${archivePath}.minisig.mldsa`,
          join(archDir, siblings.descriptor),
          join(archDir, `${siblings.descriptor}.minisig`),
          join(archDir, `${siblings.descriptor}.minisig.mldsa`),
        ]) {
          if (!existsSync(sidecar)) {
            problems.push(`missing host sibling: ${sidecar}`);
          }
        }
      }
    }
    if (problems.length > 0) {
      fail(
        `Release-matrix CLI staging failed validation:\n` +
          problems.map((m) => `         - ${m}`).join("\n"),
      );
    }
    console.log(
      `[desktop] CLI resource precheck ok - verified ${platforms.length * archs.length} platform/arch binar${
        platforms.length * archs.length === 1 ? "y" : "ies"
      } + version metadata + host archive, signatures, and descriptor under ${CLI_DIR}.`,
    );
    process.exit(0);
  }

  // Host-mode: at minimum the current host needs a usable binary in the
  // arch-scoped layout (`make install-desktop` and the release workflows both
  // stage it there). The flat layout is deliberately NOT accepted: the
  // packager's `${arch}`-scoped mapping never copies it, so a green here
  // would ship an app with no CLI.
  const hostBinary = cliBinaryName(process.platform);
  const archScoped = join(
    CLI_DIR,
    `${process.platform}-${process.arch}`,
    hostBinary,
  );
  const flat = join(CLI_DIR, hostBinary);
  const flatPresent = isExecutable(flat);
  if (isExecutable(archScoped)) {
    // A flat binary alongside the arch-scoped one does not make the pack
    // wrong - the flat path sits outside the `from` root of every mapping in
    // `package.json`, so it cannot reach the bundle and the app still ships
    // the correct CLI. Refusing here would fail a build whose output is
    // perfectly good. It IS worth saying out loud though: someone who staged
    // the flat copy expecting it to ship, next to an arch dir left over from
    // an older build, would otherwise ship the stale arch-scoped binary and
    // never learn which one they packaged (host mode has no version check to
    // catch that - only the release matrix mode above validates version.json).
    if (flatPresent) {
      console.warn(
        `[desktop] warning: a flat-layout CLI binary is also staged at ${flat}.\n` +
          `          electron-builder no longer copies it - the packaged app gets\n` +
          `          ${archScoped}\n` +
          `          Delete the flat binary so a stale copy cannot be mistaken for the one that ships.`,
      );
    }
    console.log(
      `[desktop] CLI resource precheck ok - arch-scoped binary present at ${archScoped}.`,
    );
    process.exit(0);
  }
  if (flatPresent) {
    fail(
      `Found a flat-layout CLI binary at ${flat}, which electron-builder no longer packages.\n` +
        `         Move it to the arch-scoped layout: ${archScoped}`,
    );
  }

  // No executable binary for this host - surface what the directory does
  // contain so the failure is debuggable.
  let listing = "(empty)";
  try {
    const entries = readdirSync(CLI_DIR, { withFileTypes: true })
      .filter((entry) => !PLACEHOLDERS.has(entry.name))
      .map((entry) => `${entry.name}${entry.isDirectory() ? "/" : ""}`);
    if (entries.length > 0) listing = entries.join(", ");
  } catch {
    // fall through - listing stays "(empty)".
  }

  fail(
    `No executable CLI binary found for ${process.platform}-${process.arch}.\n` +
      `         Looked at: ${archScoped}\n` +
      `         Directory contents: ${listing}`,
  );
}

if (require.main === module) {
  main();
}

module.exports = { bundledHostSiblingNames };
