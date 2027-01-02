import { isNoFileError } from "@traycer-clients/shared/host-version/file-sha256";
import { dirname, join } from "node:path";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import type { Environment } from "../runner/environment";
import { createCliLogger } from "../logger";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import type { ProgressInfo } from "../runner/output";
import type { HostStartAdoptionPublisher } from "../host/host-start-adoption";
import {
  readHostInstallRecord,
  type HostInstallRecord,
} from "../manifest/host-install";
import {
  readHostStagedRecord,
  type HostStagedRecord,
} from "../manifest/host-staged";
import {
  diskFullRefusal,
  hostPackageRoomBytes,
  hostSwitchRoomBytes,
  volumeFreeBytes,
} from "../store/disk-room";
import { hostHomeDir, hostStagedDir } from "../store/paths";
import { resolveChatStoreSurveyRoots } from "../host/chat-store-survey-roots";
import { assertHostNotBusy } from "../host/busy-check";
import { refuseDesktopDisruptionOfForegroundRun } from "../host/foreground-host-run";
import type { HostStartOrigin } from "../host/lifecycle-origin";
import type { MacSwapAdmission } from "../host/mac-swap-admission";
import {
  assertHostStoreFormatFloor,
  floorTargetStamp,
  installedFloorVersion,
  installedProvenanceOf,
  isSameArchive,
  storeFloorTargetIdentity,
  storeFormatFloorBuildVersion,
} from "../host/store-format-floor";
import type { ServiceState, UpdateShutdownOptions } from "../service";
import {
  createServiceInstallLifecycle,
  type ServiceInstallLifecycleHandle,
  type StartEvidence,
} from "../service/install-lifecycle";
import { createMacSwapLifecycle } from "../service/mac-swap-lifecycle";
import { releasedHostUpdateShutdown } from "../service/platforms/required-cooperative-stop";
import type { ServiceRegistrationWarning } from "../service/registration-owner";
import {
  purgeHostStage,
  reconcileHostStageWithAttempt,
  requireSafeStageMutation,
} from "./stage-reconcile";
import { refuseOlderHostWhileDataMoved } from "./moved-data-root-guard";
import {
  commitInstallFromSource,
  currentInstallPlatform,
  type InstallPhaseHooks,
} from "./install";
import { damagedProgramError } from "./extract";
import { hashFileSha256 } from "./sha256";
import { readExtractedStoreFormats } from "./version-sidecar";

// `host apply` promotes the single-slot staged tree over the
// current install: no download, no extraction - the stage was already
// verified by `host download`. The stop -> swap -> start tail is
// `commitInstallFromSource` (installer/install.ts), shared with
// `installHost`.
//
// Concurrency: like `installHost`, this assumes the caller already holds
// the environment's `cli-lock` (see `commands/host-apply.ts`) - reconcile,
// the record reads, the no-op/busy checks, and the commit all run inside
// one lock span through the final idle decision and disruptive step.

