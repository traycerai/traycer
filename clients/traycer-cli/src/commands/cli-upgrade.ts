import {
  chmod,
  copyFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { hashFileSha256 } from "../installer/sha256";
import { mldsaSidecarCheck } from "../registry/client";
import {
  downloadToFile,
  fetchRequiredSignatureBytes,
} from "../registry/fetch-resource";
import { verifyMinisignArchive } from "../registry/minisign";
import { loadTrustedKeys } from "../registry/trusted-keys";
import type { HostPlatformAsset } from "../registry/types";
import {
  cliAssetVersion,
  currentCliPlatformKey,
  fetchCliVersions,
  resolveCliAsset,
} from "../registry/cli-versions";
import { PACKAGE_MANAGER_CLI_SOURCES } from "@traycer-clients/shared/cli-install/package-manager-upgrade-command";
import {
  clearPendingUpgrade,
  type CliInstallSource,
  type CliPendingUpgrade,
  PACKAGE_MANAGER_UPGRADE_HINT,
  readCliManifest,
  updateCliManifest,
} from "../manifest/cli-manifest";
import type { Environment } from "../runner/environment";
import type { CommandFn, CommandResult } from "../runner/runner";
import { CLI_ERROR_CODES, CliError, cliError } from "../runner/errors";
import { stageWellKnownCliBinary } from "../store/well-known-cli";
import { createCliLogger, errorFromUnknown, type ILogger } from "../logger";
import { withCliLock } from "../store/cli-lock";
import { wouldDowngradeCli } from "../upgrade/downgrade-floor";

// `traycer cli upgrade` - self-upgrade the installed CLI binary.
//
// Decision matrix based on the CLI install manifest's `source`:
//
//   desktop / manual                → self-replace the binary in place.
//                                     If the live binary is locked
//                                     (Windows supervisor running, or
//                                     POSIX EBUSY), stage the new
//                                     binary and record pendingUpgrade
//                                     so the next controlled service
//                                     restart finalises the swap.
//   homebrew / winget / scoop /
//   apt / rpm                       → refuse self-upgrade and tell the
//                                     user to run the package
//                                     manager's upgrade command. Do
//                                     NOT touch the package-manager-
//                                     owned binary.
//
// Pending-upgrade semantics:
//
//   * The first attempt always tries an atomic rename (verify → write
//     to a sibling temp path → rename over the live binary).
//   * If the rename fails with EBUSY/EPERM/EACCES (typical when a
//     long-running supervisor has the binary open on Windows), we
//     keep the staged binary, record it in `pendingUpgrade`, and exit
//     0 with a "staged" status. Future CLI invocations (or the
//     supervisor restart) finalise the swap.
//   * On success we update the manifest's top-level version/path and
//     clear any prior pendingUpgrade.
//
// Target-version contract (audit CLI-013):
//
//   The rolling feed publishes ONE build's platform assets. There is no
//   per-version asset map, so no historical version is resolvable. The
//   version stamped into the manifest is therefore always the feed's
//   own `version` - the one its `platforms` map describes - and
//   `--target` is a GUARD, not a selector: it asserts which build the
//   caller expected and fails when the feed no longer serves it. That
//   keeps installed bytes and recorded version inseparable; the
//   previous behaviour downloaded the feed's build and recorded the
//   caller's arbitrary string.
//
// Downgrade contract:
//
//   The feed publishes STABLE builds only, so its `version` is NOT an
//   upper bound: a machine on a prerelease sits ABOVE it. The equality
//   test below ("already at the feed's version?") cannot see that - it
//   answers "no" for 1.5.2-rc.1 against a 1.5.1 feed and installs 1.5.1
//   over it, announcing a downgrade as an upgrade. The comparison is
//   therefore a SemVer ORDERING, prerelease included, through
//   `upgrade/downgrade-floor.ts`.
//
//   The four readings are `host update`'s, deliberately - same
//   comparator, same consent flag, same error code shape - so the two
//   updaters cannot refuse a backwards move differently:
//
//     feed below installed, no --target        → exit 0, nothing changed
//     --target <feed>, no --allow-downgrade    → E_CLI_UPGRADE_NOT_NEWER
//     --target <feed> + --allow-downgrade      → installs it, says
//                                                "downgraded"
//     --allow-downgrade alone                  → exit 0, nothing changed
//
//   Consent needs BOTH the named version and the flag, exactly as
//   `host update --release X --allow-downgrade` does. `--target` alone
//   is not enough: it is an ASSERTION that the feed still serves a
//   build (see the target-version contract above), so a caller who
//   names the feed's own version to check it has not asked to be moved
//   backwards onto it. `--allow-downgrade` alone is not enough either,
//   for the reason the host gives: an unqualified "bring me up to date"
//   must never go backwards just because consent was lying around on
//   the command line. Equal versions keep the `already-current` reading
//   they always had.

export interface CliUpgradeArgs {
  // When true, fetch the CLI manifest and report what would be done
  // without actually replacing or staging anything.
  readonly dryRun: boolean;
  // Optional assertion that the feed still serves this exact version.
  // Not a selector - see the target-version contract above. `null`
  // accepts whatever the feed currently publishes.
  readonly targetVersion: string | null;
  // `--allow-downgrade`. Same spelling and same meaning as `host
  // update`'s: consent to install a version BELOW the installed one,
  // and only ever consulted alongside an explicit `targetVersion` - see
  // the downgrade contract above for why neither half suffices alone.
  readonly allowDowngrade: boolean;
}

const UPGRADE_HINT_FOR_SOURCE: Record<CliInstallSource, string> = {
  desktop: "Run 'traycer cli upgrade' (Desktop-owned).",
  manual: "Run 'traycer cli upgrade' (manual install).",
  // homebrew/winget/scoop/apt/rpm share the canonical package-manager hints.
  ...PACKAGE_MANAGER_UPGRADE_HINT,
};

export function buildCliUpgradeCommand(args: CliUpgradeArgs): CommandFn {
  return async (ctx): Promise<CommandResult> => {
    ctx.runtime.logger.info("CLI upgrade command started", {
      environment: ctx.runtime.environment,
      dryRun: args.dryRun,
      hasTargetVersionOverride: args.targetVersion !== null,
    });
    return withCliLock(
      {
        environment: ctx.runtime.environment,
        reason: "cli-upgrade",
        waitMs: 30_000,
        pollIntervalMs: 100,
      },
      async () => {
        const manifest = await readCliManifest(ctx.runtime.environment);
        if (manifest === null) {
          ctx.runtime.logger.warn(
            "CLI upgrade refused because manifest is missing",
            {
              environment: ctx.runtime.environment,
            },
          );
          throw cliError({
            code: CLI_ERROR_CODES.CLI_UPGRADE_NO_MANIFEST,
            message:
              "cli upgrade: no CLI install manifest found for this environment. " +
              "Run 'traycer cli re-anchor --binary-path <path> --installed-version <version>' " +
              "first so the upgrade flow knows where the installed binary lives.",
            details: { environment: ctx.runtime.environment },
            exitCode: 1,
          });
        }

        // Package-manager-owned CLIs must go through the package
        // manager. We refuse self-replace even with --force to honour
        // the ownership contract spelled out in the Tech Plan.
        if (PACKAGE_MANAGER_CLI_SOURCES.has(manifest.source)) {
          const hint = UPGRADE_HINT_FOR_SOURCE[manifest.source];
          ctx.runtime.logger.warn(
            "CLI upgrade refused package-manager-owned install",
            {
              environment: ctx.runtime.environment,
              source: manifest.source,
              currentVersion: manifest.version,
            },
          );
          throw cliError({
            code: CLI_ERROR_CODES.CLI_UPGRADE_PACKAGE_MANAGER_OWNED,
            message: `cli upgrade: CLI is installed via ${manifest.source}; self-upgrade is disabled to keep package-manager ownership intact. ${hint}`,
            details: {
              source: manifest.source,
              binaryPath: manifest.binaryPath,
              currentVersion: manifest.version,
              packageManagerHint: hint,
            },
            exitCode: 1,
          });
        }

        ctx.progress({
          stage: "resolve",
          message: "fetching CLI versions manifest",
          percent: null,
          bytes: null,
          totalBytes: null,
          workUnits: null,
        });
        const versions = await fetchCliVersions();
        // The feed's own `version`, never `latest` and never the
        // caller's string: this is the only version whose bytes we can
        // actually resolve, so it is the only one we may install or
        // record. See the target-version contract at the top of the file.
        const targetVersion = cliAssetVersion(versions);
        if (
          args.targetVersion !== null &&
          !sameCliVersion(args.targetVersion, targetVersion)
        ) {
          ctx.runtime.logger.warn("CLI upgrade refused unavailable target", {
            environment: ctx.runtime.environment,
            currentVersion: manifest.version,
            requestedVersion: args.targetVersion,
            feedVersion: targetVersion,
          });
          throw cliError({
            code: CLI_ERROR_CODES.CLI_UPGRADE_TARGET_UNAVAILABLE,
            message:
              `cli upgrade: --target ${args.targetVersion} is not available. ` +
              `The CLI release feed publishes assets for exactly one build (${targetVersion}) ` +
              "and cannot resolve historical versions. Re-run without --target to install " +
              `${targetVersion}, or install the version you want by hand and record it with ` +
              "'traycer cli re-anchor --binary-path <path> --installed-version <version>'.",
            details: {
              requestedVersion: args.targetVersion,
              feedVersion: targetVersion,
              feedLatest: versions.latest,
              currentVersion: manifest.version,
            },
            exitCode: 1,
          });
        }
        ctx.runtime.logger.info("CLI upgrade target resolved", {
          environment: ctx.runtime.environment,
          currentVersion: manifest.version,
          targetVersion,
          source: manifest.source,
          latestVersion: versions.latest,
          targetAsserted: args.targetVersion !== null,
        });
        if (manifest.version === targetVersion) {
          ctx.runtime.logger.info("CLI upgrade no-op; already current", {
            environment: ctx.runtime.environment,
            version: targetVersion,
          });
          return {
            data: {
              status: "already-current",
              currentVersion: manifest.version,
              targetVersion,
              source: manifest.source,
              binaryPath: manifest.binaryPath,
            },
            human: `cli already at ${targetVersion} (no-op)`,
            exitCode: 0,
          };
        }

        // Asked BEFORE the asset is resolved, so a prerelease machine whose
        // platform the feed does not carry still gets told the useful fact
        // (what it has is newer) rather than "no asset for <platform>".
        const wouldDowngrade = wouldDowngradeCli({
          installedVersion: manifest.version,
          candidateVersion: targetVersion,
        });
        // Consent is the named version AND the flag - see the downgrade
        // contract at the top of this file for why neither half is enough.
        const downgradeConsented =
          args.targetVersion !== null && args.allowDowngrade;
        if (wouldDowngrade && !downgradeConsented) {
          ctx.runtime.logger.info("CLI upgrade declined a downgrade", {
            environment: ctx.runtime.environment,
            currentVersion: manifest.version,
            feedVersion: targetVersion,
            source: manifest.source,
            targetAsserted: args.targetVersion !== null,
            allowDowngrade: args.allowDowngrade,
          });
          // An EXPLICITLY requested version that is not delivered is an
          // error, not a no-op - the same split `host update` makes, for
          // the same reason: "a request for X answered `already at Y`"
          // exits 0 having delivered nothing the caller asked for.
          if (args.targetVersion !== null) {
            throw cliError({
              code: CLI_ERROR_CODES.CLI_UPGRADE_NOT_NEWER,
              message:
                `cli upgrade: the installed cli is ${manifest.version}, newer than the requested ${targetVersion}; ` +
                "nothing was downloaded and the live binary is untouched. Pass --allow-downgrade to install " +
                `${targetVersion} over it.`,
              details: {
                environment: ctx.runtime.environment,
                targetVersion,
                installedVersion: manifest.version,
              },
              exitCode: 1,
            });
          }
          return {
            data: {
              status: "installed-newer",
              currentVersion: manifest.version,
              targetVersion,
              source: manifest.source,
              binaryPath: manifest.binaryPath,
            },
            // One sentence for both the real run and `--dry-run`: the
            // decision is the same, so there is nothing for a dry-run to
            // preview differently.
            human:
              `cli stays at ${manifest.version}; it is newer than ${targetVersion}, the version the release feed publishes. ` +
              `Run 'traycer cli upgrade --target ${targetVersion} --allow-downgrade' to install ${targetVersion} over it.`,
            exitCode: 0,
          };
        }

        const platformKey = currentCliPlatformKey();
        const asset = resolveCliAsset(versions, platformKey);
        // Reached going backwards only with consent, so this is the word
        // for a swap that is going ahead - no run announces a backwards
        // move as an upgrade.
        const direction = wouldDowngrade ? "downgrade" : "upgrade";
        if (args.dryRun) {
          ctx.runtime.logger.info("CLI upgrade dry-run completed", {
            environment: ctx.runtime.environment,
            currentVersion: manifest.version,
            targetVersion,
            platformKey,
          });
          return {
            data: {
              status: "dry-run",
              currentVersion: manifest.version,
              targetVersion,
              source: manifest.source,
              binaryPath: manifest.binaryPath,
              downloadUrl: asset.url,
              // Emitted so callers (and the end-to-end test the audit
              // asks for) can tie the reported version to the exact
              // bytes it names, rather than trusting the number alone.
              downloadSha256: asset.sha256,
            },
            human: `would ${direction} cli ${manifest.version} → ${targetVersion} (source=${manifest.source}, url=${asset.url})`,
            exitCode: 0,
          };
        }

        // Staging goes NEXT TO the live binary so publication is a
        // same-filesystem rename. An unwritable install directory is
        // therefore fatal, and fatal HERE - before the download - rather
        // than after it: publishing atomically means creating a file in
        // that directory, so a directory we cannot create files in has no
        // successful path left. The old code staged into the OS tempdir
        // instead, which only deferred the problem to a cross-device
        // publication that fails the same way, having first downloaded
        // (and then leaked) a full executable per attempt.
        const installDir = dirname(manifest.binaryPath);
        if (!(await directoryWritable(installDir))) {
          ctx.runtime.logger.warn(
            "CLI upgrade refused unwritable install dir",
            {
              environment: ctx.runtime.environment,
              targetVersion,
              platformKey,
            },
          );
          throw cliError({
            code: CLI_ERROR_CODES.CLI_UPGRADE_REPLACE_FAILED,
            message:
              `cli upgrade: ${installDir} is not writable, so the new binary cannot be published ` +
              `next to ${manifest.binaryPath} and swapped in atomically. Nothing was downloaded and ` +
              `the live binary is untouched. Make ${installDir} writable and re-run, or install the ` +
              "new binary by hand and record it with " +
              "'traycer cli re-anchor --binary-path <path> --installed-version <version>'.",
            details: {
              livePath: manifest.binaryPath,
              installDir,
              targetVersion,
            },
            exitCode: 1,
          });
        }
        ctx.runtime.logger.info("CLI upgrade staging root selected", {
          environment: ctx.runtime.environment,
          platformKey,
        });
        const stagingPath = {
          installDir,
          targetVersion,
          platformKey,
          livePath: manifest.binaryPath,
        };
        const downloadPath = resolveStagingPath({
          ...stagingPath,
          stage: "download",
        });

        ctx.progress({
          stage: "download",
          message: `downloading cli ${targetVersion} for ${platformKey}`,
          percent: 0,
          bytes: 0,
          totalBytes: asset.sizeBytes,
          workUnits: null,
        });
        try {
          await downloadToFile({
            url: asset.url,
            destPath: downloadPath,
            expectedSizeBytes: asset.sizeBytes,
            expectedSha256: asset.sha256,
            onProgress: ({ downloadedBytes, totalBytes }) =>
              ctx.progress({
                stage: "download",
                message: `downloading cli ${targetVersion}`,
                percent:
                  totalBytes > 0
                    ? Math.round((downloadedBytes / totalBytes) * 100)
                    : null,
                bytes: downloadedBytes,
                totalBytes,
                workUnits: null,
              }),
            onHeartbeat: (heartbeat) =>
              ctx.progress({
                stage: `registry-cli-${heartbeat.phase}`,
                message:
                  heartbeat.phase === "watchdog"
                    ? "CLI download stalled; retrying"
                    : `CLI download ${heartbeat.phase} ${heartbeat.attempt}`,
                percent: null,
                // Attempt counters are not a transfer measurement. Feeding
                // them to the byte fields made the progress bar redraw as
                // "1 of 200" on every retry; all three stay null so the
                // renderer holds the last real download values.
                bytes: null,
                totalBytes: null,
                workUnits: null,
              }),
            signal: null,
          });
        } catch (cause) {
          ctx.runtime.logger.error(
            "CLI upgrade download failed",
            {
              environment: ctx.runtime.environment,
              targetVersion,
              platformKey,
            },
            errorFromUnknown(cause),
          );
          if (
            cause instanceof Error &&
            (cause as { code?: string }).code !== undefined
          ) {
            throw cause;
          }
          throw cliError({
            code: CLI_ERROR_CODES.CLI_UPGRADE_DOWNLOAD_FAILED,
            message: `cli upgrade: download failed for ${asset.url}: ${cause instanceof Error ? cause.message : String(cause)}`,
            details: { url: asset.url },
            exitCode: 1,
          });
        }

        try {
          await verifyDownloadedCliBinary({
            binaryPath: downloadPath,
            asset,
            targetVersion,
            platformKey,
          });
        } catch (cause) {
          ctx.runtime.logger.error(
            "CLI upgrade signature verification failed",
            {
              environment: ctx.runtime.environment,
              targetVersion,
              platformKey,
            },
            errorFromUnknown(cause),
          );
          // Bytes the signatures condemn are never kept for a later attempt.
          if (
            cause instanceof CliError &&
            cause.code === CLI_ERROR_CODES.HOST_VERIFY_FAILED
          ) {
            await unlink(downloadPath).catch(() => undefined);
          }
          throw cause;
        }
        // Make sure the staged binary is executable on POSIX, before it
        // leaves the download path a later attempt reuses.
        if (process.platform !== "win32") {
          await chmod(downloadPath, 0o755);
        }
        const stagedBinaryPath = resolveStagingPath({
          ...stagingPath,
          stage: "ready",
        });
        await rename(downloadPath, stagedBinaryPath);
        ctx.runtime.logger.info("CLI upgrade staged binary ready", {
          environment: ctx.runtime.environment,
          targetVersion,
          platformKey,
          sizeBytes: asset.sizeBytes,
        });

        ctx.progress({
          stage: "swap",
          message: "swapping live binary",
          percent: null,
          bytes: null,
          totalBytes: null,
          workUnits: null,
        });
        let swap: ReplaceResult;
        try {
          swap = await tryReplaceLiveBinary({
            environment: ctx.runtime.environment,
            stagedBinaryPath,
            livePath: manifest.binaryPath,
            expectedSha256: asset.sha256,
            logger: ctx.runtime.logger,
          });
        } catch (cause) {
          await discardUnlessPending(stagedBinaryPath, manifest.pendingUpgrade);
          throw cause;
        }
        if (swap.status === "replaced") {
          await updateCliManifest(ctx.runtime.environment, {
            version: targetVersion,
            binaryPath: manifest.binaryPath,
            installedAt: new Date().toISOString(),
            pendingUpgrade: null,
          });
          ctx.runtime.logger.info("CLI upgrade replaced live binary", {
            environment: ctx.runtime.environment,
            previousVersion: manifest.version,
            currentVersion: targetVersion,
            source: manifest.source,
          });
          return {
            data: {
              status: "replaced",
              previousVersion: manifest.version,
              currentVersion: targetVersion,
              binaryPath: manifest.binaryPath,
              source: manifest.source,
            },
            human: `${direction === "downgrade" ? "downgraded" : "upgraded"} cli ${manifest.version} → ${targetVersion}`,
            exitCode: 0,
          };
        }
        // Locked - keep the staged binary and record pendingUpgrade.
        //
        // `allowDowngrade` carries the CONSENT forward. Reaching this line at
        // all means the floor above either found no downgrade or found one the
        // caller asked for by name, and the publish happens in a later process
        // that sees only this record - so a consented downgrade that has to be
        // deferred would otherwise arrive at the publisher indistinguishable
        // from a pre-floor accidental one and be refused for ever.
        try {
          await updateCliManifest(ctx.runtime.environment, {
            pendingUpgrade: {
              version: targetVersion,
              stagedBinaryPath,
              stagedAt: new Date().toISOString(),
              reason: "binary-locked",
              allowDowngrade: downgradeConsented,
            },
          });
        } catch (cause) {
          await discardUnlessPending(stagedBinaryPath, manifest.pendingUpgrade);
          throw cause;
        }
        ctx.runtime.logger.warn("CLI upgrade staged pending upgrade", {
          environment: ctx.runtime.environment,
          previousVersion: manifest.version,
          targetVersion,
          source: manifest.source,
          reason: "binary-locked",
        });
        return {
          data: {
            status: "pending-upgrade",
            previousVersion: manifest.version,
            stagedVersion: targetVersion,
            stagedBinaryPath,
            reason: "binary-locked",
            replaceError: swap.errorMessage,
          },
          human:
            `cli upgrade staged ${targetVersion} at ${stagedBinaryPath}; ` +
            `live binary at ${manifest.binaryPath} is locked (likely held by the host supervisor). ` +
            "Restart the host service ('traycer host restart') to finalise the swap.",
          exitCode: 0,
        };
      },
    );
  };
}

// The next attempt downloads to `.download` again, so a `.ready` file no
// pending upgrade names would only hold disk.
async function discardUnlessPending(
  readyPath: string,
  pending: CliPendingUpgrade | null,
): Promise<void> {
  if (pending?.stagedBinaryPath !== readyPath) {
    await unlink(readyPath).catch(() => undefined);
  }
}

interface ReplaceResult {
  readonly status: "replaced" | "locked";
  readonly errorMessage: string | null;
}

async function tryReplaceLiveBinary(opts: {
  readonly environment: Environment;
  readonly stagedBinaryPath: string;
  readonly livePath: string;
  // The release digest, when the caller has one in scope. The
  // same-volume rename path moves the already-verified staged file
  // byte-for-byte and never consults it; it matters on the EXDEV path,
  // where the bytes go through `copyFile`. Callers without it (the
  // deferred finalize path, whose persisted `pendingUpgrade` record
  // carries no digest) pass `null` and get the staged file's own digest
  // instead - see `publishAcrossFilesystems`, which never publishes
  // unverified bytes either way.
  readonly expectedSha256: string | null;
  readonly logger: ILogger;
}): Promise<ReplaceResult> {
  // On Windows the rename will fail with EBUSY/EPERM if the live binary
  // is mapped into a running process. We catch those, treat them as
  // "locked", and leave the staged binary in place for the supervisor
  // to pick up on next restart. POSIX rename succeeds even if the file
  // is open, but EACCES from a read-only filesystem still indicates
  // "we can't swap, keep it staged".
  try {
    opts.logger.info("CLI upgrade attempting live binary replacement", {
      environment: opts.environment,
      expectedSha256: opts.expectedSha256 !== null,
    });
    await rename(opts.stagedBinaryPath, opts.livePath);
    opts.logger.info("CLI upgrade live binary replacement succeeded", {
      environment: opts.environment,
      strategy: "rename",
    });
    await refreshWellKnownSlot(opts.environment, opts.livePath, opts.logger);
    return { status: "replaced", errorMessage: null };
  } catch (err) {
    const code = errnoCodeOf(err);
    if (isBinaryLockedCode(code)) {
      opts.logger.warn("CLI upgrade live binary is locked", {
        environment: opts.environment,
        errorCode: code,
      });
      return {
        status: "locked",
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }
    // POSIX cross-device rename: the staged bytes are on another
    // volume, so they have to be copied. Publication still goes through
    // a destination-side temp + rename - see publishAcrossFilesystems.
    if (code === "EXDEV") {
      opts.logger.info("CLI upgrade falling back to cross-device publication", {
        environment: opts.environment,
        expectedSha256: opts.expectedSha256 !== null,
      });
      return publishAcrossFilesystems(opts);
    }
    opts.logger.error(
      "CLI upgrade live binary replacement failed",
      {
        environment: opts.environment,
        errorCode: code ?? "unknown",
      },
      errorFromUnknown(err),
    );
    throw cliError({
      code: CLI_ERROR_CODES.CLI_UPGRADE_REPLACE_FAILED,
      message: `cli upgrade: replace failed: ${err instanceof Error ? err.message : String(err)}`,
      details: {
        livePath: opts.livePath,
        stagedBinaryPath: opts.stagedBinaryPath,
      },
      exitCode: 1,
    });
  }
}

// Cross-filesystem publication of the staged binary (audit CLI-014).
//
// `rename` refused with EXDEV, so the bytes genuinely have to be copied.
// They are never copied INTO the live path: an interrupted process, a
// full disk, or a short write there leaves the user holding a truncated
// executable, and the previous implementation's digest check then
// unlinked the live path outright - turning a corrupt CLI into no CLI.
//
// Instead the copy lands on a sibling temp file on the DESTINATION
// filesystem, is verified there, and is published with the same atomic
// rename the same-volume path uses. That is also what "retain/recover
// the previous binary" reduces to once publication is atomic: every
// failure mode before the rename leaves the previous binary
// byte-for-byte intact, so there is no window in which it is gone and
// nothing to restore from.
//
// `cli upgrade` no longer reaches this: it stages beside the live binary
// and refuses outright when that directory is unwritable, so its rename
// is same-volume by construction. What still reaches it is the deferred
// finalize path holding a `pendingUpgrade` an OLDER CLI staged in the OS
// tempdir - which is exactly the compatibility case this must keep
// handling, and the one whose record carries no release digest.
async function publishAcrossFilesystems(opts: {
  readonly environment: Environment;
  readonly stagedBinaryPath: string;
  readonly livePath: string;
  readonly expectedSha256: string | null;
  readonly logger: ILogger;
}): Promise<ReplaceResult> {
  const liveDir = dirname(opts.livePath);
  // Distinct from the `.download` staging file `resolveStagingPath` builds:
  // this one is per-attempt and is always removed, on success or failure.
  const publishPath = join(
    liveDir,
    `.${basename(opts.livePath)}.traycer-upgrade-${process.pid}-${Math.random()
      .toString(16)
      .slice(2, 8)}.tmp`,
  );
  try {
    // What the published copy must hash to. Prefer the release digest;
    // when the caller has none - the deferred finalize path, whose
    // persisted `pendingUpgrade` record carries no digest - fall back to
    // the staged file's own digest, read here, immediately before the
    // copy. That is strictly weaker: it proves the published bytes equal
    // the staged bytes, NOT that the staged bytes are still the release.
    // Authenticating a staged file that was tampered with between
    // download and finalize needs the digest persisted alongside
    // `pendingUpgrade`, which is a `@traycer/protocol` schema change.
    // But it does close the gap that matters here - copyFile is not
    // byte-for-byte safe, so an unverified cross-volume copy could
    // publish a short or corrupt file over a working CLI and report
    // success. There is now no publication path that skips verification.
    const expectedPublishedSha256 =
      opts.expectedSha256 ??
      (await hashFileSha256(opts.stagedBinaryPath, null));
    await copyFile(opts.stagedBinaryPath, publishPath);
    // The staged binary already carries the executable bit on POSIX, but
    // it is set on the staged path, not inherited by a fresh copy under
    // every umask - stamp it on the file that is actually published.
    if (process.platform !== "win32") {
      await chmod(publishPath, 0o755);
    }
    const actual = await hashFileSha256(publishPath, null);
    if (actual !== expectedPublishedSha256) {
      opts.logger.error(
        "CLI upgrade cross-device copy hash mismatch",
        {
          environment: opts.environment,
          digestSource: opts.expectedSha256 !== null ? "release" : "staged",
        },
        null,
      );
      await safeUnlink(publishPath, opts.environment, opts.logger);
      throw cliError({
        code: CLI_ERROR_CODES.CLI_UPGRADE_REPLACE_FAILED,
        message:
          `cli upgrade: cross-device copy hash mismatch (expected ${expectedPublishedSha256}, got ${actual}); ` +
          `the live binary at ${opts.livePath} was left untouched`,
        details: {
          livePath: opts.livePath,
          stagedBinaryPath: opts.stagedBinaryPath,
          publishPath,
          expectedSha256: expectedPublishedSha256,
          actualSha256: actual,
          digestSource: opts.expectedSha256 !== null ? "release" : "staged",
        },
        exitCode: 1,
      });
    }
  } catch (prepareErr) {
    if (prepareErr instanceof CliError) throw prepareErr;
    await safeUnlink(publishPath, opts.environment, opts.logger);
    const prepareCode = errnoCodeOf(prepareErr);
    opts.logger.error(
      "CLI upgrade cross-device copy failed",
      {
        environment: opts.environment,
        errorCode: prepareCode ?? "unknown",
      },
      errorFromUnknown(prepareErr),
    );
    // The common cause is an install directory the user cannot write
    // to - which is also why staging landed on another volume in the
    // first place. There is no atomic publication without creating a
    // file next to the live binary, so say what to fix rather than
    // streaming bytes over the live path the way the old fallback did.
    throw cliError({
      code: CLI_ERROR_CODES.CLI_UPGRADE_REPLACE_FAILED,
      message:
        `cli upgrade: could not stage the new binary next to ${opts.livePath} ` +
        `(${prepareCode ?? "unknown error"}: ${prepareErr instanceof Error ? prepareErr.message : String(prepareErr)}). ` +
        `The live binary was left untouched. Make ${liveDir} writable and re-run, or install the new ` +
        "binary by hand and record it with 'traycer cli re-anchor --binary-path <path> --installed-version <version>'.",
      details: {
        livePath: opts.livePath,
        liveDir,
        stagedBinaryPath: opts.stagedBinaryPath,
        publishPath,
        errorCode: prepareCode,
      },
      exitCode: 1,
    });
  }

  try {
    await rename(publishPath, opts.livePath);
  } catch (publishErr) {
    const publishCode = errnoCodeOf(publishErr);
    await safeUnlink(publishPath, opts.environment, opts.logger);
    if (isBinaryLockedCode(publishCode)) {
      // Same contract as the same-volume path: a held binary is a
      // deferrable state, not a failure. The staged binary is still
      // where the caller left it, so `pendingUpgrade` stays finalisable.
      opts.logger.warn("CLI upgrade live binary is locked", {
        environment: opts.environment,
        errorCode: publishCode,
        strategy: "cross-device",
      });
      return {
        status: "locked",
        errorMessage:
          publishErr instanceof Error ? publishErr.message : String(publishErr),
      };
    }
    opts.logger.error(
      "CLI upgrade cross-device publication failed",
      {
        environment: opts.environment,
        errorCode: publishCode ?? "unknown",
      },
      errorFromUnknown(publishErr),
    );
    throw cliError({
      code: CLI_ERROR_CODES.CLI_UPGRADE_REPLACE_FAILED,
      message:
        `cli upgrade: cross-device publication failed: ${publishErr instanceof Error ? publishErr.message : String(publishErr)}; ` +
        `the live binary at ${opts.livePath} was left untouched`,
      details: {
        livePath: opts.livePath,
        stagedBinaryPath: opts.stagedBinaryPath,
        publishPath,
      },
      exitCode: 1,
    });
  }

  // Published. The staged copy is now redundant; a lingering one is
  // harmless, so its removal stays best-effort.
  await safeUnlink(opts.stagedBinaryPath, opts.environment, opts.logger);
  opts.logger.info("CLI upgrade live binary replacement succeeded", {
    environment: opts.environment,
    strategy: "cross-device-publish",
  });
  await refreshWellKnownSlot(opts.environment, opts.livePath, opts.logger);
  return { status: "replaced", errorMessage: null };
}

// Where the download lands (`.download`) and where the checked bytes wait
// for the swap (`.ready`), each guaranteed NOT to be the live binary.
//
// Two names because a `pendingUpgrade` records the `.ready` path and a later
// restart publishes whatever it holds. Only bytes that passed every check are
// renamed onto it, so a retry that fails part-way changes the `.download`
// file and never what a pending upgrade will publish.
//
// Both names are `.traycer-cli-staged-<digest>.<stage>`, the digest taken
// over the live binary's name, the target version and the platform. So each
// install sharing a directory has its own files; neither can be a name a CLI
// from before the signature check recorded in a `pendingUpgrade`
// (`.traycer-upgrade-<version>-<platform>.download`), a record that survives
// a finalizer stopped after the swap and that no download may refill; and
// the name stays short whatever the live name or the version.
//
// `downloadToFile` treats its destination as a RESUMABLE PARTIAL: it
// reads the existing size to resume from, and discards or truncates it
// on a restart. Pointed at the live executable that is not a download,
// it is destruction - resuming "from" a working CLI's bytes yields a
// corrupt file, and a restart deletes it outright, before any digest is
// ever checked.
//
// A name built from the version alone could collide: a re-anchored manual
// install may already be named like it, since `cli re-anchor` records the
// version it is told rather than the one in the filename. A live binary can
// carry a staging name only if that name is the digest of itself. Symlinks,
// hardlinks and Windows 8.3 short names are outside what naming can rule out.
function resolveStagingPath(opts: {
  readonly installDir: string;
  readonly targetVersion: string;
  readonly platformKey: string;
  readonly livePath: string;
  readonly stage: "download" | "ready";
}): string {
  // Deterministic on purpose - a retry reuses one staging file instead of
  // littering the install directory.
  //
  // NOTE for anyone asserting on this directory's contents: unrelated
  // temp families live here. The `.download` file is deliberately LEFT
  // BEHIND after a failure so the next attempt reuses it, unless the
  // signatures condemn it. The `.ready` file stays only while a
  // `pendingUpgrade` names it. The `.tmp` file (see
  // `publishAcrossFilesystems`) is always cleaned up. Match on the suffix.
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        basename(opts.livePath),
        opts.targetVersion,
        opts.platformKey,
      ]),
    )
    .digest("hex")
    .slice(0, 32);
  return join(
    opts.installDir,
    `.traycer-cli-staged-${digest}.${opts.stage}${binaryExtension()}`,
  );
}

