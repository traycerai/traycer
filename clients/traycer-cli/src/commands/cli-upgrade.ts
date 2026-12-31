import {
  chmod,
  copyFile,
  mkdtemp,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { flushFile, flushRename } from "../installer/flush-tree";
import { hashFileSha256 } from "../installer/sha256";
import { downloadToFile } from "../registry/fetch-resource";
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
import {
  CLI_ERROR_CODES,
  CliError,
  cliError,
  isErrnoException,
} from "../runner/errors";
import { stageWellKnownCliBinary } from "../store/well-known-cli";
import { createCliLogger, errorFromUnknown, type ILogger } from "../logger";
import { readCliBinaryVersion } from "../store/cli-binary-version";
import { withCliLock } from "../store/cli-lock";
import {
  versionForDowngradeCheck,
  wouldDowngradeCli,
} from "../upgrade/downgrade-floor";
import { publishLegacySwapRecovery } from "../upgrade/finalize-helper";
import { serviceLabelFor } from "../service/label";
import {
  admitWindowsCliPublication,
  readAuthenticatedWindowsCliVersion,
  readWindowsCliEvidence,
  saveWindowsCliEvidence,
  unverifiedWindowsCliPublication,
  windowsCliEvidencePath,
  type WindowsCliCandidate,
} from "../upgrade/windows-cli-publication";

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
        // The invoked CLI may be a copy in the well-known slot. Read the
        // install path we would actually replace. An unreadable binary can
        // still be repaired, but only a declared version proves a no-op.
        const declaredVersion =
          process.platform === "win32"
            ? await readAuthenticatedWindowsCliVersion(manifest.binaryPath)
            : await readCliBinaryVersion(manifest.binaryPath);
        const currentVersion = declaredVersion ?? manifest.version;
        ctx.runtime.logger.info("CLI upgrade target resolved", {
          environment: ctx.runtime.environment,
          currentVersion,
          targetVersion,
          source: manifest.source,
          latestVersion: versions.latest,
          targetAsserted: args.targetVersion !== null,
        });
        if (
          declaredVersion !== null &&
          sameCliVersion(declaredVersion, targetVersion)
        ) {
          const pending = manifest.pendingUpgrade;
          const completedPending =
            pending !== null &&
            sameCliVersion(declaredVersion, pending.version);
          if (
            !args.dryRun &&
            (manifest.version !== targetVersion || completedPending)
          ) {
            await updateCliManifest(ctx.runtime.environment, {
              version: targetVersion,
              pendingUpgrade: completedPending ? null : pending,
            });
          }
          ctx.runtime.logger.info("CLI upgrade no-op; already current", {
            environment: ctx.runtime.environment,
            version: targetVersion,
          });
          return {
            data: {
              status: "already-current",
              currentVersion,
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
        const downgradeFloorVersion = versionForDowngradeCheck(
          declaredVersion,
          manifest.version,
        );
        const wouldDowngrade = wouldDowngradeCli({
          installedVersion: downgradeFloorVersion,
          candidateVersion: targetVersion,
        });
        // Consent is the named version AND the flag - see the downgrade
        // contract at the top of this file for why neither half is enough.
        const downgradeConsented =
          args.targetVersion !== null && args.allowDowngrade;
        if (wouldDowngrade && !downgradeConsented) {
          ctx.runtime.logger.info("CLI upgrade declined a downgrade", {
            environment: ctx.runtime.environment,
            currentVersion: downgradeFloorVersion,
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
                `cli upgrade: the installed cli is ${downgradeFloorVersion}, newer than the requested ${targetVersion}; ` +
                "nothing was downloaded and the live binary is untouched. Pass --allow-downgrade to install " +
                `${targetVersion} over it.`,
              details: {
                environment: ctx.runtime.environment,
                targetVersion,
                installedVersion: downgradeFloorVersion,
              },
              exitCode: 1,
            });
          }
          return {
            data: {
              status: "installed-newer",
              currentVersion: downgradeFloorVersion,
              targetVersion,
              source: manifest.source,
              binaryPath: manifest.binaryPath,
            },
            // One sentence for both the real run and `--dry-run`: the
            // decision is the same, so there is nothing for a dry-run to
            // preview differently.
            human:
              `cli stays at ${downgradeFloorVersion}; it is newer than ${targetVersion}, the version the release feed publishes. ` +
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
            currentVersion,
            targetVersion,
            platformKey,
          });
          return {
            data: {
              status: "dry-run",
              currentVersion,
              targetVersion,
              source: manifest.source,
              binaryPath: manifest.binaryPath,
              downloadUrl: asset.url,
              // Emitted so callers (and the end-to-end test the audit
              // asks for) can tie the reported version to the exact
              // bytes it names, rather than trusting the number alone.
              downloadSha256: asset.sha256,
            },
            human: `would ${direction} cli ${currentVersion} → ${targetVersion} (source=${manifest.source}, url=${asset.url})`,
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
        const stagedBinaryPath = resolveStagingPath({
          installDir,
          targetVersion,
          platformKey,
          livePath: manifest.binaryPath,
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
            destPath: stagedBinaryPath,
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

        // Make sure the staged binary is executable on POSIX.
        if (process.platform !== "win32") {
          await chmod(stagedBinaryPath, 0o755);
        }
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
        if (
          process.platform === "win32" &&
          versions.signedEnvelope !== undefined
        ) {
          await saveWindowsCliEvidence(
            stagedBinaryPath,
            versions.signedEnvelope,
          );
        }
        const swap = await tryReplaceLiveBinary({
          environment: ctx.runtime.environment,
          platform: process.platform,
          candidate: {
            kind: "release",
            version: targetVersion,
            sha256: asset.sha256,
          },
          stagedBinaryPath,
          livePath: manifest.binaryPath,
          logger: ctx.runtime.logger,
        });
        if (swap.status === "replaced") {
          await updateCliManifest(ctx.runtime.environment, {
            version: targetVersion,
            binaryPath: manifest.binaryPath,
            installedAt: new Date().toISOString(),
            pendingUpgrade: null,
          });
          ctx.runtime.logger.info("CLI upgrade replaced live binary", {
            environment: ctx.runtime.environment,
            previousVersion: currentVersion,
            currentVersion: targetVersion,
            source: manifest.source,
          });
          return {
            data: {
              status: "replaced",
              previousVersion: currentVersion,
              currentVersion: targetVersion,
              binaryPath: manifest.binaryPath,
              source: manifest.source,
            },
            human: `${direction === "downgrade" ? "downgraded" : "upgraded"} cli ${currentVersion} → ${targetVersion}`,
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
        if (
          process.platform === "win32" &&
          versions.signedEnvelope === undefined
        ) {
          throw unverifiedWindowsCliPublication();
        }
        await updateCliManifest(ctx.runtime.environment, {
          pendingUpgrade: {
            version: targetVersion,
            stagedBinaryPath,
            stagedAt: new Date().toISOString(),
            reason: "binary-locked",
            allowDowngrade: downgradeConsented,
            ...(process.platform === "win32"
              ? { windowsEvidence: "signed-feed-v1" }
              : {}),
          },
        });
        ctx.runtime.logger.warn("CLI upgrade staged pending upgrade", {
          environment: ctx.runtime.environment,
          previousVersion: currentVersion,
          targetVersion,
          source: manifest.source,
          reason: "binary-locked",
        });
        return {
          data: {
            status: "pending-upgrade",
            previousVersion: currentVersion,
            stagedVersion: targetVersion,
            reason: "binary-locked",
            ...(process.platform === "win32"
              ? { replaceError: "The installed CLI is still in use." }
              : { stagedBinaryPath, replaceError: swap.errorMessage }),
          },
          human:
            process.platform === "win32"
              ? "The installed CLI is still in use. Run 'traycer host restart' to finish the upgrade."
              : `cli upgrade staged ${targetVersion} at ${stagedBinaryPath}; ` +
                `live binary at ${manifest.binaryPath} is locked (likely held by the host supervisor). ` +
                "Restart the host service ('traycer host restart') to finalise the swap.",
          exitCode: 0,
        };
      },
    );
  };
}

interface ReplaceResult {
  readonly status: "replaced" | "locked";
  readonly errorMessage: string | null;
}

interface ReplaceLiveBinaryOptions {
  readonly environment: Environment;
  readonly platform: NodeJS.Platform;
  readonly candidate: Exclude<WindowsCliCandidate, { readonly kind: "anchor" }>;
  readonly stagedBinaryPath: string;
  readonly livePath: string;
  readonly legacyDetached?: boolean;
  readonly expectedStagedSha256?: string;
  readonly logger: ILogger;
}

async function tryReplaceLiveBinary(
  opts: ReplaceLiveBinaryOptions,
): Promise<ReplaceResult & { readonly handoff: PendingCliHandoff | null }> {
  const { candidate } = opts;
  let admittedDigest = candidate.kind === "release" ? candidate.sha256 : null;
  let digest = admittedDigest;
  let swap: ReplaceResult;
  if (opts.platform === "win32") {
    const admit = async () => {
      const publication = await admitWindowsCliPublication({
        label: serviceLabelFor(opts.environment),
        stagedBinaryPath: opts.stagedBinaryPath,
        currentBinaryPath: opts.livePath,
        candidate,
        legacyDetached: opts.legacyDetached,
      });
      if (
        opts.expectedStagedSha256 !== undefined &&
        publication.sha256 !== opts.expectedStagedSha256
      ) {
        throw unverifiedWindowsCliPublication();
      }
      return publication;
    };
    const publication = await admit();
    admittedDigest = publication.sha256;
    digest = admittedDigest;
    if (publication.kind === "identical") {
      swap = { status: "replaced", errorMessage: null };
    } else {
      if (candidate.kind === "pending") {
        digest = await pendingPublicationDigest(
          opts.stagedBinaryPath,
          candidate.version,
          digest,
        );
      }
      // Publish a private sibling. In protected modes the hash must match
      // the authenticated bytes even if the original path changed.
      swap =
        digest === null
          ? await replaceLiveBinary(opts, digest)
          : await publishVerifiedCopy({
              ...opts,
              expectedSha256: digest,
              digestSource: publication.sha256 === null ? "staged" : "release",
            });
    }
  } else {
    if (candidate.kind === "pending") {
      digest = await pendingPublicationDigest(
        opts.stagedBinaryPath,
        candidate.version,
        null,
      );
    }
    swap = await replaceLiveBinary(opts, digest);
  }
  if (swap.status === "replaced") {
    const signedEnvelope =
      opts.platform === "win32"
        ? await readWindowsCliEvidence(opts.stagedBinaryPath).catch(() => null)
        : null;
    const separateStage =
      opts.platform === "win32" &&
      resolve(opts.stagedBinaryPath).toLowerCase() !==
        resolve(opts.livePath).toLowerCase();
    if (signedEnvelope !== null && separateStage) {
      let saved = false;
      try {
        await saveWindowsCliEvidence(opts.livePath, signedEnvelope);
        saved = true;
      } catch (error) {
        opts.logger.warn("CLI release evidence could not be saved", {
          environment: opts.environment,
          errorMessage: errorFromUnknown(error).message,
        });
      }
      if (saved) {
        await safeUnlink(
          windowsCliEvidencePath(opts.stagedBinaryPath),
          opts.environment,
          opts.logger,
        );
      }
    }
    await refreshWellKnownSlot(
      opts.environment,
      opts.livePath,
      admittedDigest === null
        ? candidate
        : {
            kind: "release",
            version: candidate.version,
            sha256: admittedDigest,
            signedEnvelope: signedEnvelope ?? undefined,
          },
      opts.logger,
    );
  }
  return {
    ...swap,
    handoff:
      swap.status === "locked" &&
      opts.platform === "win32" &&
      candidate.kind === "pending"
        ? {
            stagedBinaryPath: opts.stagedBinaryPath,
            sha256: admittedDigest,
            windowsEvidence: candidate.evidence,
          }
        : null,
  };
}

async function pendingPublicationDigest(
  stagedBinaryPath: string,
  pendingVersion: string,
  authenticatedSha256: string | null,
): Promise<string> {
  const staged = await probeStagedCliVersion(
    stagedBinaryPath,
    authenticatedSha256,
  );
  // A legacy pending record can still finalize if its version cannot be
  // probed. A contradictory declaration is evidence it no longer matches.
  if (staged.version !== null && staged.version !== pendingVersion) {
    throw new Error(
      "The staged CLI declares a different version. Run 'traycer cli upgrade' to stage it again.",
    );
  }
  if (staged.sha256 !== (await hashFileSha256(stagedBinaryPath, null))) {
    throw new Error("The staged CLI changed while its version was checked.");
  }
  return staged.sha256;
}

async function replaceLiveBinary(
  opts: ReplaceLiveBinaryOptions,
  expectedSha256: string | null,
): Promise<ReplaceResult> {
  // On Windows the rename will fail with EBUSY/EPERM if the live binary
  // is mapped into a running process. We catch those, treat them as
  // "locked", and leave the staged binary in place for the supervisor
  // to pick up on next restart. POSIX rename succeeds even if the file
  // is open, but EACCES from a read-only filesystem still indicates
  // "we can't swap, keep it staged".
  try {
    opts.logger.info("CLI upgrade attempting live binary replacement", {
      environment: opts.environment,
      expectedSha256: expectedSha256 !== null,
    });
    // This program starts everything else, so it never takes the live name
    // before its bytes are on the disk.
    await flushFile(opts.stagedBinaryPath);
    await rename(opts.stagedBinaryPath, opts.livePath);
    await flushRename(dirname(opts.livePath));
    opts.logger.info("CLI upgrade live binary replacement succeeded", {
      environment: opts.environment,
      strategy: "rename",
    });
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
    // a destination-side temp + rename.
    if (code === "EXDEV") {
      opts.logger.info("CLI upgrade falling back to cross-device publication", {
        environment: opts.environment,
        expectedSha256: expectedSha256 !== null,
      });
      return publishVerifiedCopy({
        ...opts,
        expectedSha256,
        digestSource: opts.candidate.kind === "release" ? "release" : "staged",
      });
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

// Windows and cross-filesystem publication of the staged binary.
//
// The bytes are copied beside the live path: an interrupted process, a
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
async function publishVerifiedCopy(opts: {
  readonly environment: Environment;
  readonly stagedBinaryPath: string;
  readonly livePath: string;
  readonly expectedSha256: string | null;
  readonly digestSource: "release" | "staged";
  readonly logger: ILogger;
}): Promise<ReplaceResult> {
  const liveDir = dirname(opts.livePath);
  // Distinct from the `.download` staging file `resolveStagingPath` builds:
  // this one is per-attempt and is always removed, on success or failure.
  const publishPath = join(
    liveDir,
    `.${basename(opts.livePath)}.traycer-upgrade-${process.pid}-${randomUUID()}.tmp`,
  );
  try {
    const expectedPublishedSha256 =
      opts.expectedSha256 ??
      (await hashFileSha256(opts.stagedBinaryPath, null));
    await copyFile(opts.stagedBinaryPath, publishPath, constants.COPYFILE_EXCL);
    // The staged binary already carries the executable bit on POSIX, but
    // it is set on the staged path, not inherited by a fresh copy under
    // every umask - stamp it on the file that is actually published.
    if (process.platform !== "win32") {
      await chmod(publishPath, 0o755);
    }
    const actual = await hashFileSha256(publishPath, null);
    if (actual !== expectedPublishedSha256) {
      opts.logger.error(
        "CLI upgrade copy hash mismatch",
        {
          environment: opts.environment,
          digestSource: opts.digestSource,
        },
        null,
      );
      await safeUnlink(publishPath, opts.environment, opts.logger);
      throw cliError({
        code: CLI_ERROR_CODES.CLI_UPGRADE_REPLACE_FAILED,
        message:
          `cli upgrade: copy hash mismatch (expected ${expectedPublishedSha256}, got ${actual}); ` +
          `the live binary at ${opts.livePath} was left untouched`,
        details: {
          livePath: opts.livePath,
          stagedBinaryPath: opts.stagedBinaryPath,
          publishPath,
          expectedSha256: expectedPublishedSha256,
          actualSha256: actual,
          digestSource: opts.digestSource,
        },
        exitCode: 1,
      });
    }
    await flushFile(publishPath);
  } catch (prepareErr) {
    if (prepareErr instanceof CliError) throw prepareErr;
    await safeUnlink(publishPath, opts.environment, opts.logger);
    const prepareCode = errnoCodeOf(prepareErr);
    opts.logger.error(
      "CLI upgrade copy failed",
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
    await flushRename(liveDir);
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
        strategy: "verified-copy",
      });
      return {
        status: "locked",
        errorMessage:
          publishErr instanceof Error ? publishErr.message : String(publishErr),
      };
    }
    opts.logger.error(
      "CLI upgrade verified copy publication failed",
      {
        environment: opts.environment,
        errorCode: publishCode ?? "unknown",
      },
      errorFromUnknown(publishErr),
    );
    throw cliError({
      code: CLI_ERROR_CODES.CLI_UPGRADE_REPLACE_FAILED,
      message:
        `cli upgrade: could not publish the verified CLI copy: ${publishErr instanceof Error ? publishErr.message : String(publishErr)}; ` +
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
    strategy: "verified-copy",
  });
  return { status: "replaced", errorMessage: null };
}

// Where the download lands, guaranteed NOT to be the live binary.
//
// `downloadToFile` treats its destination as a RESUMABLE PARTIAL: it
// reads the existing size to resume from, and discards or truncates it
// on a restart. Pointed at the live executable that is not a download,
// it is destruction - resuming "from" a working CLI's bytes yields a
// corrupt file, and a restart deletes it outright, before any digest is
// ever checked.
//
// The old name (`traycer-<version>-<platform>`) could collide: it is
// exactly the shape a re-anchored manual install may already have, and
// `cli re-anchor` records the version it is told rather than the one in
// the filename, so `manifest.version != targetVersion` while
// `basename(binaryPath) == <staging template>` is reachable. The leading
// dot plus the explicit alias check below take the collision from
// "unlikely" to "not reachable by naming", within the limit stated on
// `pathsMayAlias`.
function resolveStagingPath(opts: {
  readonly installDir: string;
  readonly targetVersion: string;
  readonly platformKey: string;
  readonly livePath: string;
}): string {
  const candidate = join(
    opts.installDir,
    `.traycer-upgrade-${opts.targetVersion}-${opts.platformKey}.download${binaryExtension()}`,
  );
  // Deterministic on purpose - a retry reuses one staging file instead of
  // littering the install directory. `.staged` only ever applies to a
  // live path pathological enough to be named like the staging file, and
  // cannot itself collide, since one path cannot equal both spellings.
  //
  // NOTE for anyone asserting on this directory's contents: two unrelated
  // temp families live here and both carry `.traycer-upgrade-`. THIS one
  // ends in `.download` and is deliberately LEFT BEHIND after a failure
  // so the next attempt reuses it. The other ends in `.tmp` (see
  // `publishAcrossFilesystems`) and is always cleaned up. Match on the
  // suffix, never on the shared prefix.
  return pathsMayAlias(candidate, opts.livePath)
    ? `${candidate}.staged`
    : candidate;
}

// Whether two paths might name the SAME file, for the purpose of refusing
// to stage onto the live binary.
//
// A plain string comparison is not enough: Windows filesystems are
// case-insensitive (and macOS is by default), so a re-anchored live
// binary differing from the staging name only in letter case IS that
// file, while `===` says otherwise - and the cost of getting it wrong is
// `downloadToFile` resuming from or truncating the working CLI. Either an
// exact or a case-folded match counts as an alias: a needless `.staged`
// suffix on a case-sensitive filesystem is harmless, a missed alias is
// not.
//
// LIMIT, stated rather than implied: this catches naming and casing, NOT
// every filesystem alias. Symlinks, hardlinks and Windows 8.3 short names
// can still make two spellings the same file and are not detected here.
function pathsMayAlias(a: string, b: string): boolean {
  const ra = resolve(a);
  const rb = resolve(b);
  return ra === rb || ra.toLowerCase() === rb.toLowerCase();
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

type StagedCliProbe = {
  readonly version: string | null;
  readonly sha256: string;
};

async function probeStagedCliVersion(
  stagedPath: string,
  authenticatedSha256: string | null,
): Promise<StagedCliProbe> {
  if (!isAbsolute(stagedPath))
    throw new Error("The staged CLI path must be absolute.");
  // Older packaged entrypoints recognize the installed name only.
  try {
    const probeDir = await mkdtemp(
      join(dirname(stagedPath), ".traycer-cli-probe-"),
    );
    try {
      const executable = join(probeDir, `traycer${binaryExtension()}`);
      await copyFile(stagedPath, executable, constants.COPYFILE_FICLONE);
      const sha256 = await hashFileSha256(executable, null);
      if (authenticatedSha256 !== null && sha256 !== authenticatedSha256) {
        throw unverifiedWindowsCliPublication();
      }
      const version = await readCliBinaryVersion(executable);
      return { version, sha256 };
    } finally {
      await rm(probeDir, { recursive: true, force: true }).catch(() => {});
    }
  } catch {
    // Publishing may still work from a read-only or nearly full staging
    // volume. Try the original name and keep the same digest check.
    const sha256 = await hashFileSha256(stagedPath, null);
    if (authenticatedSha256 !== null) {
      if (sha256 !== authenticatedSha256)
        throw unverifiedWindowsCliPublication();
      return { version: null, sha256 };
    }
    const version = await readCliBinaryVersion(stagedPath);
    return { version, sha256 };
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
  windowsCandidate: WindowsCliCandidate,
  logger: ILogger,
): Promise<void> {
  try {
    const staged = await stageWellKnownCliBinary({
      environment,
      binaryPath: livePath,
      windowsCandidate,
    });
    if (staged.staged !== "failed") return;
    logger.warn("CLI upgrade well-known slot refresh failed", {
      environment,
      errorName: staged.errorName,
      errorMessage: staged.errorMessage,
    });
  } catch (error) {
    logger.warn("CLI upgrade well-known slot refresh refused", {
      environment,
      errorMessage: errorFromUnknown(error).message,
    });
  }
}

async function directoryWritable(dirPath: string): Promise<boolean> {
  const probe = join(
    dirPath,
    `.traycer-upgrade-probe-${process.pid}-${randomUUID()}`,
  );
  try {
    await writeFile(probe, "", { flag: "wx" });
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
  return (await pendingUpgradeStageState(opts)) === "ready";
}

export async function pendingUpgradeStageState(opts: {
  readonly stagedBinaryPath: string;
}): Promise<"ready" | "missing" | "unavailable"> {
  try {
    const s = await stat(opts.stagedBinaryPath);
    return s.isFile() && s.size > 0 ? "ready" : "unavailable";
  } catch (error) {
    return isErrnoException(error) && error.code === "ENOENT"
      ? "missing"
      : "unavailable";
  }
}

interface PendingCliHandoff {
  readonly stagedBinaryPath: string;
  readonly sha256: string | null;
  readonly windowsEvidence: CliPendingUpgrade["windowsEvidence"];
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
      readonly handoff: PendingCliHandoff | null;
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
// The host restart and detached finalize commands both hold the CLI lock
// across this operation, including the snapshot, publish and manifest write.
//
// This is intentionally idempotent and tolerant of "nothing to do"
// states: callers can invoke it on every restart without checking
// readiness first, and Doctor uses the same function to surface the
// "still locked" diagnostic without re-running the upgrade download.
export async function finalizePendingCliUpgrade(opts: {
  readonly environment: Environment;
  readonly platform?: NodeJS.Platform;
  readonly legacyDetached?: boolean;
  readonly expectedStagedPath?: string;
  readonly expectedStagedSha256?: string;
  readonly onPending?: (pending: CliPendingUpgrade) => void;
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
  opts.onPending?.(pending);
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
  const declaredVersion =
    (opts.platform ?? process.platform) === "win32"
      ? await readAuthenticatedWindowsCliVersion(manifest.binaryPath)
      : await readCliBinaryVersion(manifest.binaryPath);
  const installedVersion = versionForDowngradeCheck(
    declaredVersion,
    manifest.version,
  );
  if (
    wouldDowngradeCli({
      installedVersion,
      candidateVersion: pending.version,
    }) &&
    !pending.allowDowngrade
  ) {
    logger.info("CLI pending upgrade is below the installed version", {
      environment: opts.environment,
      currentVersion: installedVersion,
      pendingVersion: pending.version,
    });
    return {
      status: "installed-newer",
      stagedVersion: pending.version,
      installedVersion,
      stagedBinaryPath: pending.stagedBinaryPath,
      livePath: manifest.binaryPath,
    };
  }

  // A publication failure must not escape as an exception - see the
  // `publish-failed` variant for why the restart path cannot survive one.
  let swap: ReplaceResult & { readonly handoff: PendingCliHandoff | null };
  try {
    if (
      opts.expectedStagedPath !== undefined &&
      (opts.expectedStagedPath !== pending.stagedBinaryPath ||
        (opts.legacyDetached === true) !==
          (pending.windowsEvidence === undefined))
    ) {
      throw unverifiedWindowsCliPublication();
    }
    swap = await tryReplaceLiveBinary({
      environment: opts.environment,
      platform: opts.platform ?? process.platform,
      candidate: {
        kind: "pending",
        version: pending.version,
        evidence: pending.windowsEvidence,
      },
      stagedBinaryPath: pending.stagedBinaryPath,
      livePath: manifest.binaryPath,
      legacyDetached: opts.legacyDetached,
      expectedStagedSha256: opts.expectedStagedSha256,
      logger,
    });
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    logger.error(
      "CLI pending upgrade publication failed",
      {
        environment: opts.environment,
        currentVersion: installedVersion,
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
      currentVersion: installedVersion,
      pendingVersion: pending.version,
    });
    return {
      status: "still-locked",
      handoff: swap.handoff,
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
        previousVersion: installedVersion,
        version: pending.version,
        livePath: manifest.binaryPath,
      },
      errorFromUnknown(err),
    );
    try {
      // The swap has committed and this exact pending record still needs
      // recovery. Publish before handing the service back or waiting for
      // the detached coordinator's readiness receipt.
      await publishLegacySwapRecovery({
        environment: opts.environment,
        livePath: manifest.binaryPath,
        pending,
        errorMessage,
      });
    } catch (cause) {
      logger.warn("CLI upgrade recovery receipt could not be saved", {
        environment: opts.environment,
        errorMessage: errorFromUnknown(cause).message,
      });
    }
    return {
      status: "manifest-update-failed",
      previousVersion: installedVersion,
      version: pending.version,
      stagedBinaryPath: pending.stagedBinaryPath,
      livePath: manifest.binaryPath,
      errorMessage,
    };
  }
  logger.info("CLI pending upgrade finalized", {
    environment: opts.environment,
    previousVersion: installedVersion,
    version: pending.version,
  });
  return {
    status: "finalised",
    previousVersion: installedVersion,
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