export interface ApplyHostOptions {
  readonly environment: Environment;
  /** The command a home the service does not run is refused as. */
  readonly command: "host apply" | "host update";
  // Desktop receives this from its off-lane registry eligibility pass. The
  // value is checked after reconcile, while the caller holds cli-lock.
  // Null means "no fingerprint pin" - callers state that explicitly.
  readonly expectedStageFingerprint: string | null;
  /**
   * The version the caller resolved and CONFIRMED before it waited for the
   * lock - `host update --version X` from a Settings click that validated
   * X's catalog entry against this host's CLI floor and asked the user
   * about X. The stage is shared and the wait is unlocked: a `host
   * download Y` promoted in between leaves Y where X was, and the
   * fingerprint pin above is `null` on that path. Committing Y would
   * install a version nobody confirmed and no floor was checked for. A
   * differing stage is `stage-version-mismatch`, decided before the busy
   * gate and before `onWillCommitStaged`, so nothing is announced or
   * disturbed for it. `null` for an implicit "latest": a newer stage
   * another promoter left is then the better answer to the same request.
   * Compared as a string, not through `compareHostVersions`: both sides
   * are the catalog entry's own `version` (the staged record copies it,
   * the caller resolved it), so this pins the ARTIFACT - build metadata
   * included - not the release it belongs to.
   */
  readonly expectedStagedVersion: string | null;
  readonly force: boolean;
  readonly shutdown?: UpdateShutdownOptions;
  readonly requireCooperativeResume?: true;
  readonly reportPostSwapDeferralInResult?: true;
  // Internal/hidden (desktop-owned packaged-macOS path): skips the busy
  // check AND the service stop/start lifecycle entirely, unless `macSwap` is
  // given. Rejected on Windows, where the service stop is load-
  // bearing for releasing file handles the rename needs.
  readonly noService: boolean;
  /** With `noService`: refuse a busy host, and restart an idle one around the swap. */
  readonly macSwap?: MacSwapAdmission;
  /**
   * Who asked: `--lifecycle-origin`, as `host/update-mutation.ts`'s facade
   * received it. Under `desktop`, a foreground run (a `traycer host start` in
   * a terminal) refuses the apply before the busy gate
   * (`refuseDesktopDisruptionOfForegroundRun`).
   */
  readonly lifecycleOrigin: HostStartOrigin;
  readonly onProgress: (info: ProgressInfo) => void;
  /** See `commitInstallFromSource` for the final-actuator contract. */
  readonly verifyMutationCapability: () => Promise<void>;
  /**
   * Published immediately before a lifecycle-controlled OS service launch.
   * A parent contender supplies this one-shot supervisor adoption proof so
   * `host start` does not deadlock trying to reacquire the same outer lock.
   */
  readonly publishHostStartAdoption?: HostStartAdoptionPublisher;
  /**
   * Called once this function has committed to the disruptive half: after
   * reconcile has settled what is staged (it deletes stale stages and
   * restores an aside left by a crashed promoter, so what the caller read
   * before this call is not what is applied), after the no-op and
   * fingerprint decisions, and after the busy gate where one runs (`force`
   * and `noService` skip it) - with the version of the stage about to be
   * committed. `host update` takes ownership of its progress marker here; a
   * no-op, a fingerprint or version mismatch and a busy refusal never reach
   * it, so nothing is announced for work that does not happen. `null` for
   * a caller with nothing to announce (`host apply`).
   */
  readonly onWillCommitStaged:
    | ((stagedVersion: string) => Promise<void>)
    | null;
  /**
   * The disruption boundary: runs once the commit's pre-stop (or, when the
   * lifecycle decides not to stop, pre-swap) mutation-capability check has
   * passed and immediately before that actuator - the first point at which
   * this call can have disturbed the running host. A failure BEFORE it (a
   * status probe that throws, a refused authority, a busy refusal) left the
   * host as it was; `host update` uses that to restore a progress marker it
   * took over instead of stamping its own failure over another updater's
   * live record. Reported by the actuators
   * (`CreateServiceInstallLifecycleOptions.onWillStopHost`,
   * `CommitInstallFromSourceOptions.onWillSwap`), never inferred from the
   * `service-stop` / `swap` progress lines, which precede those checks.
   * `null` for a caller not tracking it.
   */
  readonly onWillDisruptHost: (() => void) | null;
  /**
   * `--accept-store-format-loss`, for the store-format floor this function
   * runs against the STAGED version before the busy gate and the stop.
   *
   * A stage older than the install is not the ordinary case - reconcile's
   * stale-or-equal rule removes a comparable `staged <= installed` stage
   * before this function reads one - but an INCOMPARABLE pair survives that
   * rule by design, and an incomparable pair cannot prove the move is an
   * upgrade. The gate evaluates those rather than assuming, and refuses what
   * it cannot clear. (A stage whose version is not on the release ladder AND
   * declares nothing is the one case it stands aside for; see
   * `storeFloorApplicability`.)
   *
   * There is no manifest entry to read on this path - a stage carries the
   * catalog's `version`, not its `storeFormats` - so the target is resolved
   * from the archive's OWN declaration (its extracted `version.json`) and
   * otherwise from the fixed table. Both are local reads, which is what keeps
   * this gate cheap: nothing here goes to the network.
   */
  readonly acceptStoreFormatLoss: boolean;
  /**
   * The two swap barriers, threaded into the lifecycle this function builds
   * internally so a caller reaches them without duplicating the apply path
   * or its contender wrapper (`host/update-mutation.ts`).
   *
   * They sit BESIDE `onWillCommitStaged` and `onWillDisruptHost`, not in
   * place of either, and they answer a different question. The first two are
   * ANNOUNCEMENTS aimed at the progress marker - "work is about to start",
   * "the host may now be disturbed" - and neither may fail the apply. These
   * two are RECORD ADVANCES: `hooks.beforeSwapCommit` runs after the
   * cooperative stop SUCCEEDED and before the swap, `hooks.afterSwap` after
   * it, and each is a durable write the attempt executor must land before
   * the next irreversible step.
   *
   * `onWillCommitStaged` precedes lifecycle creation. The disruption
   * callback's timing depends on the stop path. A rejected stop skips both
   * swap hooks.
   * Callers driving no attempt record pass `NO_INSTALL_PHASE_HOOKS`.
   */
  readonly hooks: InstallPhaseHooks;
}