// Codes that mean "the live binary is held open / not replaceable right
// now" rather than "the upgrade is broken". Callers turn these into a
// retained `pendingUpgrade` instead of an error.
function isBinaryLockedCode(code: string | null): boolean {
  return (
    code === "EBUSY" ||
    code === "EPERM" ||
    code === "EACCES" ||
    code === "ETXTBSY"
  );
}

function errnoCodeOf(err: unknown): string | null {
  return err !== null && typeof err === "object" && "code" in err
    ? String((err as { code: unknown }).code)
    : null;
}

async function safeUnlink(
  path: string,
  environment: Environment,
  logger: ILogger,
): Promise<void> {
  try {
    await unlink(path);
  } catch (unlinkErr) {
    if (errnoCodeOf(unlinkErr) === "ENOENT") return;
    logger.warn("CLI upgrade failed to remove temporary file", {
      environment,
      errorName: errorFromUnknown(unlinkErr).name,
      errorMessage: errorFromUnknown(unlinkErr).message,
    });
  }
}

// Loose equality for a user-supplied `--target` assertion against the
// feed's version. Only surface noise is normalised (whitespace, a
// leading `v`) - `--target 1.2` never matches `1.2.0`, because the point
// of the flag is to assert an EXACT build.
function sameCliVersion(a: string, b: string): boolean {
  return normalizeCliVersion(a) === normalizeCliVersion(b);
}

