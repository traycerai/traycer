import {
  missingRuntimeFile,
  requiredRuntimeFiles,
  type RuntimeFiles,
} from "./runtime-files";
import {
  verifyBundledHostArchive,
  type BundledHostDescriptor,
} from "./bundled-descriptor";
import { randomUUID } from "node:crypto";
import { access, mkdir, readFile, rm, stat } from "node:fs/promises";
import type { Stats } from "node:fs";
import { arch as osArch, platform as osPlatform } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import {
  type HostInstallArch,
  type HostInstallPlatform,
  type HostInstallRecord,
  type HostInstallSource,
  readHostInstallRecord,
  writeHostInstallRecordAt,
} from "../manifest/host-install";
import {
  createDefaultRegistryClient,
  currentHostPlatformKey,
  releaseDownloadSlot,
  releaseDownloadSlotOwnership,
  type HostPlatformAsset,
  type HostVersionEntry,
  type RegistryClient,
} from "../registry";
import type { ProgressInfo } from "../runner/output";
import type { Environment } from "../runner/environment";
import { CLI_ERROR_CODES, CliError, cliError } from "../runner/errors";
import { createCliLogger, errorFromUnknown, type ILogger } from "../logger";
import { createOwnedTempDir } from "../store/owned-temp";
import { hostHomeDir, hostInstallDir, ensureHostHomeDir } from "../store/paths";
import {
  describeDiskFull,
  hostPackageRoomBytes,
  isDiskFullError,
  requireDiskRoom,
} from "../store/disk-room";
import {
  damagedProgramError,
  extractHostSource,
  isCompressedArchive,
  resolveHostExecutable,
} from "./extract";
import { preserveLegacyProviders } from "./legacy-providers";
import { createExtractHeartbeat } from "./extract-heartbeat";
import {
  flushDirectory,
  flushFile,
  flushRename,
  flushTree,
} from "./flush-tree";
import { hashFileSha256 } from "./sha256";
import { refuseOlderHostWhileDataMoved } from "./moved-data-root-guard";
import type { HostStartAdoptionPublisher } from "../host/host-start-adoption";
import type { HostStoreFormats } from "@traycer/protocol/host/store-formats";
import {
  readExtractedRuntimeVersion,
  readExtractedStoreFormats,
} from "./version-sidecar";
import {
  assertTeamCustodyFloor,
  isStoreFormatFloorRefusal,
} from "../host/team-custody-floor";
import {
  assertStoreFormatFloorAfterStop,
  type StoreFloorProvenance,
  type StoreFloorTargetIdentity,
  assertStoreFormatFloorAtCommit,
  commitFloorTargetVersion,
  floorTargetStamp,
  installedFloorVersion,
  installedProvenanceOf,
  isSameArchive,
  stagedOrEvidencedStoreFormats,
  storeFloorTargetIdentity,
  type StoreFormatFloorEvidence,
  type TargetRegistryEntry,
} from "../host/store-format-floor";
import {
  observeLocalArchiveInstallQuiescence,
  observeSwapQuiescence,
} from "../host/swap-quiescence";
import {
  resolveChatStoreSurveyRoots,
  type ChatStoreSurveyRoots,
} from "../host/chat-store-survey-roots";
import {
  invalidateAsideDir,
  legacyMutationVerifier,
  listAsideDirsNewestFirst,
  sweepDeadAsideDirs,
} from "./aside-dirs";
import { isRetryableRenameCode, renameWithRetryPlan } from "./rename-retry";
import {
  assertAbsentWindowsInstallTarget,
  assertFreshWindowsInstallSlot,
} from "./fresh-windows-slot";
import {
  reconcileHostStage,
  reconcileHostStageWithAttempt,
} from "./stage-reconcile";

// Verify before replacing. Check registry downloads against their checksum
// and signature, verify bundled archives, and hash unsigned local files.
// Extract on the same volume and resolve the executable. Write `install.json`
// inside the staged tree before renaming it so bytes and record land together.
//
// If swap-stage fails, the previous install is untouched. If swap
// succeeds but the new host never reaches readiness, the new host
// stays installed (no rollback cache); Doctor surfaces the
// non-readiness so the operator can `host doctor` / `host install
// --from <known-good>`.
//
// Concurrency: callers must wrap this with `withCliLock` - see
// `commands/host-install.ts`.

export type InstallSourceArg =
  | { readonly kind: "registry"; readonly versionRequest: string }
  | { readonly kind: "local-file"; readonly path: string }
  | {
      readonly kind: "bundled";
      readonly path: string;
      readonly descriptor: BundledHostDescriptor;
    };

// Lifecycle hooks the installer fires around the atomic swap. Both
// hooks run while the per-environment CLI lock is still held, so callers
// can safely touch the OS service state without racing other CLI
// invocations.
//
//   - `beforeSwap` runs after staging+verify+extract succeed and the
//     host executable is resolved, but BEFORE the install dir is
//     replaced. Use this to stop the OS service so any executable /
//     file locks (Windows in particular) are released before the
//     rename. If `beforeSwap` throws, the existing install is left
//     untouched; verify-before-replace ordering is preserved.
//
//   - `beforeSwapCommit` runs after `beforeSwap`'s cooperative stop
//     SUCCEEDED and before `atomicSwap` touches the install dir. It is
//     the "the host is down and the bytes are about to move" barrier: a
//     stop that denied (a busy host) throws out of `beforeSwap` and this
//     never runs, so nothing here can announce work the stop refused.
//     Distinct from `beforeSwap`, which performs the stop, and from
//     `ApplyHostOptions.onWillCommitStaged`, which fires BEFORE the
//     lifecycle exists at all.
//
//   - `afterSwap` runs after the install dir has been replaced and
//     the install record has been written, and BEFORE the service is
//     asked to come back up - the swap/relaunch barrier. Use this to
//     start / restart the OS service. Per the Tech Plan, a failure here
//     does NOT trigger rollback - the new host stays installed and the
//     caller is expected to surface the failure (Doctor flags the
//     non-readiness). The hook should therefore swallow start errors
//     internally if it wants the install to report success; throwing
//     propagates the error to `installHost`'s caller.
//
//   - `swapLockRecovery` is the Windows-only escalation seam for the swap
//     renames themselves. `beforeSwap`'s service stop kills every host
//     process the slot scan can SEE (exe path / command line under the
//     install dir), but a process merely holding a handle inside it - an
//     orphaned child with its CWD there, an AV scanner - is invisible to
//     that scan and fails the rename with EBUSY. `killLingeringProcesses`
//     re-runs the kill between rename attempts; `describeLockHolders` runs
//     after the retries are exhausted so the error can name the processes
//     still matching the slot instead of a bare EBUSY. `null` on platforms
//     whose renames don't contend with open handles (POSIX) and for
//     callers that manage the OS service themselves.
export interface InstallHostLifecycle {
  readonly bytesOnly?: true;
  /**
   * A cooperative Mac stop promises a restart. Check the data format before
   * making that promise as well as after the host has stopped.
   */
  readonly macRestartAroundSwap?: true;
  readonly beforeSwap: () => Promise<void>;
  /** May veto placement after the stop and final floor check. */
  readonly confirmSwap?: () => Promise<void>;
  readonly beforeSwapCommit: () => Promise<void>;
  readonly afterSwap: () => Promise<void>;
  /**
   * Undo `beforeSwap`'s stop when the swap is abandoned after it.
   *
   * After a final swap refusal the host is down and nothing has been
   * replaced. An install that declines owes the machine the host it had.
   * Deliberately NOT `afterSwap`, which is
   * the post-swap relaunch and does things that are wrong when no swap
   * happened - it announces the caller's swap barrier, retires a competing
   * registration, and records a `postSwapAction`.
   *
   * A lifecycle that stopped nothing must no-op. Only the implementation knows
   * whether it stopped, which is why this is its decision and not the caller's.
   */
  readonly restartAfterAbortedSwap: () => Promise<void>;
  readonly swapLockRecovery: SwapLockRecovery | null;
  /**
   * The contender facade supplies its live-capability verifier immediately
   * before this lifecycle is used. Lifecycle implementations call it at
   * their own raw service actuators, not merely at the surrounding swap.
   */
  readonly setMutationVerifier?: (
    verifyMutationCapability: () => Promise<void>,
  ) => void;
  /**
   * A contender-aware caller publishes this immediately before lifecycle
   * code asks an OS manager to launch `host start`. It avoids the parent
   * attempt holder and its service-launched supervisor reacquiring each
   * other’s non-reentrant lock.
   */
  readonly setHostStartAdoptionPublisher?: (
    publishHostStartAdoption: HostStartAdoptionPublisher,
  ) => void;
}

// The two lifecycle barriers a caller that owns an update ATTEMPT needs to
// observe, expressed as plain callbacks so a caller reaches them without
// building its own `InstallHostLifecycle` (which would mean duplicating the
// service stop, the Windows swap-lock recovery, the capability verifier and
// the host-start adoption publisher). Both production lifecycle builders -
// `createServiceInstallLifecycle` and `createBytesOnlyInstallLifecycle` -
// take one of these and call it at the barrier the same-named lifecycle
// member marks:
//
//   - `beforeSwapCommit` - the stop succeeded, the swap has not started.
//   - `afterSwap` - the swap committed, the relaunch has not started. The
//     service lifecycle runs it at the TOP of its own `afterSwap`, before
//     any kickstart/register, so the caller's write always precedes the
//     start request - on EVERY prior-state branch, `externally-managed`
//     included. That branch does not re-register the Desktop-owned label
//     (SMAppService owns it), but on darwin it does kickstart it: a forced
//     recycle when the pre-swap stop resolved, a plain start when the stop
//     degraded. So a caller writing "restarting" from here is naming a
//     CLI-requested relaunch in the ordinary case, and Desktop's next
//     register cycle only when that kickstart itself fails.
//
// Passing the callbacks is deliberately REQUIRED rather than optional: an
// omitted barrier is indistinguishable from a caller that meant to observe
// it, and `NO_INSTALL_PHASE_HOOKS` names the no-op choice out loud.
export interface InstallPhaseHooks {
  readonly beforeSwapCommit: () => Promise<void>;
  readonly afterSwap: () => Promise<void>;
}