// The facts `createServiceInstallLifecycle` observed around the swap -
// mirrors the same family of facts `host ensure`'s `serviceLifecycle`
// payload already reports (Tech Plan: "Attested generation in results"),
// so a caller (the controller, or `host update`'s legacy-projection
// compat boundary) can attribute readiness without re-deriving it.
// `postSwapError` stays a sibling on `ApplyHostOutcome` itself, not
// nested here, matching this function's existing no-rollback contract.
export interface ApplyServiceLifecycleFacts {
  readonly macSwapAction?: "start-installed" | "leave-running";
  readonly priorServiceState: ServiceState;
  readonly stoppedBeforeSwap: boolean;
  readonly postSwapAction: "restart" | "start" | "install" | "none";
}

export type ApplyHostOutcome =
  | {
      // The ONLY reachable no-op path: reconcile (this function's own
      // first step) already deletes a `comparable staged <= installed`
      // stage via its own "stale-or-equal-version" deletion rule before
      // this function ever reads it - so a distinct "not newer" no-op
      // branch here would be unreachable dead code, not a second real
      // outcome. See stage-reconcile.ts's `evaluateStageForDeletion`.
      readonly outcome: "no-op";
      readonly installedVersion: string;
    }
  | {
      readonly outcome: "applied";
      readonly record: HostInstallRecord;
      readonly previous: HostInstallRecord | null;
      // True means the
      // start was REQUESTED and the request was accepted - NOT that the host
      // is serving: `launchctl kickstart` returns as soon as launchd accepts,
      // so an unspawnable job answers success. Nothing here probes health;
      // `host update` does, and `host status` answers it directly.
      readonly runningActivated: boolean;
      // The attested, committed canonical install-generation fingerprint -
      // read from the record this call itself just wrote, never a later
      // disk re-read, so callers never race a subsequent mutation.
      readonly installGeneration: string;
      // `null` iff `--no-service` built no lifecycle at all - apply
      // has no service facts to report, not a synthesized "not-installed"
      // guess.
      readonly serviceLifecycle: ApplyServiceLifecycleFacts | null;
      // Non-null iff the post-swap start/restart threw. Per the Tech
      // Plan's no-rollback contract, this is a WARNING alongside a
      // successful "applied" outcome, never a thrown error - "installed,
      // not converged", never "update ready".
      readonly postSwapError: string | null;
      readonly startEvidence?: StartEvidence | undefined;
      // A strict stop succeeded but the service declined the relaunch.
      readonly postSwapDeferred?: true;
      // Non-null iff the post-swap re-registration finished without starting
      // the host for a reason that is not a failure - the registration is
      // kept disabled as its owner left it, or is another user's
      // (`ServiceInstallLifecycleState.postSwapWarning`). The bytes are
      // committed and `runningActivated` is false.
      readonly postSwapWarning: ServiceRegistrationWarning | null;
    }
  | {
      readonly outcome: "stage-fingerprint-mismatch";
      readonly installedVersion: string;
      readonly expectedStageFingerprint: string | null;
      readonly actualStageFingerprint: string | null;
    }
  | {
      // The stage holds a version other than the one the caller confirmed
      // (`expectedStagedVersion`). Nothing was consumed, announced or
      // disturbed; the stage is left for its promoter.
      readonly outcome: "stage-version-mismatch";
      readonly installedVersion: string;
      readonly expectedStagedVersion: string;
      readonly actualStagedVersion: string;
    };