function normalizeCliVersion(value: string): string {
  const trimmed = value.trim();
  return trimmed.startsWith("v") || trimmed.startsWith("V")
    ? trimmed.slice(1)
    : trimmed;
}

// Live CLI bytes just changed at `livePath`; refresh the well-known slot
// so it keeps serving the current binary. The slot is a byte COPY (see
// `stageWellKnownCliBinary` for why it is not a symlink), so every writer
// of live CLI bytes must re-stage it - a stale copy is what the host
// daemon would keep shelling for doctor / update. Best-effort like every
// other slot write: a failure leaves the previous slot contents serving,
// which is the accepted stale-but-functional worst case.
async function refreshWellKnownSlot(
  environment: Environment,
  livePath: string,
  logger: ILogger,
): Promise<void> {
  const staged = await stageWellKnownCliBinary({
    environment,
    binaryPath: livePath,
  });
  if (staged.staged === "failed") {
    logger.warn("CLI upgrade well-known slot refresh failed", {
      environment,
      errorName: staged.errorName,
      errorMessage: staged.errorMessage,
    });
  }
}

async function directoryWritable(dirPath: string): Promise<boolean> {
  const probe = join(dirPath, `.traycer-upgrade-probe-${process.pid}`);
  try {
    await writeFile(probe, "");
    await unlink(probe);
    return true;
  } catch {
    return false;
  }
}