// The explicit "this caller observes no phase barriers" value. Every caller
// that is not driving an attempt record passes this.
//
// It lives HERE rather than beside the two lifecycle builders in
// `service/install-lifecycle.ts` on purpose: `installer/__tests__/
// apply.test.ts` replaces that whole module with a `vi.mock` factory, so a
// constant exported from there reads as `undefined` in exactly the suite
// that has to pass the no-op hooks. Do not "tidy" it back.
export const NO_INSTALL_PHASE_HOOKS: InstallPhaseHooks = {
  beforeSwapCommit: async (): Promise<void> => {},
  afterSwap: async (): Promise<void> => {},
};

// A process the platform's slot scan still associates with the install
// after the swap rename kept failing - the diagnostic payload for the
// EBUSY error. `name`/`executablePath` are null when the scan could not
// read them (access-denied on another user's process, for instance).
export interface SwapLockHolderProcess {
  readonly pid: number;
  readonly name: string | null;
  readonly executablePath: string | null;
}

export interface SwapLockRecovery {
  readonly killLingeringProcesses: () => Promise<void>;
  readonly describeLockHolders: () => Promise<readonly SwapLockHolderProcess[]>;
}

export interface InstallHostOptions {
  readonly environment: Environment;
  readonly source: InstallSourceArg;
  readonly onProgress: (info: ProgressInfo) => void;
  // Pass `null` to skip lifecycle integration (e.g. tests or callers
  // that manage the OS service themselves).
  readonly lifecycle: InstallHostLifecycle | null;
  // The version string to record for a local-file install, overriding the
  // basename+timestamp `deriveLocalVersion` default. The bundled-host
  // callers (`host ensure`, auto-bootstrap) pass this build's
  // `config.version` so the install record carries a stable per-build
  // identity that the freshness check can compare. `null` keeps the derived
  // default (registry installs ignore it - they record the registry version).
  readonly recordVersionOverride: string | null;
  /** See `CommitInstallFromSourceOptions.storeFormatFloor`. Passed straight through. */
  readonly storeFormatFloor: StoreFormatFloorEvidence;
}

export interface InstallHostResult {
  readonly record: HostInstallRecord;
  readonly previous: HostInstallRecord | null;
}

// Convenience wrapper for callers that don't need the lock-scope split
// below (tests only) - stages and commits back-to-back with no gap
// between the two phases. `commands/host-install.ts` and `host/
// provision.ts` (ensure's install branch) call `stageHostInstallSource` /
// `commitHostInstallSource` directly instead, so only the commit phase
// runs under `cli-lock` (Tech Plan, "Lock-scope restructure").
export async function installHost(
  opts: InstallHostOptions,
): Promise<InstallHostResult> {
  const logger = createCliLogger(opts.environment);
  logger.info("Host install started", {
    environment: opts.environment,
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    sourceKind: opts.source.kind,
    versionRequest:
      opts.source.kind === "registry"
        ? opts.source.versionRequest
        : "local-file",
    lifecycleEnabled: opts.lifecycle !== null,
    recordVersionOverride: opts.recordVersionOverride !== null,
  });

  const staged = await stageHostInstallSource({
    environment: opts.environment,
    source: opts.source,
    onProgress: opts.onProgress,
    recordVersionOverride: opts.recordVersionOverride,
    verifyMutationCapability: legacyMutationVerifier,
    // This test wrapper advances no attempt and records no version hold.
    beforeExtract: async () => {},
  });
  const { record, previous } = await commitHostInstallSource({
    freshWindowsSlot: false,
    environment: opts.environment,
    staged,
    onProgress: opts.onProgress,
    lifecycle: opts.lifecycle,
    verifyMutationCapability: legacyMutationVerifier,
    onWillSwap: null,
    storeFormatFloor: opts.storeFormatFloor,
    onSwapCommitted: null,
  });
  logger.info("Host install completed", {
    environment: opts.environment,
    version: record.version,
    previousVersion: previous?.version ?? null,
  });
  return { record, previous };
}

export interface StagedHostInstallSource {
  /** A repair reserves its replacement ID before downloading. */
  readonly repairInstallId?: string;
  readonly stagingDir: string;
  readonly archivePath: string;
  readonly archiveIsTemporary: boolean;
  // Absolute path, INSIDE `stagingDir`, to the resolved host executable.
  readonly executablePath: string;
  readonly executableSha256: string;
  readonly version: string;
  readonly runtimeVersion: string | null;
  // A signed bundle and a download have the same record provenance.
  readonly acquiredFromLocalSource: boolean;
  readonly source: HostInstallSource;
  readonly archiveSha256: string | null;
  readonly signatureVerifiedAt: string;
  readonly signatureKeyId: string;
  readonly sizeBytes: number;
  // The manifest entry these bytes were resolved through and verified against;
  // `null` for a local source. Read under the registry client's retry budget,
  // so the commit tail has an answer when the early gate's lookup had none.
  readonly targetRegistryEntry: TargetRegistryEntry | null;
}

// Phase 1 (Tech Plan, "Lock-scope restructure"): download/verify/extract
// OUTSIDE the `cli-lock`, into an owner-tokened temp dir under the host
// staging root (`store/owned-temp.ts`) so a concurrent command's owned-
// temp sweep spares it for the duration of a potentially-long download.
// Callers commit the result under the lock via `commitHostInstallSource`,
// or discard it via `discardStagedHostInstallSource` if they decide not
// to commit (e.g. `host install --if-idle` found the host busy).
export async function stageHostInstallSource(
  opts: StageOptions,
): Promise<StagedHostInstallSource> {
  const logger = createCliLogger(opts.environment);
  await opts.verifyMutationCapability();
  const plan: StagePlan =
    opts.source.kind !== "registry"
      ? opts.source
      : {
          kind: "registry",
          resolved: await resolveRegistryAsset({
            environment: opts.environment,
            versionRequest: opts.source.versionRequest,
            onProgress: opts.onProgress,
          }),
        };
  if (plan.kind !== "local-file") {
    // Every registry install (`host install`, `host ensure`, the `host
    // update` downgrade arm) stages here, a fresh one included: with nothing
    // installed only the supported-host floor applies.
    const installed = await readHostInstallRecord(opts.environment);
    refuseOlderHostWhileDataMoved({
      command: "host install",
      environment: opts.environment,
      installedVersion:
        installed === null ? null : installedFloorVersion(installed),
      targetVersion:
        plan.kind === "bundled"
          ? plan.descriptor.version
          : plan.resolved.entry.version,
    });
  }
  await ensureHostHomeDir(opts.environment);
  await opts.verifyMutationCapability();
  const owned = await createOwnedTempDir(opts.environment, "install-");
  const stagingDir = owned.path;

  let staging: StageResult;
  try {
    staging =
      plan.kind === "local-file"
        ? await stageLocalFile({
            environment: opts.environment,
            sourcePath: plan.path,
            stagingDir,
            onProgress: opts.onProgress,
            recordVersion: opts.recordVersionOverride,
          })
        : plan.kind === "bundled"
          ? await stageBundled(plan, stagingDir)
          : await stageRegistry({
              environment: opts.environment,
              resolved: plan.resolved,
              stagingDir,
              onProgress: opts.onProgress,
            });
  } catch (cause) {
    await rm(stagingDir, { recursive: true, force: true });
    throw cause;
  }
  logger.info("Host install staging completed", {
    environment: opts.environment,
    sourceKind: opts.source.kind,
    version: staging.version,
    archiveIsTemporary: staging.archiveIsTemporary,
    sizeBytes: staging.sizeBytes,
    hasArchiveSha256: staging.archiveSha256 !== null,
  });

  try {
    await opts.verifyMutationCapability();
    const { executablePath, executableSha256, runtimeVersion } =
      await stageVerifiedSource({
        environment: opts.environment,
        archivePath: staging.archivePath,
        targetDir: staging.stagingDir,
        version: staging.version,
        extractMessage: `extracting host archive into ${staging.stagingDir}`,
        onProgress: opts.onProgress,
        beforeExtract: opts.beforeExtract,
      });
    if (plan.kind === "bundled" && runtimeVersion !== plan.descriptor.version) {
      throw cliError({
        code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
        message:
          "bundled host: extracted runtime version does not match the signed descriptor",
        details: { expected: plan.descriptor.version, runtimeVersion },
        exitCode: 1,
      });
    }
    logger.info("Host install archive extracted", {
      environment: opts.environment,
      version: staging.version,
    });
    logger.debug("Host install executable resolved", {
      environment: opts.environment,
      version: staging.version,
    });

    return {
      stagingDir: staging.stagingDir,
      archivePath: staging.archivePath,
      archiveIsTemporary: staging.archiveIsTemporary,
      executablePath,
      executableSha256,
      version: staging.version,
      runtimeVersion,
      acquiredFromLocalSource: plan.kind !== "registry",
      source: staging.recordSource,
      archiveSha256: staging.archiveSha256,
      signatureVerifiedAt: staging.signatureVerifiedAt,
      signatureKeyId: staging.signatureKeyId,
      sizeBytes: staging.sizeBytes,
      targetRegistryEntry:
        plan.kind === "registry"
          ? { storeFormats: plan.resolved.entry.storeFormats }
          : plan.kind === "bundled"
            ? { storeFormats: plan.descriptor.storeFormats }
            : null,
    };
  } catch (err) {
    const diskFull = isDiskFullError(err);
    // The owner-tokened temp (and its archive, if separate) is
    // exclusively ours until committed - a thrown extract/resolve must
    // not leak it. Mirrors `discardStagedHostInstallSource`'s cleanup
    // for the "staged but never committed" case. The archive itself is
    // NOT consumed: extraction is exactly what failed, so a retry needs
    // these same verified bytes. Only a full disk gives it up, because the
    // archive takes up room the retry needs first.
    await cleanupStagingArtifacts(
      {
        environment: opts.environment,
        archivePath: staging.archivePath,
        archiveIsTemporary: staging.archiveIsTemporary,
        stagingDir: staging.stagingDir,
        swapped: false,
        archiveConsumed: diskFull,
        verifyMutationCapability: opts.verifyMutationCapability,
      },
      logger,
    );
    // After the cleanup, so that the refusal names what a new try lacks and
    // not also what the failed one had taken up.
    throw await describeDiskFull(
      err,
      hostHomeDir(opts.environment),
      hostPackageRoomBytes(
        staging.sizeBytes,
        staging.archiveIsTemporary ? 0 : staging.sizeBytes,
      ),
    );
  }
}

