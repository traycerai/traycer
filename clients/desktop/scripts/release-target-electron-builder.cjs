/* eslint-disable @typescript-eslint/no-require-imports */
"use strict";

// electron-builder config for a descriptor-stamped release cell. The normal
// package.json remains the production-compatible local default.
const fs = require("node:fs");
const path = require("node:path");
const {
  readClientTargetStamp,
  resolveReleaseRepoForTarget,
} = require("../../scripts/release-target-stamp.cjs");

const projectDir = path.resolve(__dirname, "..");
const stampPath = path.join(projectDir, ".release-target-stamp.json");
const generatedNsisIncludePath = path.join(
  projectDir,
  "resources",
  "bundle",
  ".release-target-uninstall-host-autostart.nsh",
);

const configSource = fs.readFileSync(
  path.join(projectDir, "src", "config.ts"),
  "utf8",
);
const environmentMatch = /environment:\s*"(production|staging)"/.exec(
  configSource,
);
if (environmentMatch === null || !fs.existsSync(stampPath)) {
  throw new Error(
    "release-target-electron-builder requires a release-stamped config and .release-target-stamp.json",
  );
}

const target = readClientTargetStamp(stampPath, environmentMatch[1], "desktop");
const pkg = JSON.parse(
  fs.readFileSync(path.join(projectDir, "package.json"), "utf8"),
);
const base = pkg.build ?? {};
// Absent, malformed, or the production coordinate on staging - all three
// refused by the one resolver the CLI and desktop stampers also use, so the
// packaging path and the config-stamping path cannot disagree about what a
// staging build may point at.
const releaseRepoResult = resolveReleaseRepoForTarget(
  process.env.TRAYCER_RELEASE_REPO ?? process.env.RELEASE_REPO,
  target.target,
);
if (!releaseRepoResult.ok) {
  throw new Error(releaseRepoResult.reason);
}
const releaseRepo = releaseRepoResult.repo;
const [owner, repo] = releaseRepo.split("/");

function windowsLauncherPath(cliInstallRoot) {
  return `$PROFILE\\${cliInstallRoot.slice(2).replaceAll("/", "\\")}\\host-start-hidden.vbs`;
}

// Below the user profile, so the uninstaller's PowerShell can join it to
// `$env:USERPROFILE` without quoting the profile path.
function windowsCliManifestTail(cliInstallRoot) {
  return `${cliInstallRoot.slice(2).replaceAll("/", "\\")}\\manifest.json`;
}

function windowsTaskFolder(taskName) {
  const match = /^\\([^\\]+)\\[^\\]+$/u.exec(taskName);
  if (match === null) {
    throw new Error("client target windowsTaskName must use one task folder");
  }
  return match[1];
}

// The uninstaller removes the host autostart the CLI registered, so it takes
// the CLI's install identity from the same stamp rather than a literal that
// could drift from the descriptor.
function writeTargetNsisInclude() {
  const contents = [
    `!define TRAYCER_WINDOWS_TASK_NAME "${target.windowsTaskName}"`,
    `!define TRAYCER_WINDOWS_TASK_FOLDER "${windowsTaskFolder(target.windowsTaskName)}"`,
    `!define TRAYCER_HOST_LAUNCHER "${windowsLauncherPath(target.cliInstallRoot)}"`,
    `!define TRAYCER_CLI_MANIFEST_TAIL "${windowsCliManifestTail(target.cliInstallRoot)}"`,
    '!include "uninstall-host-autostart.nsh"',
    "",
  ].join("\n");
  fs.writeFileSync(generatedNsisIncludePath, contents, "utf8");
}

writeTargetNsisInclude();

// A staging target behind IAP packages the key `set-deploy-target.cjs` wrote,
// as `<resources>/keys/iap-service-account.json`, where the main process looks
// for it. Refused when the key is missing rather than packaging a desktop whose
// every sandbox call IAP turns away. Production packages from package.json's
// `build` block, which has no such entry, so no production build can carry it.
const IAP_KEY_FILENAME = "iap-service-account.json";
const iapKeyResources =
  target.target === "staging" && (target.cloud.iapAudience ?? "").length > 0
    ? [{ from: "resources/keys", to: "keys", filter: [IAP_KEY_FILENAME] }]
    : [];
if (
  iapKeyResources.length > 0 &&
  !fs.existsSync(path.join(projectDir, "resources", "keys", IAP_KEY_FILENAME))
) {
  throw new Error(
    "release-target-electron-builder: this staging target is behind IAP and resources/keys/iap-service-account.json is missing; set-deploy-target.cjs writes it from TRAYCER_IAP_SA_KEY",
  );
}

const config = {
  ...base,
  appId: target.appId,
  productName: target.productName,
  protocols: [{ name: target.productName, schemes: [target.protocolScheme] }],
  extraResources: [...(base.extraResources ?? []), ...iapKeyResources],
  mac: {
    ...base.mac,
    executableName: target.mac.bundleName,
    // The microphone string follows the release target: a production target
    // keeps the base string until voice ships; a staging target names both
    // uses.
    ...(target.target === "staging"
      ? {
          extendInfo: {
            ...base.mac.extendInfo,
            NSMicrophoneUsageDescription:
              "Traycer uses the microphone to dictate into the composer and to talk to your bots.",
          },
        }
      : {}),
  },
  win: {
    ...base.win,
    executableName: target.windows.executableName,
    // A staging build may carry no Authenticode signature. With this off,
    // electron-builder writes no `publisherName` into app-update.yml, so the
    // installed staging app accepts an update on the feed's sha512 alone
    // instead of refusing one its publisher did not sign. Production keeps
    // the publisher check.
    ...(target.target === "staging"
      ? { verifyUpdateCodeSignature: false }
      : {}),
  },
  linux: {
    ...base.linux,
    executableName: target.linux.executableName,
  },
  // Keep the historical production package identities exactly: Debian is
  // lowercase `traycer`, while the RPM header is case-sensitive `Traycer`.
  deb: {
    ...base.deb,
    packageName: target.linux.deb.packageName,
  },
  rpm: {
    ...base.rpm,
    packageName: target.linux.rpm.packageName,
  },
  ...(target.target === "staging"
    ? {
        // app-update.yml derives updaterCacheDirName from package metadata.
        extraMetadata: {
          ...base.extraMetadata,
          name: target.updaterPackageName,
          // The .desktop FILENAME, which `linux.executableName` does not
          // decide. `linux.syncDesktopName` is true, and electron-builder
          // derives the installed filename from package.json's `desktopName`,
          // falling back to `executableName` only if `desktopName` is absent.
          // Override `traycer-desktop.desktop` so installing or removing
          // staging cannot overwrite or remove the production launcher.
          desktopName: target.linux.desktopEntryName,
        },
      }
    : {}),
  nsis: {
    ...base.nsis,
    include: ".release-target-uninstall-host-autostart.nsh",
  },
  publish: [
    {
      provider: "github",
      owner,
      repo,
      channel: target.updaterChannel,
    },
  ],
};

module.exports = config;