function binaryExtension(): string {
  return process.platform === "win32" ? ".exe" : "";
}

// Probe whether a pending-upgrade can now be finalised - invoked by
// future CLI bootstrap paths and Doctor checks. Exported so the
// Desktop bridge can call it via NDJSON without subprocessing twice.
export async function pendingUpgradeFinalisable(opts: {
  readonly stagedBinaryPath: string;
}): Promise<boolean> {
  try {
    const s = await stat(opts.stagedBinaryPath);
    return s.isFile() && s.size > 0;
  } catch {
    return false;
  }
}

export type FinalizePendingCliUpgradeOutcome =
  | { readonly status: "no-pending" }
  | { readonly status: "no-manifest" }
  | {
      readonly status: "staged-binary-missing";
      readonly stagedVersion: string;
      readonly stagedBinaryPath: string;
      readonly livePath: string;
    }
  | {
      readonly status: "still-locked";
      readonly stagedBinaryPath: string;
      readonly livePath: string;
      readonly errorMessage: string;
    }
  // The staged binary is BELOW the installed version, so publishing it
  // would move the CLI backwards. Nothing was attempted and nothing went
  // wrong: the record is superseded. See the guard in
  // `finalizePendingCliUpgrade` for why the manifest is read as untrusted
  // input here rather than trusted to be ordered.
  | {
      readonly status: "installed-newer";
      readonly stagedVersion: string;
      readonly installedVersion: string;
      readonly stagedBinaryPath: string;
      readonly livePath: string;
    }
  // Publication genuinely failed (full disk, unwritable install dir,
  // digest mismatch on a cross-filesystem copy). Reported rather than
  // thrown: `host restart` stops the service BEFORE calling this and
  // relaunches only after it returns, so throwing here would leave the
  // host down because a bolt-on CLI self-upgrade failed. The live binary
  // is untouched and `pendingUpgrade` is retained either way.
  | {
      readonly status: "publish-failed";
      readonly stagedBinaryPath: string;
      readonly livePath: string;
      readonly errorMessage: string;
    }
  | {
      readonly status: "manifest-update-failed";
      readonly previousVersion: string;
      readonly version: string;
      readonly stagedBinaryPath: string;
      readonly livePath: string;
      readonly errorMessage: string;
    }
  | {
      readonly status: "finalised";
      readonly previousVersion: string;
      readonly version: string;
      readonly binaryPath: string;
    };