export interface StageVerifiedSourceOptions {
  readonly environment: Environment;
  // A downloaded archive that has ALREADY passed sha256 and minisign - the
  // whole chain lives inside the registry client's `downloadAndVerify`
  // (registry/fetch-resource.ts's size cap + digest, registry/client.ts's
  // signature), or, for a local-file install, the caller's own hash.
  readonly archivePath: string;
  readonly targetDir: string;
  readonly version: string;
  // The two staging paths word their `extract` progress differently and
  // their consumers render it verbatim, so the message is the caller's.
  readonly extractMessage: string;
  readonly onProgress: (info: ProgressInfo) => void;
  /**
   * Awaited once, after the verified bytes are on disk and before the first
   * entry is extracted. The single barrier between "the transfer is done and
   * proven" and "the tree is being built", shared by BOTH staging paths -
   * `downloadAndStageHost`'s background stage and `stageHostInstallSource`'s
   * private install/downgrade source - so a caller driving an update attempt
   * marks the phase once and reaches it whichever path ran.
   *
   * A throw here aborts staging with the archive untouched: the caller's
   * `catch` scrubs the staging tree and keeps the verified bytes for a retry.
   * Callers with no attempt to advance pass a no-op.
   */
  readonly beforeExtract: () => Promise<void>;
}

export interface StageVerifiedSourceResult {
  // Absolute path, INSIDE `targetDir`, to the resolved host executable.
  readonly executablePath: string;
  // The archive's own checksum of it, which the file on the disk was found to
  // have. Only a source that is no archive leaves the file to speak for itself.
  readonly executableSha256: string;
  // The archive's own build stamp - the same value the running host will
  // publish in pid.json. The sidecar sits beside the executable (the build
  // emits it into the runtime dir root), so the read is anchored there
  // rather than guessing the archive's top-level layout. Recorded alongside
  // (never instead of) the caller-derived `version` so the record describes
  // the bytes it actually installed even when the installing CLI is an older
  // build (see HostInstallRecord.runtimeVersion).
  readonly runtimeVersion: string | null;
}

// Verified archive -> extracted tree with a resolved executable. The step
// both staging paths perform identically; factored out so the barrier
// between them cannot drift (Plan D3). Deliberately narrow: it neither
// downloads (the verification chain stays where it is, one call above each
// caller) nor creates the target directory (the two paths own their temps at
// different points in their own cleanup scopes).
export async function stageVerifiedSource(
  opts: StageVerifiedSourceOptions,
): Promise<StageVerifiedSourceResult> {
  await opts.beforeExtract();
  if (isCompressedArchive(opts.archivePath)) {
    const { size } = await stat(opts.archivePath);
    await requireDiskRoom(opts.targetDir, hostPackageRoomBytes(size, size));
  }
  opts.onProgress({
    stage: "extract",
    message: opts.extractMessage,
    percent: null,
    bytes: null,
    totalBytes: null,
    workUnits: null,
  });
  const archivedSha256 = await extractHostSource({
    source: opts.archivePath,
    targetDir: opts.targetDir,
    onEntry: createExtractHeartbeat({
      environment: opts.environment,
      archivePath: opts.archivePath,
      version: opts.version,
      onProgress: opts.onProgress,
    }),
  });
  const executablePath = await resolveHostExecutable(
    opts.targetDir,
    osPlatform(),
  );
  const executableSha256 = await hashFileSha256(executablePath, null);
  if (
    archivedSha256 !== null &&
    archivedSha256.get(resolve(executablePath)) !== executableSha256
  ) {
    throw damagedProgramError(executablePath);
  }
  const runtimeVersion = await readExtractedRuntimeVersion(
    dirname(executablePath),
  );
  return { executablePath, executableSha256, runtimeVersion };
}

// Best-effort cleanup for a staged source the caller decided not to
// commit (e.g. `host install --if-idle` found the host busy immediately
// before the service stop - the Tech Plan requires the extracted temp
// scrubbed on that path). Never call this after `commitHostInstallSource`
// has run - it owns its own cleanup.
export async function discardStagedHostInstallSource(
  environment: Environment,
  staged: StagedHostInstallSource,
  verifyMutationCapability: () => Promise<void>,
): Promise<void> {
  const logger = createCliLogger(environment);
  await cleanupStagingArtifacts(
    {
      environment,
      archivePath: staged.archivePath,
      archiveIsTemporary: staged.archiveIsTemporary,
      stagingDir: staged.stagingDir,
      swapped: false,
      // Declining to commit is not consuming: `--if-idle` finding the host
      // busy is a retry-later, and that retry re-stages from the archive.
      archiveConsumed: false,
      verifyMutationCapability,
    },
    logger,
  );
}

export interface CommitHostInstallSourceOptions {
  readonly freshWindowsSlot: boolean;
  readonly environment: Environment;
  readonly staged: StagedHostInstallSource;
  readonly onProgress: (info: ProgressInfo) => void;
  readonly lifecycle: InstallHostLifecycle | null;
  /**
   * Invoked at each irreversible edge. Legacy/internal callers must pass
   * the explicitly named `legacyMutationVerifier`; an omitted or nullable
   * verifier would make an unguarded mutation indistinguishable from an
   * authority-checked one.
   */
  readonly verifyMutationCapability: () => Promise<void>;
  /** See `CommitInstallFromSourceOptions.onWillSwap`. */
  readonly onWillSwap: (() => void) | null;
  /** See `CommitInstallFromSourceOptions.storeFormatFloor`. Passed straight through. */
  readonly storeFormatFloor: StoreFormatFloorEvidence;
  /** See `CommitInstallFromSourceOptions.onSwapCommitted`. */
  readonly onSwapCommitted: HostInstallCommitObserver | null;
}

export interface CommitHostInstallSourceResult {
  readonly record: HostInstallRecord;
  readonly previous: HostInstallRecord | null;
  // The attested, committed canonical install-generation fingerprint -
  // read from the record this call itself just wrote, never a later disk
  // re-read (Tech Plan, "Attested generation in results"), matching
  // `applyHost`'s identical contract.
  readonly installGeneration: string;
}

// Phase 2: assumes the caller already holds `cli-lock` (matches
// `commitInstallFromSource`'s existing contract - see `applyHost` for the
// same "core assumes caller holds lock" pattern). Reconciles BEFORE the
// commit (mirrors `applyHost`'s own pre-reconcile call): if `install/` is
// missing (a prior crash left neither a canonical install nor a
// yet-reconciled aside), a swap over the gap would have nothing to roll back
// to when its own rename fails. Reconcile's step 1 (target-missing recovery)
// restores a missing `install/` from the newest valid `.old-*` FIRST, so
// `atomicSwap` moves it aside and can put it back. Then commits the pre-staged
// source tree and re-runs stage reconcile so an explicit install over a
// now-superseded `staged/` entry sweeps it (Tech Plan: "Install/ensure
// re-run reconcile after a successful commit").
export async function commitHostInstallSource(
  opts: CommitHostInstallSourceOptions,
): Promise<CommitHostInstallSourceResult> {
  const logger = createCliLogger(opts.environment);
  let swapped = false;
  try {
    const runtimeFiles = await requiredRuntimeFiles(
      opts.staged.executablePath,
      {
        platform: currentInstallPlatform(),
        arch: currentInstallArch(),
        version: opts.staged.version,
        runtimeVersion: opts.staged.runtimeVersion,
      },
    );
    if (opts.freshWindowsSlot) {
      await assertAbsentWindowsInstallTarget(opts.environment);
    } else {
      // Reconciliation can discard every earlier install when the current
      // executable matches, even if its runtime is missing files.
      await checkRuntime(runtimeFiles, opts.staged);
      await reconcileHostStageWithAttempt(
        opts.environment,
        opts.verifyMutationCapability,
        "newest-whole",
      );
    }
    const { record, previous } = await commitInstallFromSource({
      freshWindowsSlot: opts.freshWindowsSlot,
      environment: opts.environment,
      sourceDir: opts.staged.stagingDir,
      runtimeFiles,
      repairInstallId: opts.staged.repairInstallId,
      executablePath: opts.staged.executablePath,
      executableSha256: opts.staged.executableSha256,
      version: opts.staged.version,
      runtimeVersion: opts.staged.runtimeVersion,
      acquiredFromLocalSource: opts.staged.acquiredFromLocalSource,
      source: opts.staged.source,
      archiveSha256: opts.staged.archiveSha256,
      signatureVerifiedAt: opts.staged.signatureVerifiedAt,
      signatureKeyId: opts.staged.signatureKeyId,
      sizeBytes: opts.staged.sizeBytes,
      onProgress: opts.onProgress,
      lifecycle: opts.lifecycle,
      verifyMutationCapability: opts.verifyMutationCapability,
      onWillSwap: opts.onWillSwap,
      targetRegistryEntry: opts.staged.targetRegistryEntry,
      storeFormatFloor: opts.storeFormatFloor,
      onCommitted: () => {
        swapped = true;
      },
      onSwapCommitted: opts.onSwapCommitted,
    });

    if (!opts.freshWindowsSlot) {
      await reconcileHostStageWithAttempt(
        opts.environment,
        opts.verifyMutationCapability,
        "newest-whole",
      );
    }

    // Encode the committed record directly so the generation matches relaunch
    // admission and parked claims as identity fields change.
    const installGeneration = encodeInstallGeneration(record);

    logger.info("Host install commit completed", {
      environment: opts.environment,
      version: record.version,
      previousVersion: previous?.version ?? null,
    });
    return { record, previous, installGeneration };
  } finally {
    await cleanupStagingArtifacts(
      {
        environment: opts.environment,
        archivePath: opts.staged.archivePath,
        archiveIsTemporary: opts.staged.archiveIsTemporary,
        stagingDir: opts.staged.stagingDir,
        swapped,
        // The swap is the moment the archive's contents become the install,
        // so it is also the moment the archive stops being worth keeping. A
        // commit that threw before it leaves a retry to re-stage.
        archiveConsumed: swapped,
        verifyMutationCapability: opts.verifyMutationCapability,
      },
      logger,
    );
  }
}