export async function checkStagedHostFloor(
  environment: Environment,
  installed: HostInstallRecord,
  staged: HostStagedRecord,
  stagedDir: string,
  acceptStoreFormatLoss: boolean,
): Promise<string> {
  const logger = createCliLogger(environment);
  const installedBuildVersion = installedFloorVersion(installed);
  // The one stage reconcile keeps that is not strictly newer is one it
  // cannot order against the install (a registry build over `local-*`,
  // staged by `host download`): not promoted while the data folder is moved.
  if (staged.source.kind === "registry") {
    refuseOlderHostWhileDataMoved({
      command: "host apply",
      environment,
      installedVersion: installedBuildVersion,
      targetVersion: staged.version,
    });
  }

  // BEFORE the busy gate and before `onWillCommitStaged`: a stage the target
  // could not read is refused with nothing announced, nothing stopped and the
  // stage left exactly where its promoter put it.
  //
  // Unlike the pre-stage gates, this one CAN read the archive's own
  // declaration - the tree is already extracted - so an off-ladder stage is
  // judged here rather than standing aside until the commit tail.
  const stagedRuntimeDir = dirname(join(stagedDir, staged.executablePath));
  // The stage's own stamp outranks the version it was recorded under, unless
  // `floorTargetStamp` withholds it, for the same reason it does at the commit
  // tail: a stage promoted from a local archive carries a `local-…` record
  // version that no table can place, and the sidecar is what names the build.
  // Resolved once and reused as the evidence's `clearedVersion` below, so the
  // tail - which resolves it the same way from the same two values - agrees
  // with this gate by construction.
  const floorTargetVersion = storeFormatFloorBuildVersion(
    floorTargetStamp(staged),
    staged.version,
  );
  await assertHostStoreFormatFloor({
    environment,
    // Both ends: a stage promoted from a signed registry download over an
    // install that was one too keeps the version shortcuts; a local file on
    // either end (an `ensure --from` install records the CLI's version) means
    // the declaration judges.
    targetIdentity: storeFloorTargetIdentity(staged, installed),
    surveyRoots: await resolveChatStoreSurveyRoots(environment),
    targetVersion: floorTargetVersion,
    publishedStoreFormats: null,
    declaredStoreFormats: await readExtractedStoreFormats(
      stagedRuntimeDir,
      environment,
      logger,
    ),
    installedVersion: installedBuildVersion,
    // Read off the tree that is actually installed, not looked up: `host
    // apply` runs on a machine whose install may be build-stamped, and the
    // table cannot place one of those - so without this the short-circuit is
    // missed and even a forward apply walks every epic.
    installedStoreFormats: await readExtractedStoreFormats(
      dirname(installed.executablePath),
      environment,
      logger,
    ),
    provenance: {
      installed: installedProvenanceOf(installed),
      // The promoted stage's record names no manifest entry.
      targetEntry: null,
      sameArchive: isSameArchive(staged.archiveSha256, installed.archiveSha256),
    },
    acceptStoreFormatLoss,
    site: "host apply",
    logger,
  });
  return floorTargetVersion;
}