// Attempt to complete a previously-staged CLI upgrade. The expected
// caller is a controlled supervisor restart that has just stopped the
// host service (which releases the CLI binary lock on Windows). If
// the staged binary is still present and the live binary can be
// replaced, the swap happens here and `pendingUpgrade` is cleared.
//
// This is intentionally idempotent and tolerant of "nothing to do"
// states: callers can invoke it on every restart without checking
// readiness first, and Doctor uses the same function to surface the
// "still locked" diagnostic without re-running the upgrade download.
export async function finalizePendingCliUpgrade(opts: {
  readonly environment: Environment;
}): Promise<FinalizePendingCliUpgradeOutcome> {
  const logger = createCliLogger(opts.environment);
  logger.info("CLI pending upgrade finalization started", {
    environment: opts.environment,
  });
  const manifest = await readCliManifest(opts.environment);
  if (manifest === null) {
    logger.info("CLI pending upgrade finalization skipped; no manifest", {
      environment: opts.environment,
    });
    return { status: "no-manifest" };
  }
  const pending = manifest.pendingUpgrade;
  if (pending === null) {
    logger.info(
      "CLI pending upgrade finalization skipped; no pending upgrade",
      {
        environment: opts.environment,
        currentVersion: manifest.version,
        source: manifest.source,
      },
    );
    return { status: "no-pending" };
  }
  if (
    !(await pendingUpgradeFinalisable({
      stagedBinaryPath: pending.stagedBinaryPath,
    }))
  ) {
    logger.warn("CLI pending upgrade staged binary missing", {
      environment: opts.environment,
      currentVersion: manifest.version,
      pendingVersion: pending.version,
      reason: pending.reason,
    });
    return {
      status: "staged-binary-missing",
      stagedVersion: pending.version,
      stagedBinaryPath: pending.stagedBinaryPath,
      livePath: manifest.binaryPath,
    };
  }
  // The same floor `cli upgrade` applies when it STAGES, re-asked here
  // where the bytes are actually published.
  //
  // This guard was removed once, on the argument that no writer of this
  // manifest produces a pending record below the installed version - which
  // is true of our writers and is the WRONG TEST for this function. What
  // runs here reads a FILE and publishes an executable from what it says,
  // so the question is what the input can express, not what today's
  // writers emit. A JSON record below the install is expressible, and a
  // concrete population already holds one: every machine where a pre-fix
  // `cli upgrade` staged the feed's older stable over a prerelease while
  // the binary was locked wrote exactly that record. Treating the manifest
  // as untrusted input is validation, not a branch for an impossible state.
  //
  // `pendingUpgrade` is RETAINED, like every other outcome here that does
  // not swap: the record is superseded, not false, and Doctor's card reads
  // the same ordering to say so (see `CLI_UPGRADE_PENDING`).
  //
  // `allowDowngrade` is the whole reason this is a floor and not a wall. The
  // guard asks the ordering AND the consent, because the two states it has to
  // separate carry identical versions: a pre-floor accidental record, and a
  // downgrade the person asked for by name whose publish was deferred because
  // the live binary was locked. Reading the ordering alone refused both -
  // which made `cli upgrade --target X --allow-downgrade` unable to complete
  // on a locked binary at all, and sent Doctor's own card at the command that
  // could not finish. Consent travels on the record for exactly this hop.
  if (
    wouldDowngradeCli({
      installedVersion: manifest.version,
      candidateVersion: pending.version,
    }) &&
    !pending.allowDowngrade
  ) {
    logger.info("CLI pending upgrade is below the installed version", {
      environment: opts.environment,
      currentVersion: manifest.version,
      pendingVersion: pending.version,
    });
    return {
      status: "installed-newer",
      stagedVersion: pending.version,
      installedVersion: manifest.version,
      stagedBinaryPath: pending.stagedBinaryPath,
      livePath: manifest.binaryPath,
    };
  }

  // A publication failure must not escape as an exception - see the
  // `publish-failed` variant for why the restart path cannot survive one.
  let swap: ReplaceResult;
  try {
    swap = await tryReplaceLiveBinary({
      environment: opts.environment,
      stagedBinaryPath: pending.stagedBinaryPath,
      livePath: manifest.binaryPath,
      // The persisted `pendingUpgrade` record carries no release digest,
      // so this path pins the copy to the staged file's own digest
      // instead - see `publishAcrossFilesystems`.
      expectedSha256: null,
      logger,
    });
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    logger.error(
      "CLI pending upgrade publication failed",
      {
        environment: opts.environment,
        currentVersion: manifest.version,
        pendingVersion: pending.version,
      },
      errorFromUnknown(err),
    );
    return {
      status: "publish-failed",
      stagedBinaryPath: pending.stagedBinaryPath,
      livePath: manifest.binaryPath,
      errorMessage,
    };
  }
  if (swap.status === "locked") {
    logger.warn("CLI pending upgrade still locked", {
      environment: opts.environment,
      currentVersion: manifest.version,
      pendingVersion: pending.version,
    });
    return {
      status: "still-locked",
      stagedBinaryPath: pending.stagedBinaryPath,
      livePath: manifest.binaryPath,
      errorMessage: swap.errorMessage ?? "binary still held by another process",
    };
  }
  const installedAt = new Date().toISOString();
  try {
    await clearPendingUpgrade(opts.environment, {
      version: pending.version,
      binaryPath: manifest.binaryPath,
      installedAt,
    });
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    logger.error(
      "CLI pending upgrade binary replaced but manifest update failed",
      {
        environment: opts.environment,
        previousVersion: manifest.version,
        version: pending.version,
        livePath: manifest.binaryPath,
      },
      errorFromUnknown(err),
    );
    return {
      status: "manifest-update-failed",
      previousVersion: manifest.version,
      version: pending.version,
      stagedBinaryPath: pending.stagedBinaryPath,
      livePath: manifest.binaryPath,
      errorMessage,
    };
  }
  logger.info("CLI pending upgrade finalized", {
    environment: opts.environment,
    previousVersion: manifest.version,
    version: pending.version,
  });
  return {
    status: "finalised",
    previousVersion: manifest.version,
    version: pending.version,
    binaryPath: manifest.binaryPath,
  };
}