// Shared by `stageHostInstallSource`'s own catch (a thrown
// extract/resolve), `discardStagedHostInstallSource` (caller decided not
// to commit), and `commitHostInstallSource` (its own finally). Best-effort
// sweep of the per-attempt staging archive (if any) - the staging
// *directory* moved into the install dir on a successful commit, so it's
// only cleaned up when `swapped` is false.
async function cleanupStagingArtifacts(
  opts: {
    readonly environment: Environment;
    readonly archivePath: string;
    readonly archiveIsTemporary: boolean;
    readonly stagingDir: string;
    readonly swapped: boolean;
    // Whether this install is finished with the archive. False on every
    // path that could still be retried - see the two release calls below.
    readonly archiveConsumed: boolean;
    readonly verifyMutationCapability: () => Promise<void>;
  },
  logger: ILogger,
): Promise<void> {
  if (opts.archiveIsTemporary) {
    // Neither branch may be a bare `rm`: a registry-downloaded archive
    // lives in the shared download cache and carries an ownership claim
    // that has to come off with it (registry/download-cache.ts).
    const release = opts.archiveConsumed
      ? // Installed, so the archive has done its job - drop it and the claim.
        releaseDownloadSlot
      : // Staging failed, or the caller chose not to commit. The bytes are
        // already sha256- and minisign-verified, and a retry re-runs
        // extraction against this same archive, so discarding them here
        // forces a fresh ~800MB transfer that cannot yield anything
        // different. Drop only the claim and let the next run resume it.
        releaseDownloadSlotOwnership;
    // The verifier gates the destructive edge but must not THROW out of this
    // cleanup: it runs from `finally` blocks, where a capability loss would
    // replace the primary commit error (or a success) and abort the steps
    // after it. Sequential await-then-actuate inside one catch keeps the
    // edge admitted-or-skipped while the primary outcome survives (and keeps
    // the verifier→actuator domination visible to the architecture scan).
    try {
      await opts.verifyMutationCapability();
      await release(opts.environment, opts.archivePath);
    } catch (err) {
      logger.warn("Host install failed to release temporary archive", {
        environment: opts.environment,
        archiveConsumed: opts.archiveConsumed,
        errorName: errorFromUnknown(err).name,
        errorMessage: errorFromUnknown(err).message,
      });
    }
  }
  if (!opts.swapped) {
    try {
      await opts.verifyMutationCapability();
      await rm(opts.stagingDir, { recursive: true, force: true });
    } catch (err) {
      logger.warn("Host install failed to remove staging directory", {
        environment: opts.environment,
        errorName: errorFromUnknown(err).name,
        errorMessage: errorFromUnknown(err).message,
      });
    }
  }
}

/**
 * A best-effort observer fired the instant the swap-in rename has placed the
 * new tree (and with it the new `install.json`) at `install/` - the commit
 * point. It runs INSIDE the swap, before everything that follows the rename
 * and can still reject with the new install already in place: the post-rename
 * provider carryover and aside invalidation (each revalidates mutation
 * authority and throws on its loss), {@link
 * CommitInstallFromSourceOptions.onCommitted}, and the post-swap lifecycle hook
 * (whose bookkeeping write may reject with the bytes nevertheless committed
 * and the host restarting, per the T6 contract). It receives the ACTUAL
 * committed record and the record it replaced, so a caller can record
 * install-instance-scoped state (e.g. the version hold, keyed on
 * `record.installId`) at the true successful-swap boundary, under the same
 * lock, without a pre-lock snapshot and without being lost to any later throw.
 * Its own rejection is swallowed by the committer and never aborts the commit
 * or masks a later failure.
 */
export type HostInstallCommitObserver = (info: {
  readonly record: HostInstallRecord;
  readonly previous: HostInstallRecord | null;
}) => Promise<void>;

export interface CommitInstallFromSourceOptions {
  /** Reuse the requirements captured before reconciliation through the last rename. */
  readonly runtimeFiles?: RuntimeFiles;
  readonly repairInstallId?: string;
  /** Apply alone owns a reusable stage. Invalidate it only for definite loss. */
  readonly onMissingRuntime?: () => Promise<void>;
  readonly freshWindowsSlot: boolean;
  readonly environment: Environment;
  // A pre-staged tree ready to become `install/` wholesale - either a
  // freshly extracted+verified staging dir (`installHost`'s own flow) or a
  // promoted `staged/` tree (`host apply`, ticket 2's B1). Consumed by the
  // commit rename; the caller owns pre/post cleanup around this call, not
  // this function.
  readonly sourceDir: string;
  // Absolute path, INSIDE `sourceDir`, to the resolved host executable.
  readonly executablePath: string;
  // The checksum it was staged with, or null for a stage whose record is older
  // than the field.
  readonly executableSha256: string | null;
  readonly version: string;
  readonly runtimeVersion: string | null;
  readonly acquiredFromLocalSource: boolean;
  readonly source: HostInstallSource;
  readonly archiveSha256: string | null;
  readonly signatureVerifiedAt: string;
  readonly signatureKeyId: string;
  readonly sizeBytes: number;
  readonly onProgress: (info: ProgressInfo) => void;
  readonly lifecycle: InstallHostLifecycle | null;
  // Invoked the instant the atomic rename into `install/` completes, before
  // `lifecycle.afterSwap()` runs - lets a caller that owns its own
  // source-dir cleanup (`installHost`'s finally block) distinguish "bytes
  // are committed, a later step failed" from "never swapped, the source dir
  // still needs cleanup", without re-deriving that boundary itself.
  readonly onCommitted: () => void;
  /**
   * Best-effort post-swap observer (see {@link HostInstallCommitObserver}).
   * `null` when the caller records nothing at the swap boundary (e.g. an apply,
   * which only ever moves forward and holds nothing).
   */
  readonly onSwapCommitted: HostInstallCommitObserver | null;
  /** See `CommitHostInstallSourceOptions.verifyMutationCapability`. */
  readonly verifyMutationCapability: () => Promise<void>;
  /**
   * Runs once the pre-swap mutation-capability check has passed and
   * immediately before the rename replaces `install/`: the point at which
   * this commit disturbs a host the lifecycle did not stop (a stopped or
   * unregistered service on POSIX, or no lifecycle at all). The `swap`
   * progress line precedes the check and says nothing about it. A stop
   * that happened first already reported the boundary
   * (`CreateServiceInstallLifecycleOptions.onWillStopHost`); a caller
   * tracking it treats the two as one edge. `null` when no caller is.
   */
  readonly onWillSwap: (() => void) | null;
  /**
   * The store-format floor's LAST fail-closed check, run here from the version
   * actually being committed and the record actually on disk.
   *
   * Its home is this function and not only the commands because this is the
   * single funnel every path that places host bytes goes through - `host
   * install`, `host ensure`'s provisioning core, every `host update` arm, and
   * `host apply`. The early gates each refuse before a byte is transferred,
   * which is where a refusal belongs; this one exists so that coverage is a
   * property of the code rather than of every caller having remembered.
   *
   * It sits BEFORE `lifecycle.beforeSwap()`, so a refusal here still leaves
   * the running host untouched. `beforeSwapCommit` would have been the wrong
   * hook by construction: its failure is captured and the swap proceeds.
   */
  readonly storeFormatFloor: StoreFormatFloorEvidence;
  /** See `StagedHostInstallSource.targetRegistryEntry`. */
  readonly targetRegistryEntry: TargetRegistryEntry | null;
}

export interface CommitInstallFromSourceResult {
  readonly record: HostInstallRecord;
  readonly previous: HostInstallRecord | null;
}

// Install and apply share the stop, swap and start sequence. Apply promotes
// the verified stage without extracting it again.
//
// `install.json` is materialized INSIDE `sourceDir` before the commit
// rename below - the record then moves atomically WITH the bytes in one
// rename, instead of a separate post-swap write that could land bytes with
// no record on a crash in between (the on-disk state the reconcile
// "orphan"/target-missing rules are built to heal either side of, never a
// bytes-with-no-record gap).
/** The operands both store-format checks in the commit tail share. */
interface CommitFloorOperands {
  /** From both records' `source.kind`: see `StoreFloorTargetIdentity`. */
  readonly targetIdentity: StoreFloorTargetIdentity;
  readonly surveyRoots: ChatStoreSurveyRoots;
  readonly targetVersion: string;
  readonly declaredStoreFormats: HostStoreFormats | null;
  readonly installedVersion: string | null;
  readonly installedStoreFormats: HostStoreFormats | null;
  readonly provenance: StoreFloorProvenance;
}

/**
 * Final swap admission and restoration on refusal. The store-format check
 * runs before the caller can retire an earlier update.
 *
 * The restart is the whole reason this is a function rather than a call. By
 * the time this runs the lifecycle has stopped the host, so a bare `throw`
 * would leave the user with no host at all - and the command they ran was an
 * INSTALL, which they are entitled to have change nothing when it declines.
 * The lifecycle decides whether there is anything to restart; a lifecycle that
 * never stopped anything no-ops.
 *
 * A restart that itself fails must not replace the refusal: the refusal is why
 * the user is here, and "could not restart" is a second, lesser fact that
 * belongs in the log beside it.
 */