export async function applyHost(
  opts: ApplyHostOptions,
): Promise<ApplyHostOutcome> {
  const logger = createCliLogger(opts.environment);

  if (opts.noService && currentInstallPlatform() === "win32") {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message: "host apply: --no-service is not supported on Windows",
      details: { environment: opts.environment },
      exitCode: 1,
    });
  }

  const reconciliation = await reconcileHostStageWithAttempt(
    opts.environment,
    opts.verifyMutationCapability,
    "newest-whole",
  );

  const installed = await readHostInstallRecord(opts.environment);
  if (installed === null) {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_NOT_INSTALLED,
      message: `host apply: no host installed for environment=${opts.environment}; run 'traycer host install' first`,
      details: { environment: opts.environment },
      exitCode: 1,
    });
  }

  // Only a completed reconciliation has ruled out stale or invalid stages.
  await requireSafeStageMutation(opts.environment, reconciliation);
  const staged = await readHostStagedRecord(opts.environment);
  const expectedStageFingerprint = opts.expectedStageFingerprint;
  if (
    expectedStageFingerprint !== null &&
    (staged === null || staged.stageId !== expectedStageFingerprint)
  ) {
    logger.info("Host apply rejected a replaced staged handoff", {
      environment: opts.environment,
      expectedStageFingerprint,
      actualStageFingerprint: staged?.stageId ?? null,
    });
    return {
      outcome: "stage-fingerprint-mismatch",
      installedVersion: installed.version,
      expectedStageFingerprint,
      actualStageFingerprint: staged?.stageId ?? null,
    };
  }
  if (staged === null) {
    logger.info("Host apply found nothing staged", {
      environment: opts.environment,
    });
    return { outcome: "no-op", installedVersion: installed.version };
  }
  if (
    opts.expectedStagedVersion !== null &&
    staged.version !== opts.expectedStagedVersion
  ) {
    logger.info(
      "Host apply rejected a stage naming a version other than the one requested",
      {
        environment: opts.environment,
        expectedStagedVersion: opts.expectedStagedVersion,
        actualStagedVersion: staged.version,
      },
    );
    return {
      outcome: "stage-version-mismatch",
      installedVersion: installed.version,
      expectedStagedVersion: opts.expectedStagedVersion,
      actualStagedVersion: staged.version,
    };
  }
  const stagedDir = hostStagedDir(opts.environment);
  const floorTargetVersion = await checkStagedHostFloor(
    opts.environment,
    installed,
    staged,
    stagedDir,
    opts.acceptStoreFormatLoss,
  );

  // Past every no-op decision and BEFORE the busy gate, `--force` included: a
  // desktop apply never stops a host a person started in a terminal, and a
  // busy probe here would only turn that refusal into a busy prompt whose
  // `--force` answer kills it. The stage stays where it is for the next apply.
  // The Mac admission below checks foreground ownership itself.
  if (!opts.noService) {
    await refuseDesktopDisruptionOfForegroundRun(
      "host apply",
      opts.environment,
      opts.lifecycleOrigin,
    );
  }
  if (!opts.noService && !opts.force) {
    await assertHostNotBusy(opts.environment);
  }
  await opts.macSwap?.admit();
  await requireRoomToSwitch(opts, staged);
  await requireStagedProgram(opts, staged);
  if (opts.onWillCommitStaged !== null) {
    await opts.onWillCommitStaged(staged.version);
  }

  // Work can arrive after the idle probe. A resume needs an acknowledged
  // stop even for a compatible host. Keep the process binding for older hosts.
  let shutdown = opts.shutdown;
  if (shutdown === undefined && !opts.noService && !opts.force) {
    shutdown = await releasedHostUpdateShutdown(opts.environment);
    if (opts.requireCooperativeResume === true) {
      shutdown ??= { shutdownMode: "require-cooperative" };
    }
  }
  // Apply updates an existing install and never bootstraps a registration.
  let lifecycleHandle: ServiceInstallLifecycleHandle | null = null;
  if (opts.macSwap !== undefined) {
    lifecycleHandle = createMacSwapLifecycle({
      environment: opts.environment,
      command: opts.command,
      stagedUpdate: true,
      admission: opts.macSwap,
      onWillStopHost: opts.onWillDisruptHost,
    });
  } else if (!opts.noService) {
    lifecycleHandle = createServiceInstallLifecycle({
      environment: opts.environment,
      command: opts.command,
      bootstrap: null,
      // A busy Desktop-managed host can still deny a cooperative stop
      // unless the stop itself receives `force`.
      force: opts.force,
      stagedUpdate: true,
      ...(shutdown === undefined ? {} : { shutdown }),
      ...(opts.reportPostSwapDeferralInResult === true
        ? { reportPostSwapDeferralInResult: true }
        : {}),
      onWillStopHost: opts.onWillDisruptHost,
      hooks: opts.hooks,
    });
  }
  if (lifecycleHandle !== null && opts.publishHostStartAdoption !== undefined) {
    lifecycleHandle.lifecycle.setHostStartAdoptionPublisher?.(
      opts.publishHostStartAdoption,
    );
  }

  const { record, previous } = await commitInstallFromSource({
    freshWindowsSlot: false,
    environment: opts.environment,
    sourceDir: stagedDir,
    onMissingRuntime: () => discardIdentifiedStage(opts, staged),
    executablePath: join(stagedDir, staged.executablePath),
    executableSha256: staged.executableSha256,
    version: staged.version,
    runtimeVersion: staged.runtimeVersion,
    acquiredFromLocalSource: false,
    source: staged.source,
    archiveSha256: staged.archiveSha256,
    signatureVerifiedAt: staged.signatureVerifiedAt,
    signatureKeyId: staged.signatureKeyId,
    sizeBytes: staged.sizeBytes,
    onProgress: opts.onProgress,
    lifecycle: lifecycleHandle?.lifecycle ?? null,
    onCommitted: () => {},
    // Apply only ever moves FORWARD (the stage is newer than the install), so
    // it records no version hold at the swap boundary.
    onSwapCommitted: null,
    verifyMutationCapability: opts.verifyMutationCapability,
    onWillSwap: opts.onWillDisruptHost,
    // The gate above cleared exactly these bytes, under the same lock, with
    // no transfer in between - so the commit tail's re-check is the same
    // question with the same answer, and pays only for the version it already
    // resolved.
    targetRegistryEntry: null,
    storeFormatFloor: {
      clearedVersion: floorTargetVersion,
      publishedStoreFormats: null,
      acceptStoreFormatLoss: opts.acceptStoreFormatLoss,
      site: "host apply",
    },
  });

  // The lifecycle reports ordinary start failures in the result. A strict
  // executor can also receive a typed deferral after placement so it can
  // record the pending activation. Neither path rolls back the swap.
  const postSwapError = lifecycleHandle?.state.postSwapError ?? null;
  const postSwapWarning = lifecycleHandle?.state.postSwapWarning ?? null;
  // A re-registration kept disabled (or refused as another user's) started
  // nothing, so it activated nothing either.
  const runningActivated =
    lifecycleHandle !== null &&
    postSwapError === null &&
    postSwapWarning === null &&
    lifecycleHandle.state.postSwapAction !== "none";
  const serviceLifecycle: ApplyServiceLifecycleFacts | null =
    lifecycleHandle === null
      ? null
      : {
          priorServiceState: lifecycleHandle.state.priorState,
          ...(lifecycleHandle.state.macSwapAction
            ? { macSwapAction: lifecycleHandle.state.macSwapAction }
            : {}),
          stoppedBeforeSwap: lifecycleHandle.state.stoppedBeforeSwap,
          postSwapAction: lifecycleHandle.state.postSwapAction,
        };

  // Encode the record directly so the fingerprint matches relaunch admission
  // and parked claims byte for byte, even as identity fields change.
  const installGeneration = encodeInstallGeneration(record);

  logger.info("Host apply completed", {
    environment: opts.environment,
    version: record.version,
    previousVersion: previous?.version ?? null,
    runningActivated,
    hasPostSwapError: postSwapError !== null,
  });

  return {
    outcome: "applied",
    record,
    previous,
    runningActivated,
    installGeneration,
    serviceLifecycle,
    postSwapError,
    ...(opts.command === "host update" && lifecycleHandle?.state.startEvidence
      ? { startEvidence: lifecycleHandle.state.startEvidence }
      : {}),
    ...(lifecycleHandle?.state.postSwapDeferred === true
      ? { postSwapDeferred: true as const }
      : {}),
    postSwapWarning,
  };
}