// Inspect manifest for an outstanding pending-upgrade without
// touching the live binary. Doctor uses this read-only path to render
// the pending-upgrade issue card.
export async function readPendingCliUpgrade(opts: {
  readonly environment: Environment;
}): Promise<{
  readonly pending: CliPendingUpgrade;
  readonly currentVersion: string;
  readonly binaryPath: string;
  readonly source: CliInstallSource;
} | null> {
  const logger = createCliLogger(opts.environment);
  const manifest = await readCliManifest(opts.environment);
  if (manifest === null || manifest.pendingUpgrade === null) {
    logger.debug("CLI pending upgrade read found nothing pending", {
      environment: opts.environment,
      hasManifest: manifest !== null,
    });
    return null;
  }
  logger.info("CLI pending upgrade read found pending upgrade", {
    environment: opts.environment,
    currentVersion: manifest.version,
    pendingVersion: manifest.pendingUpgrade.version,
    source: manifest.source,
    reason: manifest.pendingUpgrade.reason,
  });
  return {
    pending: manifest.pendingUpgrade,
    currentVersion: manifest.version,
    binaryPath: manifest.binaryPath,
    source: manifest.source,
  };
}

// The CLI feed is unsigned, so neither the sha256 nor the version it names
// proves anything on its own. A build that requires the ML-DSA signature
// checks the downloaded binary before it is staged: minisign under a baked key
// whose id the feed pins, the ML-DSA sidecar from the same origin, and the
// signed trusted comment, which the release pipeline writes as
// `traycer-cli <version> <platformKey>` and which must name the version and
// platform the feed offers. Without that last check a feed could relabel an
// older signed binary as a newer release. A build that bakes no ML-DSA key
// (source, dev) keeps the sha256 check alone.
async function verifyDownloadedCliBinary(opts: {
  readonly binaryPath: string;
  readonly asset: HostPlatformAsset;
  readonly targetVersion: string;
  readonly platformKey: string;
}): Promise<void> {
  const { asset } = opts;
  const trustedKeySet = await loadTrustedKeys();
  const mldsa = mldsaSidecarCheck(
    trustedKeySet,
    asset.signatureUrl,
    null,
    null,
  );
  if (mldsa === null) return;
  const verified = await verifyMinisignArchive({
    archivePath: opts.binaryPath,
    signature: await fetchRequiredSignatureBytes(asset.signatureUrl, {
      signal: null,
      onHeartbeat: null,
    }),
    signatureSourceLabel: asset.signatureUrl,
    trustedKeys: trustedKeySet.keys,
    mldsa,
  });
  if (verified.keyId !== asset.publicKeyId) {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
      message: `cli upgrade: signature key id '${verified.keyId}' does not match the feed's publicKeyId '${asset.publicKeyId}'`,
      details: {
        signatureKeyId: verified.keyId,
        feedPublicKeyId: asset.publicKeyId,
      },
      exitCode: 1,
    });
  }
  const signedIdentity = `traycer-cli ${opts.targetVersion} ${opts.platformKey}`;
  if (verified.trustedComment !== signedIdentity) {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
      message: `cli upgrade: the signature names '${verified.trustedComment}', not the '${signedIdentity}' the release feed offers`,
      details: {
        signedIdentity: verified.trustedComment,
        feedIdentity: signedIdentity,
      },
      exitCode: 1,
    });
  }
}