async function confirmSwapAfterStopOrRestore(
  opts: CommitInstallFromSourceOptions,
  operands: CommitFloorOperands,
  logger: ILogger,
): Promise<void> {
  const observeQuiescence =
    opts.storeFormatFloor.site === "host install" &&
    opts.acquiredFromLocalSource &&
    opts.lifecycle?.bytesOnly === true &&
    operands.provenance.installed === null
      ? observeLocalArchiveInstallQuiescence
      : observeSwapQuiescence;
  try {
    // The probe is handed in LAZY and runs INSIDE this try. Lazy because the
    // check asks it only once applicability and formats have failed to settle
    // the move: with the host already stopped, a `launchctl print` that waits
    // out its timeout - or the bounded wait for the service manager to settle
    // - is host downtime an upgrade must not pay. Inside the try because the
    // probe shells out to the service manager - a spawn failure, a timeout, or
    // a revoked mutation capability can throw. Keep the probe inside the
    // try so a failure triggers a restart attempt when a lifecycle exists.
    await assertStoreFormatFloorAfterStop({
      environment: opts.environment,
      targetIdentity: operands.targetIdentity,
      surveyRoots: operands.surveyRoots,
      targetVersion: operands.targetVersion,
      declaredStoreFormats: operands.declaredStoreFormats,
      installedVersion: operands.installedVersion,
      installedStoreFormats: operands.installedStoreFormats,
      provenance: operands.provenance,
      // The same published formats the check above resolved, through the same
      // rule - the two must not disagree about which build is landing.
      publishedStoreFormats: stagedOrEvidencedStoreFormats(
        opts.targetRegistryEntry,
        opts.storeFormatFloor,
        operands.targetVersion,
      ),
      observeQuiescence: () =>
        observeQuiescence(opts.environment, operands.surveyRoots, logger),
      acceptStoreFormatLoss: opts.storeFormatFloor.acceptStoreFormatLoss,
      site: opts.storeFormatFloor.site,
      logger,
    });
    const confirmSwap = opts.lifecycle?.confirmSwap;
    if (confirmSwap !== undefined) await confirmSwap();
  } catch (refusal) {
    if (opts.lifecycle !== null) {
      try {
        await opts.lifecycle.restartAfterAbortedSwap();
      } catch (err) {
        logger.warn(
          opts.lifecycle.confirmSwap === undefined
            ? "Host install could not restart the host after the store-format floor refused the swap"
            : "Host install could not restart the host after the swap was refused",
          {
            environment: opts.environment,
            version: opts.version,
            errorName: errorFromUnknown(err).name,
            errorMessage: errorFromUnknown(err).message,
          },
        );
      }
    }
    throw refusal;
  }
}

async function checkRuntime(
  files: RuntimeFiles,
  opts: Pick<CommitInstallFromSourceOptions, "version" | "onMissingRuntime">,
): Promise<void> {
  const missing = await missingRuntimeFile(files);
  if (missing !== null) {
    await opts.onMissingRuntime?.();
    throw cliError({
      code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
      message: `Host ${opts.version} is incomplete. Missing required file or directory: ${missing}.`,
      details: { version: opts.version },
      exitCode: 1,
    });
  }
}

export async function commitInstallFromSource(
  opts: CommitInstallFromSourceOptions,
): Promise<CommitInstallFromSourceResult> {
  const logger = createCliLogger(opts.environment);
  const verifyMutationCapability = opts.verifyMutationCapability;
  if (
    opts.lifecycle !== null &&
    opts.lifecycle.setMutationVerifier !== undefined
  ) {
    opts.lifecycle.setMutationVerifier(verifyMutationCapability);
  }
  const previous = await readHostInstallRecord(opts.environment);
  // Read ONCE and reused by the post-stop check below. Both need the same
  // operands, and re-deriving them after the stop would re-read two sidecars
  // for no gain - worse, it would let the two checks silently disagree about
  // which build is landing.
  const floorOperands: CommitFloorOperands = {
    // A registry download is signature-verified bytes the registry names by
    // version; anything else is a tree that names itself - and so is an
    // INSTALLED tree that `host ensure --from` recorded under the CLI's
    // version, which a registry artifact of that version must not read as
    // the same build.
    targetIdentity: storeFloorTargetIdentity(opts, previous),
    // Resolved once for both checks: on dev this can span a run slot AND the
    // pooled identity homes, and the two checks must judge the same machine.
    surveyRoots: await resolveChatStoreSurveyRoots(opts.environment),
    targetVersion: commitFloorTargetVersion(
      opts.targetRegistryEntry,
      floorTargetStamp(opts),
      opts.version,
    ),
    declaredStoreFormats: await readDeclarationOfInstalledTree(
      opts.executablePath,
      opts.environment,
      logger,
    ),
    installedVersion:
      previous === null ? null : installedFloorVersion(previous),
    installedStoreFormats:
      previous === null
        ? null
        : await readDeclarationOfInstalledTree(
            previous.executablePath,
            opts.environment,
            logger,
          ),
    provenance: {
      installed: previous === null ? null : installedProvenanceOf(previous),
      targetEntry: opts.targetRegistryEntry,
      sameArchive: isSameArchive(
        opts.archiveSha256,
        previous?.archiveSha256 ?? null,
      ),
    },
  };
  // Before the record is materialized and before the lifecycle stops
  // anything: a refusal here has moved nothing and taken nothing down.
  await assertStoreFormatFloorAtCommit({
    environment: opts.environment,
    targetIdentity: floorOperands.targetIdentity,
    surveyRoots: floorOperands.surveyRoots,
    committingVersion: opts.version,
    // The stamp the archive gave itself, which for `host install --from` is
    // the ONLY thing that names the build: `opts.version` there is
    // `deriveLocalVersion`'s `local-<basename>-<timestamp>`, which no table
    // can place. Taken from the options rather than re-read off the tree
    // because - unlike the formats below - the record already carries it, read
    // by `stageVerifiedSource` from this same runtime directory.
    declaredRuntimeVersion: floorTargetStamp(opts),
    // The archive's own answer, read from the tree this commit is about to
    // swap in. For a build that is not a release - the host a local desktop
    // install bundles - this is the ONLY thing that can place it, so without
    // it the floor would stand aside on exactly the convergence a developer
    // runs daily.
    declaredStoreFormats: floorOperands.declaredStoreFormats,
    installedVersion: floorOperands.installedVersion,
    // The OUTGOING tree's declaration, for the short-circuit that lets a
    // non-downgrade skip the disk walk. Read from the record on disk rather
    // than carried in the evidence for the same reason as the target's: the
    // record at the swap is the one that matters, and it may not be the one
    // the early gate saw.
    installedStoreFormats: floorOperands.installedStoreFormats,
    provenance: floorOperands.provenance,
    evidence: opts.storeFormatFloor,
    logger,
  });

  const finalExecutablePath = opts.executablePath.replace(
    opts.sourceDir,
    hostInstallDir(opts.environment),
  );
  // This is distinct from `archiveSha256`: recovery needs an attestation of
  // the exact executable that will move into `install/`, not merely the
  // signed archive from which the source tree was extracted.  The record is
  // written inside that same source tree before the atomic swap, binding the
  // digest and bytes to one promoted generation.
  const executableSha256 =
    opts.executableSha256 ?? (await hashFileSha256(opts.executablePath, null));
  const record: HostInstallRecord = {
    installId: opts.repairInstallId ?? randomUUID(),
    version: opts.version,
    runtimeVersion: opts.runtimeVersion,
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    installedAt: new Date().toISOString(),
    source: opts.source,
    archiveSha256: opts.archiveSha256,
    signatureVerifiedAt: opts.signatureVerifiedAt,
    signatureKeyId: opts.signatureKeyId,
    sizeBytes: opts.sizeBytes,
    executablePath: finalExecutablePath,
    executableSha256,
  };
  // The bytes first, then the record that vouches for them, both on the disk
  // before the first rename: a machine that goes down later finds one whole
  // install or the other. The host is still up while this runs.
  await flushTree(opts.sourceDir);
  await verifyMutationCapability();
  await writeHostInstallRecordAt(opts.sourceDir, record);
  await flushFile(join(opts.sourceDir, "install.json"));
  await flushDirectory(opts.sourceDir);
  logger.info("Host install record materialized in source tree", {
    environment: opts.environment,
    version: record.version,
    installId: record.installId,
  });

  // A hook rejection AFTER the host has been stopped, held until the machine
  // is whole again. See the capture below `beforeSwapCommit` for why it is not
  // thrown where it happens.
  let hookFailure: unknown = null;

  const runtimeFiles =
    opts.runtimeFiles ??
    (await requiredRuntimeFiles(opts.executablePath, record));
  await checkRuntime(runtimeFiles, opts);

  // Stop the OS service immediately before the swap, never earlier:
  // verify-before-replace means we must not disturb the running host if
  // staging or verification would have failed.
  if (opts.lifecycle !== null) {
    await verifyMutationCapability();
    if (!opts.freshWindowsSlot) {
      opts.onProgress({
        stage: "service-stop",
        message: "stopping service before replacing install directory",
        percent: null,
        bytes: null,
        totalBytes: null,
        workUnits: null,
      });
    }
    logger.info("Host install running lifecycle before swap", {
      environment: opts.environment,
      version: record.version,
    });
    if (opts.lifecycle.macRestartAroundSwap === true) {
      await confirmSwapAfterStopOrRestore(opts, floorOperands, logger);
    }
    // Recheck at each rename. A running host can enter recovery during
    // the stop or while a bytes-only install is preparing to commit.
    await assertTeamCustodyFloor(hostHomeDir(opts.environment), opts);
    await opts.lifecycle.beforeSwap();
  }

  // Check the chat store floor after the stop and before anything moves.
  // The check above it ran before the stop, which is where a refusal
  // belongs - but it is not authoritative: the executable hash, the record
  // write and the stop itself all happen with a host that may still be up, and
  // a chat opened in that window migrates a store past what these bytes can
  // read. A refusal here has still moved nothing, so the recovery is a
  // restart rather than a rollback.
  await confirmSwapAfterStopOrRestore(opts, floorOperands, logger);

  if (opts.lifecycle !== null) {
    // The stop RESOLVED - a busy host's denial threw above and never
    // reaches here, which is the whole point of the barrier sitting on this
    // side of the call. Nothing has moved yet: the swap is next.
    //
    // Defer errors from the durable `applying` write. A rejected record
    // update or a failure after it commits (such as a marker mirror error)
    // must not strand the stopped host on old bytes. Attempt the swap and
    // restart before surfacing the original error.
    //
    // A successful restart does not erase a failed `applying` write. The
    // update can still exit with an error after the new bytes land.
    try {
      await opts.lifecycle.beforeSwapCommit();
    } catch (err) {
      hookFailure = err;
    }
  }

  opts.onProgress({
    stage: "swap",
    message: opts.freshWindowsSlot
      ? "placing the host in an empty install slot"
      : "atomically replacing install directory",
    percent: null,
    bytes: null,
    totalBytes: null,
    workUnits: null,
  });
  await verifyMutationCapability();
  if (opts.onWillSwap !== null) opts.onWillSwap();
  // The observer runs at the true successful-swap boundary - INSIDE
  // `atomicSwap`, the instant the swap-in rename lands: the record is
  // committed and the record it replaced is still known, but nothing that can
  // still reject with the new install in place has run yet. That is not only
  // the post-swap lifecycle hook below (a T6 hook failure leaves the bytes
  // committed and the host restarting, then rethrows): the swap's OWN
  // post-rename provider carryover and aside invalidation revalidate mutation
  // authority and throw on its loss, with `install.json` already swapped in.
  // Firing after `atomicSwap` returned would lose the hold on exactly that
  // path. Best-effort: swallow its rejection so it neither aborts the commit
  // nor masks a failure surfaced later.
  const onSwapCommitted = opts.onSwapCommitted;
  const onSwappedIn =
    onSwapCommitted === null
      ? null
      : async (): Promise<void> => {
          try {
            await onSwapCommitted({ record, previous });
          } catch (err) {
            logger.warn("Host install swap-committed observer failed", {
              environment: opts.environment,
              version: record.version,
              errorName: errorFromUnknown(err).name,
              errorMessage: errorFromUnknown(err).message,
            });
          }
        };
  let runtimeRefused = false;
  try {
    await atomicSwap({
      freshWindowsSlot: opts.freshWindowsSlot,
      environment: opts.environment,
      stagingDir: opts.sourceDir,
      verifyRuntime: async () => {
        try {
          await checkRuntime(runtimeFiles, opts);
          await assertTeamCustodyFloor(hostHomeDir(opts.environment), opts);
        } catch (error) {
          runtimeRefused = true;
          throw error;
        }
      },
      swapLockRecovery:
        opts.lifecycle === null ? null : opts.lifecycle.swapLockRecovery,
      verifyMutationCapability,
      onSwappedIn,
    });
  } catch (cause) {
    // A file lost during the stop or a rename retry can leave the old
    // install either untouched or rolled back. Restart only that install.
    if (
      !opts.lifecycle ||
      (!runtimeRefused && !opts.lifecycle.macRestartAroundSwap) ||
      isLostMutationAuthority(cause)
    )
      throw cause;
    const installed = await readHostInstallRecord(opts.environment).catch(
      () => null,
    );
    if (installed?.installId !== record.installId) {
      if (previous !== null && installed?.installId === previous.installId) {
        await opts.lifecycle
          .restartAfterAbortedSwap()
          .catch((error: unknown) => {
            logger.warn("Host install could not restart the restored host", {
              errorMessage: errorFromUnknown(error).message,
            });
          });
      }
      throw cause;
    }
    // The rename committed before cleanup failed. Run the same start
    // barrier as a clean swap before reporting the original failure.
    hookFailure ??= cause;
  }
  opts.onCommitted();
  logger.info("Host install atomic swap completed", {
    environment: opts.environment,
    version: record.version,
    replacedPreviousInstall: previous !== null,
  });

  // Post-swap start/restart, and the second barrier: the bytes are
  // committed and the service has not been asked to come back up yet. The
  // production lifecycles fire their caller's `InstallPhaseHooks.afterSwap`
  // at the TOP of this hook, before any kickstart/register, so an attempt
  // record's "restarting" always precedes the start request.
  //
  // Per the Tech Plan, failures here do not roll back the install: the new
  // host stays in place and Doctor surfaces the non-readiness. The hook is
  // responsible for swallowing start errors if it wants the caller to
  // report success.
  // A null lifecycle (`host apply --no-service`) skips both barriers because
  // there is no stop or relaunch to observe.
  if (opts.lifecycle !== null) {
    await verifyMutationCapability();
    opts.onProgress({
      stage: "service-start",
      message: "starting service after replacing install directory",
      percent: null,
      bytes: null,
      totalBytes: null,
      workUnits: null,
    });
    logger.info("Host install running lifecycle after swap", {
      environment: opts.environment,
      version: record.version,
    });
    // Captured for the same reason, and the lifecycle captures INSIDE itself
    // too: it runs the caller's hook at the top of its own `afterSwap`, so a
    // rejection propagating from there would skip the register / kickstart
    // that brings the host back. `??=` because the FIRST failure is the one
    // that explains the state - a record that refused `applying` usually
    // refuses `restarting` seconds later, and reporting the second would name
    // a consequence instead of a cause.
    try {
      await opts.lifecycle.afterSwap();
    } catch (err) {
      hookFailure ??= err;
    }
  }

  // Rethrow the first hook failure unchanged after the restart attempt.
  if (hookFailure !== null) throw hookFailure;

  return { record, previous };
}