async function discardIdentifiedStage(
  opts: ApplyHostOptions,
  staged: HostStagedRecord,
): Promise<void> {
  // A null fingerprint is an unconditional purge. A legacy stage cannot
  // prove that the download still on disk is the one we checked.
  if (!staged.stageId) return;
  await purgeHostStage(
    opts.environment,
    staged.stageId,
    opts.verifyMutationCapability,
  );
}

/**
 * Refuses, with the host still running, a switch its disk has no room for.
 * Discard an identified stage to free room for the next download. The
 * refusal names what that try needs, because it starts from the download.
 */
async function requireRoomToSwitch(
  opts: ApplyHostOptions,
  staged: HostStagedRecord,
): Promise<void> {
  const hostHome = hostHomeDir(opts.environment);
  const freeBytes = await volumeFreeBytes(hostHome);
  if (freeBytes === null || freeBytes >= hostSwitchRoomBytes(staged.sizeBytes))
    return;
  await discardIdentifiedStage(opts, staged);
  throw await diskFullRefusal(
    hostHome,
    hostPackageRoomBytes(staged.sizeBytes, 0),
  );
}

/**
 * Refuses, with the host still running, a stage whose program is no longer the
 * one its record attests to. Discard an identified stage so the next try
 * can download it again.
 */
async function requireStagedProgram(
  opts: ApplyHostOptions,
  staged: HostStagedRecord,
): Promise<void> {
  if (staged.executableSha256 === null) return;
  const path = join(hostStagedDir(opts.environment), staged.executablePath);
  try {
    if ((await hashFileSha256(path, null)) === staged.executableSha256) return;
  } catch (error) {
    if (!isNoFileError(error)) throw error;
  }
  await discardIdentifiedStage(opts, staged);
  throw damagedProgramError(path);
}