// Uninstall and reconciliation sweep `<target>.old-*` after interrupted swaps.
// Use layered invalidation (`aside-dirs.ts`) so a failed deletion is less
// likely to leave a restorable copy. The unlink step needs the target's own
// sidecar (`install.json` or `staged.json`). Cleanup is best effort, but a
// failed ownership check must propagate.
export async function sweepOldTrash(
  target: string,
  sidecarFilename: string,
  logger: ILogger,
  verifyMutationCapability: () => Promise<void>,
): Promise<void> {
  await invalidateOldAsides(
    target,
    sidecarFilename,
    logger,
    verifyMutationCapability,
  );
  await verifyMutationCapability();
  await sweepDeadAsideDirs(target, verifyMutationCapability);
}

async function invalidateOldAsides(
  target: string,
  sidecarFilename: string,
  logger: ILogger,
  verifyMutationCapability: () => Promise<void>,
): Promise<void> {
  const matches = await listAsideDirsNewestFirst(target, "old-");
  for (const match of matches) {
    await verifyMutationCapability();
    await invalidateAsideDir(
      target,
      match,
      sidecarFilename,
      logger,
      verifyMutationCapability,
    );
  }
}

interface StageResult {
  readonly archivePath: string;
  readonly archiveIsTemporary: boolean;
  readonly stagingDir: string;
  readonly version: string;
  readonly sizeBytes: number;
  // Null for local directory installs - there is no archive to hash.
  // Registry installs always set this to the 64-char hex digest.
  readonly archiveSha256: string | null;
  readonly signatureVerifiedAt: string;
  readonly signatureKeyId: string;
  readonly recordSource: HostInstallSource;
}

interface StageOptions {
  readonly environment: Environment;
  readonly source: InstallSourceArg;
  readonly onProgress: (info: ProgressInfo) => void;
  readonly recordVersionOverride: string | null;
  /** Required before every staging-tree creation or cleanup edge. */
  readonly verifyMutationCapability: () => Promise<void>;
  /** See `StageVerifiedSourceOptions.beforeExtract`. */
  readonly beforeExtract: () => Promise<void>;
}

interface StageLocalOptions {
  readonly environment: Environment;
  readonly sourcePath: string;
  readonly stagingDir: string;
  readonly onProgress: (info: ProgressInfo) => void;
  // Overrides `deriveLocalVersion` when set (the bundled-host callers pass
  // this build's `config.version`); `null` keeps the derived default.
  readonly recordVersion: string | null;
}

async function stageLocalFile(opts: StageLocalOptions): Promise<StageResult> {
  const logger = createCliLogger(opts.environment);
  let sourceStat: Stats;
  try {
    sourceStat = await stat(opts.sourcePath);
  } catch (err) {
    logger.warn("Host install local source missing", {
      environment: opts.environment,
      errorName: errorFromUnknown(err).name,
      errorMessage: errorFromUnknown(err).message,
    });
    throw cliError({
      code: CLI_ERROR_CODES.HOST_SOURCE_MISSING,
      message: `host install: source path does not exist: ${opts.sourcePath}`,
      details: { sourcePath: opts.sourcePath },
      exitCode: 1,
    });
  }
  // For directories we have no archive to hash - record null so the
  // manifest doesn't carry a faux `dir:<path>` sentinel that would fail
  // the registry-flavoured `^[a-f0-9]{64}$` regex if a strict consumer
  // ever runs against it. Local-file installs are advisory anyway; the
  // install record reader allows null on this field.
  let archiveSha256: string | null;
  let sizeBytes: number;
  if (sourceStat.isDirectory()) {
    archiveSha256 = null;
    sizeBytes = 0;
    logger.info("Host install staging local directory source", {
      environment: opts.environment,
      recordVersionOverride: opts.recordVersion !== null,
    });
  } else {
    opts.onProgress({
      stage: "verify",
      message: `hashing ${opts.sourcePath}`,
      percent: null,
      bytes: null,
      totalBytes: sourceStat.size,
      workUnits: null,
    });
    // Report the position as it hashes. `bytes`/`totalBytes` are a REAL measured
    // position, so this stage needs no `workUnits` - a synthetic counter would be
    // discarding an available truth for a proxy. Throttling is left to the
    // consumer: the desktop coalesces progress into one lane and the renderer
    // reads the latest value, so an event per chunk costs a merge rather than a
    // render.
    archiveSha256 = await hashFileSha256(opts.sourcePath, (bytesHashed) => {
      opts.onProgress({
        stage: "verify",
        message: `hashing ${opts.sourcePath}`,
        percent: null,
        bytes: bytesHashed,
        totalBytes: sourceStat.size,
        workUnits: null,
      });
    });
    sizeBytes = sourceStat.size;
    logger.info("Host install hashed local archive source", {
      environment: opts.environment,
      sizeBytes,
      recordVersionOverride: opts.recordVersion !== null,
    });
  }
  const version = opts.recordVersion ?? deriveLocalVersion(opts.sourcePath);
  return {
    archivePath: opts.sourcePath,
    archiveIsTemporary: false,
    stagingDir: opts.stagingDir,
    version,
    sizeBytes,
    archiveSha256,
    // Local-file installs aren't signed; record a sentinel so consumers
    // can distinguish them from registry installs.
    signatureVerifiedAt: new Date().toISOString(),
    signatureKeyId: "local-file:unsigned",
    recordSource: { kind: "local-file", value: opts.sourcePath },
  };
}

async function stageBundled(
  source: { readonly path: string; readonly descriptor: BundledHostDescriptor },
  stagingDir: string,
): Promise<StageResult> {
  const verified = await verifyBundledHostArchive(
    source.path,
    source.descriptor,
  );
  return {
    archivePath: source.path,
    archiveIsTemporary: false,
    stagingDir,
    version: source.descriptor.version,
    sizeBytes: source.descriptor.sizeBytes,
    ...verified,
    recordSource: { kind: "registry", value: source.descriptor.version },
  };
}

interface ResolvedRegistryAsset {
  readonly client: RegistryClient;
  readonly entry: HostVersionEntry;
  readonly asset: HostPlatformAsset;
}

type StagePlan =
  | { readonly kind: "local-file"; readonly path: string }
  | { readonly kind: "registry"; readonly resolved: ResolvedRegistryAsset }
  | {
      readonly kind: "bundled";
      readonly path: string;
      readonly descriptor: BundledHostDescriptor;
    };

// Resolution only, before any temp dir exists: the moved-data-root refusal
// below it must leave nothing behind.
async function resolveRegistryAsset(opts: {
  readonly environment: Environment;
  readonly versionRequest: string;
  readonly onProgress: (info: ProgressInfo) => void;
}): Promise<ResolvedRegistryAsset> {
  const logger = createCliLogger(opts.environment);
  const client = await createDefaultRegistryClient(
    opts.environment,
    opts.onProgress,
  );
  const platformKey = currentHostPlatformKey();
  logger.info("Host install resolving registry asset", {
    environment: opts.environment,
    versionRequest: opts.versionRequest,
    platformKey,
  });
  opts.onProgress({
    stage: "resolve",
    message: `resolving host ${opts.versionRequest} for ${platformKey}`,
    percent: null,
    bytes: null,
    totalBytes: null,
    workUnits: null,
  });
  const { entry, asset } = await client.resolveAsset(
    opts.versionRequest,
    platformKey,
  );
  logger.info("Host install registry asset resolved", {
    environment: opts.environment,
    version: entry.version,
    platformKey,
    sizeBytes: asset.sizeBytes,
  });
  return { client, entry, asset };
}

interface StageRegistryOptions {
  readonly environment: Environment;
  readonly resolved: ResolvedRegistryAsset;
  readonly stagingDir: string;
  readonly onProgress: (info: ProgressInfo) => void;
}

async function stageRegistry(opts: StageRegistryOptions): Promise<StageResult> {
  const logger = createCliLogger(opts.environment);
  const { client, entry, asset } = opts.resolved;
  opts.onProgress({
    stage: "download",
    message: `downloading host ${entry.version}`,
    percent: 0,
    bytes: 0,
    totalBytes: asset.sizeBytes,
    workUnits: null,
  });
  const verified = await client.downloadAndVerify(entry, asset, (progress) => {
    const percent =
      progress.totalBytes > 0
        ? Math.round((progress.downloadedBytes / progress.totalBytes) * 100)
        : null;
    opts.onProgress({
      stage: "download",
      message: `downloading host ${entry.version}`,
      percent,
      bytes: progress.downloadedBytes,
      totalBytes: progress.totalBytes,
      workUnits: null,
    });
  });
  logger.info("Host install registry archive verified", {
    environment: opts.environment,
    version: entry.version,
    sizeBytes: asset.sizeBytes,
  });
  return {
    archivePath: verified.archivePath,
    archiveIsTemporary: true,
    stagingDir: opts.stagingDir,
    version: entry.version,
    sizeBytes: asset.sizeBytes,
    archiveSha256: verified.archiveSha256,
    signatureVerifiedAt: verified.signatureVerifiedAt,
    signatureKeyId: verified.signatureKeyId,
    recordSource: { kind: "registry", value: entry.version },
  };
}

// Both recovery calls are best-effort by construction: a broken scan or
// kill must never mask the rename failure it was trying to explain or fix.
function swapLockRetryHook(
  recovery: SwapLockRecovery | null,
  logger: ILogger,
): (() => Promise<void>) | null {
  if (recovery === null) return null;
  return async () => {
    try {
      await recovery.killLingeringProcesses();
    } catch (err) {
      // The retry primitive verifies again immediately before it invokes this
      // hook. Do not subsequently turn a capability failure thrown by a
      // recovery implementation into a harmless warning: that would let the
      // next retry proceed as though its authority were still intact.
      if (
        err instanceof CliError &&
        err.code === CLI_ERROR_CODES.CLI_LOCK_BUSY
      ) {
        throw err;
      }
      logger.warn("Host install swap-lock re-kill failed", {
        errorName: errorFromUnknown(err).name,
        errorMessage: errorFromUnknown(err).message,
      });
    }
  };
}

function isLostMutationAuthority(cause: unknown): cause is CliError {
  return (
    cause instanceof CliError && cause.code === CLI_ERROR_CODES.CLI_LOCK_BUSY
  );
}

async function collectSwapLockHolders(
  recovery: SwapLockRecovery | null,
  logger: ILogger,
): Promise<readonly SwapLockHolderProcess[]> {
  if (recovery === null) return [];
  try {
    return await recovery.describeLockHolders();
  } catch (err) {
    logger.warn("Host install swap-lock holder scan failed", {
      errorName: errorFromUnknown(err).name,
      errorMessage: errorFromUnknown(err).message,
    });
    return [];
  }
}

// The logger's `LogValue` requires an index signature interfaces don't
// carry - re-shape each holder as an anonymous literal for the log fields.
function logLockHolder(holder: SwapLockHolderProcess): {
  readonly pid: number;
  readonly name: string | null;
  readonly executablePath: string | null;
} {
  return {
    pid: holder.pid,
    name: holder.name,
    executablePath: holder.executablePath,
  };
}

// The diagnostic tail appended to the swap failure's message. Named
// holders when the slot scan matched something; otherwise, for a
// lock-class failure on a platform that HAS the scan (Windows), an
// actionable fallback - a CWD-only orphan, an AV/indexer scan, or an open
// Explorer/terminal window holds the directory without its exe or command
// line ever mentioning it, so the scan legitimately comes back empty and
// "retry" alone cannot clear it. A non-lock code (say a genuine EIO) gets
// no suffix: claiming "another program is holding it" there would send
// the user chasing a locker that does not exist.
function swapLockFailureSuffix(
  cause: unknown,
  holders: readonly SwapLockHolderProcess[],
  recovery: SwapLockRecovery | null,
): string {
  if (holders.length > 0) {
    const rendered = holders
      .map((holder) => {
        const name = holder.name === null ? "" : ` (${holder.name})`;
        const exe =
          holder.executablePath === null ? "" : ` at ${holder.executablePath}`;
        return `pid ${holder.pid}${name}${exe}`;
      })
      .join(", ");
    return `; processes still holding the install directory: ${rendered}`;
  }
  if (recovery === null) return "";
  const code =
    cause && typeof cause === "object" && "code" in cause
      ? String((cause as { code?: unknown }).code)
      : "";
  if (!isRetryableRenameCode(code)) return "";
  return (
    "; no Traycer process matches the install directory - another program" +
    " is holding it open (an antivirus or indexer scan, a terminal or" +
    " Explorer window inside it, or an orphaned child process whose" +
    " working directory is inside it). Close it or restart Windows, then" +
    " retry the update"
  );
}

interface AtomicSwapOptions {
  readonly verifyRuntime: () => Promise<void>;
  readonly freshWindowsSlot: boolean;
  readonly environment: Environment;
  readonly stagingDir: string;
  readonly swapLockRecovery: SwapLockRecovery | null;
  /** Revalidated immediately before every irreversible swap edge. */
  readonly verifyMutationCapability: () => Promise<void>;
  /**
   * Runs the instant the swap-in rename has succeeded - the commit point, with
   * the new tree (and its `install.json`) at `install/` - and BEFORE the
   * post-rename provider carryover and aside invalidation, which are
   * canonical-tree mutations that revalidate authority and can still reject
   * with the new install in place. Must not throw; the caller owns any
   * best-effort wrapping. `null` when nothing observes the commit point.
   */
  readonly onSwappedIn: (() => Promise<void>) | null;
}

// The swap renames get a far longer runway than `renameWithRetry`'s
// default ~2.5s: the field failure this heals is a Windows EBUSY from a
// handle the pre-swap kill couldn't see (an orphaned child with its CWD in
// the install dir, an AV scan of the just-killed executable), and those
// outlast a 2.5s window while resolving well inside ~25s once the
// between-attempt re-kill lands. POSIX renames never raise the retryable
// codes, so the schedule costs nothing there. Exported for the schedule
// contract pin in install.test.ts - production reads it only through
// `swapRenameDelays()` below.
export const SWAP_RENAME_DELAYS_MS: readonly number[] = [
  250, 500, 1000, 2000, 4000, 8000, 8000,
];

// Wall-clock ceiling for one swap rename INCLUDING its re-kill hooks. The
// schedule above sums to ~24s of sleeps, but each Windows re-kill pass is a
// bounded scan-then-kill loop whose every PowerShell step carries a 30s
// ceiling (`WINDOWS_RESTART_SEQUENCE_TIMEOUT_MS` derives the worst case), so
// one pass can legitimately spend minutes on a degraded machine - seven
// such passes would keep the service down and the environment cli-lock
// held far longer than that. Healthy re-kills run in a
// couple of seconds, so this ceiling never truncates the schedule where
// the retries can actually work; it only stops the pathological machines
// from wedging every other host mutation while they fail.
export const SWAP_RENAME_MAX_TOTAL_MS = 120_000;

// The exhausted-retries paths are untestable at production timing (a full
// EBUSY exhaustion sleeps the whole ~24s schedule), so tests inject a
// short schedule here. Mirrors `setWindowsTaskInstallDepsForTests`'s
// shape. Never set in production.
let swapRenameDelaysOverride: readonly number[] | null = null;
export function setSwapRenameDelaysForTests(
  delays: readonly number[] | null,
): void {
  swapRenameDelaysOverride = delays;
}

function swapRenameDelays(): readonly number[] {
  return swapRenameDelaysOverride ?? SWAP_RENAME_DELAYS_MS;
}

async function atomicSwap(opts: AtomicSwapOptions): Promise<void> {
  const logger = createCliLogger(opts.environment);
  const target = hostInstallDir(opts.environment);
  const trash = `${target}.old-${Date.now()}`;
  await mkdir(hostHomeDir(opts.environment), { recursive: true });

  // Best-effort, and only what was given up already. An `<target>.old-*`
  // that is still here may be the only whole install there is (the reconcile
  // leaves them all where a read was refused), so those go once the new
  // install is in place.
  if (!opts.freshWindowsSlot) {
    await opts.verifyMutationCapability();
    await sweepDeadAsideDirs(target, opts.verifyMutationCapability);
  }

  const swapRenamePlan = {
    delaysMs: swapRenameDelays(),
    onRetry: swapLockRetryHook(opts.swapLockRecovery, logger),
    maxTotalMs: SWAP_RENAME_MAX_TOTAL_MS,
    verifyBeforeAttempt: async (): Promise<void> => {
      await opts.verifyMutationCapability();
      await opts.verifyRuntime();
      if (opts.freshWindowsSlot) {
        await assertFreshWindowsInstallSlot(opts.environment);
      }
    },
  };

  const targetExists =
    !opts.freshWindowsSlot &&
    (await access(target).then(
      () => true,
      () => false,
    ));
  logger.info("Host install atomic swap starting", {
    environment: opts.environment,
    targetExists,
  });
  if (targetExists) {
    // Move the existing install aside before renaming the new one in,
    // so the rename target is empty. We delete the trash copy after
    // the new install is in place - there is no rollback cache by
    // design.
    try {
      await renameWithRetryPlan(target, trash, swapRenamePlan);
      await flushRename(dirname(target));
    } catch (cause) {
      if (isLostMutationAuthority(cause) || isStoreFormatFloorRefusal(cause))
        throw cause;
      // Name any holders we can identify so a generic rename error
      // gives the operator something to check.
      const holders = await collectSwapLockHolders(
        opts.swapLockRecovery,
        logger,
      );
      logger.error(
        "Host install failed to move the previous install aside",
        {
          environment: opts.environment,
          target,
          trash,
          holders: holders.map(logLockHolder),
        },
        errorFromUnknown(cause),
      );
      throw cliError({
        code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
        message: `host install: failed to move the previous install aside: ${cause instanceof Error ? cause.message : String(cause)}${swapLockFailureSuffix(cause, holders, opts.swapLockRecovery)}`,
        details: { target, trash, lockHolders: holders },
        exitCode: 1,
      });
    }
  }
  try {
    await renameWithRetryPlan(opts.stagingDir, target, swapRenamePlan);
    await flushRename(dirname(target));
  } catch (cause) {
    if (
      opts.freshWindowsSlot &&
      cause instanceof CliError &&
      cause.code === CLI_ERROR_CODES.INVALID_ARGUMENT
    ) {
      throw cause;
    }
    const holders = await collectSwapLockHolders(opts.swapLockRecovery, logger);
    logger.error(
      "Host install atomic swap failed",
      {
        environment: opts.environment,
        targetExists,
        holders: holders.map(logLockHolder),
      },
      errorFromUnknown(cause),
    );
    // Restore the previous install if the rename of the new one fails. The
    // same transient Windows lock that failed the swap can also fail the
    // restore, so it gets the same bounded retry plan. The restore is still
    // an install-tree rename, however: every one of its attempts validates
    // the live capability. If authority has been lost we intentionally leave
    // the exact old tree in `trash` and surface the authority failure rather
    // than performing an unverified rollback. The next admitted repair can
    // inspect/recover that explicitly named pre-swap tree; it cannot mistake
    // a stale actor's restore for authorised forward progress.
    if (targetExists) {
      try {
        await renameWithRetryPlan(trash, target, {
          delaysMs: swapRenameDelays(),
          // Compensation may restore the previous bytes, never kill another
          // process as part of a stale forward transaction.
          onRetry: null,
          maxTotalMs: SWAP_RENAME_MAX_TOTAL_MS,
          verifyBeforeAttempt: opts.verifyMutationCapability,
        });
      } catch (restoreCause) {
        // The `holders` in the enclosing scope were collected right after
        // the SWAP-IN failure, before this restore ever ran its own
        // retries/re-kills - they don't necessarily describe who (if
        // anyone) still holds `target` now that the restore has also
        // exhausted. Re-scan so this, the worst failure in the file (no
        // `install/` at all), gets a diagnosis of its own rather than a
        // stale one.
        const restoreHolders = await collectSwapLockHolders(
          opts.swapLockRecovery,
          logger,
        );
        logger.error(
          "Host install rollback failed - previous install left aside",
          { target, trash, holders: restoreHolders.map(logLockHolder) },
          errorFromUnknown(restoreCause),
        );
        if (isLostMutationAuthority(restoreCause)) throw restoreCause;
      }
    }
    if (isLostMutationAuthority(cause) || isStoreFormatFloorRefusal(cause))
      throw cause;
    throw cliError({
      code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
      message: `host install: failed to swap staging dir into place: ${cause instanceof Error ? cause.message : String(cause)}${swapLockFailureSuffix(cause, holders, opts.swapLockRecovery)}`,
      details: { target, stagingDir: opts.stagingDir, lockHolders: holders },
      exitCode: 1,
    });
  }
  // The new install is committed from here on: nothing below rolls it back,
  // and the carryover / invalidation that follow can each throw with the new
  // tree in place. Observe the commit point now, before either can.
  if (opts.onSwappedIn !== null) await opts.onSwappedIn();
  if (targetExists) {
    // Carry the outgoing install's bundled provider packs into the new
    // install BEFORE the old dir is invalidated - a slim host archive ships
    // no coding-agent CLIs, and these bytes are what keeps every provider
    // runnable until its registry pack downloads (see legacy-providers.ts).
    // Provider carryover is best-effort for a pack that cannot move, but it
    // is still a post-swap canonical-tree mutation. Thread the live verifier
    // through so authority loss stops the composite rather than being logged
    // as a tolerable provider-pack failure.
    await preserveLegacyProviders(
      trash,
      target,
      logger,
      opts.verifyMutationCapability,
    );
  }
  if (!opts.freshWindowsSlot) {
    // `trash`, and any earlier install the entry left alone.
    // Use the same layered invalidation as the next sweep. A Windows handle
    // can block a plain removal and leave an obsolete install restorable.
    await opts.verifyMutationCapability();
    await invalidateOldAsides(
      target,
      "install.json",
      logger,
      opts.verifyMutationCapability,
    );
  }
}

function deriveLocalVersion(sourcePath: string): string {
  // For local-file installs we don't have an authoritative version
  // string; embed the basename + timestamp so the install record can
  // still be distinguished from a previous local install. Real
  // semver comes back once the host publishes pid metadata.
  const base = sourcePath.replace(/.*[\\/]/, "");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `local-${base}-${stamp}`;
}

// Exported so the stage reconcile helper can validate a staged/aside
// candidate's `platform`/`arch` against the CURRENT machine without
// duplicating this resolution.
export function currentInstallPlatform(): HostInstallPlatform {
  const platform = osPlatform();
  if (platform === "darwin" || platform === "linux" || platform === "win32") {
    return platform;
  }
  throw cliError({
    code: CLI_ERROR_CODES.SERVICE_UNSUPPORTED_PLATFORM,
    message: `host install: unsupported platform '${platform}'`,
    details: { platform },
    exitCode: 1,
  });
}

export function currentInstallArch(): HostInstallArch {
  const arch = osArch();
  if (arch === "arm64" || arch === "x64") return arch;
  throw cliError({
    code: CLI_ERROR_CODES.SERVICE_UNSUPPORTED_PLATFORM,
    message: `host install: unsupported arch '${arch}' (expected arm64|x64)`,
    details: { arch },
    exitCode: 1,
  });
}

/**
 * The declaration of the tree an executable path names, or `null` when that
 * path cannot name one.
 *
 * Only an ABSOLUTE path names a runtime directory. `HostInstallRecord`'s
 * schema admits any string and `dirname("")` is `"."`, so a truncated or
 * hand-edited `install.json` would otherwise make this read `version.json`
 * out of the CLI's CURRENT WORKING DIRECTORY and treat a stray file as what
 * the installed tree declares. That is not a missing declaration but an
 * INVENTED one, and it feeds the operand the floor clears moves with: a
 * fabricated `chatDb` clears a target the stores on disk would refuse.
 *
 * The same guard as the host's own reader (`host-status-install.ts`) and the
 * CLI's installed-side reader (`host/installed-store-formats.ts`), spelled
 * locally here rather than imported: `installer/install.ts` is mocked
 * wholesale by suites that have no business loading the floor's readers, which
 * is why that module was split out in the first place.
 */
async function readDeclarationOfInstalledTree(
  executablePath: string,
  environment: Environment,
  logger: ILogger,
): Promise<HostStoreFormats | null> {
  // `typeof` first: a record whose `executablePath` is absent is outside the
  // record type but is exactly what a truncated `install.json` looks like, and
  // `isAbsolute(undefined)` throws rather than answering.
  if (typeof executablePath !== "string" || !isAbsolute(executablePath)) {
    logger.warn(
      "Host store-format floor: an install record's executable path is not absolute, so that tree declares nothing",
      { environment },
    );
    return null;
  }
  return await readExtractedStoreFormats(
    dirname(executablePath),
    environment,
    logger,
  );
}
