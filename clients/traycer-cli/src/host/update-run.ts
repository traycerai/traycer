import { randomUUID } from "node:crypto";
import {
  compareHostVersions,
  isValidHostVersion,
} from "@traycer-clients/shared/host-version/compare-host-versions";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import { hostUpdateFailureMessage } from "@traycer-clients/shared/host-update/store-format-refusal-copy";
import {
  activeSinceAnotherBoot,
  attemptIdentityOf,
  deriveAttemptLiveness,
  isParkedPhase,
  probeAttemptHolder,
  RECOMMENDED_ATTEMPT_STALENESS_MS,
  writeHostUpdateLastAttempt,
  decideLegacyMarkerConcurrency,
  isTerminalPhase,
  readUpdateAttemptRecord,
  sameAttemptIdentity,
  type AttemptAdvance,
  type AttemptClaimRefresh,
  type HostUpdateAttemptClaimBaseline,
  type HostUpdateAttemptContinuation,
  type HostUpdateAttemptIdentity,
  type HostUpdateAttemptPhase,
  type HostUpdateAttemptProgress,
  type HostUpdateAttemptRead,
  type HostUpdateAttemptRecord,
  type AttemptHolderEvidence,
  type HostUpdateAttemptOutcome,
  type HostUpdateLastAttempt,
  type HostUpdateTrigger,
  type UpdateMutationCapability,
  decideHostStampPolicy,
  HOST_START_STAMP_FLOOR,
} from "@traycer-clients/shared/host-update";
import { baseDispatchAckReason } from "@traycer/protocol/config/host-update-ack-reason";
import { HOST_UPDATE_REFUSES_RPC_CODE } from "@traycer/protocol/config/host-update-attempt";
import { isProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import { installHostDowngradeInSegment } from "../commands/host-update-downgrade";
import { refuseDesktopDisruptionOfForegroundRun } from "./foreground-host-run";
import type { ApplyHostOutcome } from "../installer/apply";
import {
  downloadAndStageHostInSegment,
  resolveUpdatePlan,
  type HostDownloadOutcome,
  type HostUpdatePlan,
  type HostUpdatePlanIdentity,
  type StageMaintenanceContenderOptions,
} from "../installer/download-stage";
import type { ILogger } from "../logger";
import {
  readHostInstallRecord,
  type HostInstallRecord,
} from "../manifest/host-install";
import {
  observeHostStage,
  readHostStagedRecord,
  unreadableStageEvidenceError,
  type HostStagedRecord,
  type ObservedHostStage,
} from "../manifest/host-staged";
import type { RegistryClient } from "../registry";
import type { Environment } from "../runner/environment";
import { CLI_ERROR_CODES, CliError, cliError } from "../runner/errors";
import type { ProgressInfo } from "../runner/output";
import {
  createServiceController,
  serviceLabelFor,
  type UpdateShutdownOptions,
} from "../service";
import { noteStopTargetProgress } from "../service/stop-target";
import { supportsCooperativeStop } from "../service/cooperative-stop-capability";
import { assertHostNotBusy } from "./busy-check";
import { readHostPidMetadata } from "./pid-metadata";
import {
  refuseUpdateOverUnstartableService,
  unstartableOriginServiceError,
} from "./update-service-unstartable";
import {
  capturePublishedUpdateOrigin,
  checkUpdateOrigin,
  type UpdateResumeOrigin,
} from "./update-origin-binding";
import type { ServiceRegistrationWarning } from "../service/registration-owner";
import { getPublishedProcessIdentityVerdict } from "../store/process-identity";
import { hostHomeDir } from "../store/paths";
import { LAUNCHD_THROTTLE_INTERVAL_SECONDS } from "../service/spawn-edge-bounds";
import {
  installDispatchAckStamper,
  type DispatchAckStamper,
} from "./update-dispatch-ack";
import {
  createUpdateProgressMarkerIfAbsent,
  deleteUpdateProgressMarkerIfUnchanged,
  progressRecord,
  readUpdateProgressMarker,
  updateProgressRecordWrittenByThisProcess,
  replaceUpdateProgressMarkerIfUnchanged,
  sameProgress,
  updateProgressRecordHasProvenLiveWriter,
  type ConditionalMarkerDelete,
  type ConditionalMarkerReplace,
  type HostUpdateProgress,
} from "./update-progress-marker";
import {
  retireLocalActivationPark,
  runDesktopStagedApply,
  runLocalAttemptExecutorSegment,
  type DesktopStagedApply,
  type RunStagedHostApply,
  type AdvanceExecutorSegment,
  NO_UPDATE_EXECUTOR_FAULTS,
  type ExecutorClaimOutcome,
  type ExecutorClaimSelection,
  type ExecutorSegmentOutcome,
  type CompleteExecutorSegment,
  type ExecutorCompletionOutcome,
} from "./update-executor";
import {
  describeUpdateLockHolder,
  updateLockBusyMessage,
  withCliAttemptMutation,
  withCliUpdateContender,
  type WithCliAttemptExecutorOptions,
  type WithCliUpdateContenderOptions,
} from "./update-contender";
import { errorFacts, outcomeOfThrow } from "./update-last-attempt";
import {
  applyHostWithAttempt,
  relaunchHostAfterRestartWithAttempt,
  stopHostForRestartWithAttempt,
} from "./update-mutation";
import {
  observeAttemptRecoveryEvidence,
  type AttemptRecoveryEvidenceObservation,
} from "./update-recovery-evidence";
import { VERIFY_BUDGET_MS } from "./update-budget";
import { dropStageOfCutOffUpdate } from "./cut-off-update";
import { currentInstallPlatform } from "../installer/install";

export function runStagedHostApplyWithAttempt(
  options: WithCliUpdateContenderOptions,
  desktopStaged: DesktopStagedApply | null,
  apply: RunStagedHostApply,
): Promise<ApplyHostOutcome> {
  return desktopStaged === null
    ? withCliUpdateContender(options, (capability) =>
        apply(capability, false, false),
      )
    : runDesktopStagedApply(options, desktopStaged, apply);
}

export async function deferDesktopActivation(
  environment: Environment,
  expected: HostUpdateAttemptIdentity,
  installGeneration: string,
  mode: "activate" | "automatic-apply",
): Promise<"cancelled" | "moved"> {
  const outcome = await retireLocalActivationPark(
    environment,
    expected,
    installGeneration,
    mode,
  );
  return outcome?.kind === "committed" ? "cancelled" : "moved";
}

// The schema-v2 executor owns decisions, writes and service actions so all
// arms share one selector, record writer and ACK settlement. The command
// parses arguments, formats `LegacyHostUpdateResult` and renders the summary.
//
//   plan   - ADVISORY, intent-shaped, no lock, no record. `install` resolves
//            the registry; `activate` reads local evidence only; `continue`
//            touches the registry only for a downgrade re-download.
//   select - AWAITED under the contender lock, before the first write. It is
//            the only place a run may read live evidence and still be able to
//            say "nothing to do": the plan runs where both facts can still
//            move, and `execute` runs after a phase is already written.
//   arm    - one writer owns every record write; the installer's own hook
//            interface supplies the phase barriers.
//   ACK    - stamped on EVERY exit, `claimed` from the executor's own
//            acknowledgement boundary and `no-attempt {reason}` otherwise.
//
// Mirror record writes to `update-progress.json` for one compatibility
// release. Older hosts can display this coarse marker in preference
// to the attempt record.

/** Only `activate` and `continue` can bind an attempt on argv. */
export type HostUpdateBoundIntent = "activate" | "continue";

export interface HostUpdateOriginBindingArgs {
  readonly pid: string | null;
  readonly startIdentity: string | null;
}

// The first settlement wins, even if projection later throws. A rejected
// nonce cannot come from our resolver and leaves no correlation for an ACK.
// Commander accepts empty targets and unpaired intent flags. Validate after
// installing the stamper so the dispatcher gets a refusal instead of timing
// out with `dispatch-indeterminate`.

/** Everything the run decides from, all of it from ARGV or the process env. */
export interface HostUpdateRunArgs {
  readonly environment: Environment;
  readonly logger: ILogger;
  readonly onProgress: (info: ProgressInfo) => void;
  /**
   * Said once, before the wait, when another update holds the lock. A separate
   * channel from `onProgress` because a person who passed `--no-progress` is
   * still owed the reason their command is sitting there.
   */
  readonly onUpdateLockWait: (notice: string) => void;
  /** `null` is the real budget; a test pin, like `verifyBudgetMs`. */
  readonly lockWaitMs: number | null;
  /** `null` stages the latest registry version; an explicit value is a pin. */
  readonly versionRequest: string | null;
  readonly desktopActivation?: {
    readonly installGeneration: string;
    readonly hostCurrent: () => Promise<boolean>;
    readonly onParked: (identity: HostUpdateAttemptIdentity) => void;
  };
  readonly allowDowngrade: boolean;
  readonly force: boolean;
  readonly requireCooperativeStop?: true;
  /**
   * `--accept-store-format-loss`: land the target even when a chat store on
   * this machine is stamped in a format it cannot read.
   *
   * Rides beside `allowDowngrade` and never inside it. `--allow-downgrade`
   * authorizes a move to an older VERSION, which is an ordinary supported
   * operation; this authorizes the DATA loss a particular such move would
   * cause, which is not. Nor is it implied by `--force`, which authorizes
   * interrupting live work.
   */
  readonly acceptStoreFormatLoss: boolean;
  readonly ackNonce: string | null;
  /**
   * The bound intent, from ARGV only (Plan D16). Never read from the
   * environment: an intent is AUTHORITY and must fail closed on a CLI that
   * cannot honour it, which only an argv option a pre-cutover parser rejects
   * can do. The trigger is provenance and rides the env for the opposite
   * reason - it must keep working on every CLI.
   */
  readonly intent: string | null;
  /** The attempt a bound intent is bound to; required with `intent`. */
  readonly expectAttempt: string | null;
  /**
   * The other two thirds of the identity the DISPATCHER observed, raw from
   * argv (P1 window B).
   *
   * `attemptId` alone does not identify a park. An attempt that advances and
   * parks AGAIN keeps its id and moves its generation/sequence, so a bound
   * verb dispatched against park N still matches park N+1 and resumes work
   * the user never saw. These carry the position, so the CLI can tell the two
   * apart.
   *
   * Raw strings, validated in the run body: Commander accepts anything here,
   * and a refusal has to happen where it can be reported as a CLI error.
   * Both or neither, and only with a bound `intent`.
   */
  readonly expectGeneration: string | null;
  readonly expectSequence: string | null;
  readonly originBindingArgs?: HostUpdateOriginBindingArgs;
  /** Test seam, as `DownloadAndStageHostOptions.registryClient`. */
  readonly registryClient: RegistryClient | null;
  /** `null` uses the production evidence-loop budget. */
  readonly verifyBudgetMs: number | null;
  /** `null` uses the production evidence-loop poll interval. */
  readonly verifyPollIntervalMs: number | null;
}

export interface LegacyHostUpdateServiceLifecycle {
  readonly priorServiceState: "running" | "stopped" | "not-installed";
  readonly stoppedBeforeSwap: boolean;
  readonly postSwapAction: "restart" | "start" | "install" | "none";
  readonly postSwapError: string | null;
}

/**
 * `host update`'s `--json` payload: a deliberate LEGACY-COMPAT projection, not
 * the executor's internals. Desktop's `projectInstallResult` reads this flat
 * shape and silently degrades every missing field to a fallback, so a shape
 * change here is invisible at the boundary and must not happen by accident.
 */
export interface LegacyHostUpdateResult {
  readonly version: string;
  readonly installedAt: string;
  readonly executablePath: string;
  readonly source: HostInstallRecord["source"];
  readonly archiveSha256: string | null;
  readonly signatureKeyId: string;
  readonly sizeBytes: number;
  readonly previousVersion: string | null;
  readonly serviceLifecycle: LegacyHostUpdateServiceLifecycle;
}

export interface HostUpdateRunOutcome {
  readonly legacy: LegacyHostUpdateResult;
  /**
   * The ACK reason when the selector declined the work, `null` when an attempt
   * actually ran. The shell renders it; the dispatching host reads the same
   * value out of the ACK file.
   */
  readonly releasedReason: string | null;
  /**
   * The non-release version a live host was publishing when this run decided
   * to leave it alone, or `null` when no arm made that decision (D-51). The
   * shell renders it; a machine reader gets the same string here rather than
   * having to parse the sentence.
   */
  readonly foreignRuntimeVersion: string | null;
  /**
   * Only a release reports the live version here. It can leave the host
   * stopped (`null`) even when `legacy.version` names installed bytes.
   * Executed arms report through their own result and leave this `null`.
   */
  readonly runningVersion: string | null;
  /**
   * `true` when the activation arm's restart brought up a host that was NOT
   * running - the `no-live-host` reading under its lock - rather than
   * replacing a live one. An explicit fact, because the legacy projection
   * cannot express it: `previousVersion === version` holds for that run, and
   * ALSO for a genuine restart of a live host whose published version equals
   * the catalog version while its runtime stamp does not (the runtime-stamp
   * domain in `classifyActivationAgainst` reads that as debt). The shell
   * renders the two differently, and inferring the first from version
   * equality mislabels the second.
   */
  readonly startedStoppedHost: boolean;
}

// Matches `projectInstallResult`'s own fallback when `serviceLifecycle` is
// absent - used whenever this run took no service action at all.
const NO_SERVICE_ACTION_LIFECYCLE: LegacyHostUpdateServiceLifecycle = {
  priorServiceState: "not-installed",
  stoppedBeforeSwap: false,
  postSwapAction: "none",
  postSwapError: null,
};

/** Provenance (Plan D11). Unknown values are treated as absent. */
const TRIGGER_ENV_VAR = "TRAYCER_HOST_UPDATE_TRIGGER";

const CONTENDER_WAIT_MS = 30_000;
const CONTENDER_POLL_INTERVAL_MS = 100;
/**
 * Slower than the lock's own poll: each reading proves the holder alive, which
 * is a `tasklist` spawn on Windows, and a person is the only one waiting.
 */
const LOCK_WAIT_POLL_INTERVAL_MS = 1_000;

// The supervisor sizes its admission wait from VERIFY_BUDGET_MS in
// update-budget.ts so it can outlast a healthy verify leg.
const VERIFY_POLL_INTERVAL_MS = 500;
/**
 * A refusal can still reflect credential rotation, even after a retry. Before
 * the target is healthy, stop on a second consecutive refusal a poll later
 * (500 ms by default).
 */
const VERIFY_REFUSAL_STREAK_TO_STOP = 2;

/**
 * Reserve the full wait for a start still in progress. After a start error
 * another actor could start the host promptly, but launchd can also relaunch
 * it under `KeepAlive{SuccessfulExit:false}`. That respawn is throttled.
 * Use the plist's `ThrottleInterval` to avoid drift and allow extra time
 * for startup and a reply once launchd permits the respawn.
 */
const VERIFY_START_ERROR_MARGIN_MS = 8_000;
const VERIFY_BUDGET_AFTER_START_ERROR_MS =
  LAUNCHD_THROTTLE_INTERVAL_SECONDS * 1_000 + VERIFY_START_ERROR_MARGIN_MS;

/**
 * The verify budget, as a pure function so the choice is testable without a
 * wall clock.
 *
 * `override` is the test/caller pin and stays authoritative, but it is a
 * CEILING rather than a replacement when the start errored: a suite that pins
 * a 60 s budget must not thereby re-acquire the 45 s wait this exists to cut,
 * and one that pins 50 ms must keep its 50 ms.
 */
export function verifyBudgetFor(
  postSwapError: string | null,
  override: number | null,
): number {
  const base = override ?? VERIFY_BUDGET_MS;
  return postSwapError === null
    ? base
    : Math.min(base, VERIFY_BUDGET_AFTER_START_ERROR_MS);
}

/** Download ticks coalesce below these thresholds (CLI wiring, "One writer"). */
const PROGRESS_MIN_INTERVAL_MS = 500;
const PROGRESS_MIN_PERCENT_DELTA = 1;

export async function runHostUpdate(
  args: HostUpdateRunArgs,
  env: Readonly<Record<string, string | undefined>>,
): Promise<HostUpdateRunOutcome> {
  // The host uses this guard if the CLI at its resolved path changed after
  // the probe. Leave the attempt and its diagnostic exactly as they stood.
  if (
    args.requireCooperativeStop === true &&
    !supportsCooperativeStop(process.platform)
  ) {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message: "cooperative-stop-unsupported",
      details: null,
      exitCode: 1,
    });
  }
  const { environment, logger } = args;
  const originArgs = args.originBindingArgs;
  const requestsOriginBinding =
    originArgs !== undefined &&
    (originArgs.pid !== null || originArgs.startIdentity !== null);
  const home = hostHomeDir(environment);
  const trigger = triggerFromEnvironment(env);
  const capturesReleasedChannelOrigin =
    args.intent === null && trigger !== "manual" && !requestsOriginBinding;
  const preservesUnclaimedDiagnostic =
    requestsOriginBinding || capturesReleasedChannelOrigin;
  const isVersionPick =
    args.intent === null &&
    trigger === "manual" &&
    args.versionRequest !== null &&
    args.desktopActivation === undefined;
  let contendedVersionPick = false;
  const attempt: RunAttemptFacts = {
    home,
    initiator: trigger,
    targetVersion: args.versionRequest,
    claimedAttemptId: null,
    concluded: null,
  };
  // FIRST, before anything is read or written: a run dispatched with a nonce
  // this build cannot honour has already lost the correlation its caller is
  // waiting on, and discovering that after staging bytes would mean doing
  // destructive work for a dispatch that can only ever report indeterminate.
  // It has no settlement to answer through, so its refusal is recorded here.
  let ack: DispatchAckStamper | null;
  try {
    ack = installDispatchAckStamper(home, args.ackNonce);
  } catch (err) {
    if (args.desktopActivation === undefined && !preservesUnclaimedDiagnostic) {
      await writeHostUpdateLastAttempt(
        home,
        { ...attemptFields(attempt), outcome: "refused", ...errorFacts(err) },
        logger,
      );
    }
    throw err;
  }

  const mirror = createMarkerMirror(environment, logger);
  const writerRef: { current: AttemptRecordWriter | null } = { current: null };
  const onProgress = (info: ProgressInfo): void => {
    // `service-stop` and `swap` precede status and authority checks that
    // can still refuse. Marking disturbance here could overwrite a live
    // writer's marker on refusal. Only the actuators' pre-stop or pre-swap
    // callbacks may mark disturbance, including the activation pre-stop.
    writerRef.current?.progress(downloadTick(info));
    args.onProgress(info);
  };

  // Run-scoped, and deliberately not on the record: the selector reads them
  // under the lock and the arm consumes them there, which is the whole of
  // their lifetime.
  const selection: SelectionFacts = {
    installedUnderLock: null,
    debtReading: null,
    underLockRunningVersion: null,
    lastSeenRunningVersion: null,
    planActivationReading: null,
    foreignRuntimeVersion: null,
    activationStartedStoppedHost: false,
  };

  // An exit can settle before projection throws. Guard the call itself
  // so the error path cannot ask the stamper for a second decision.
  const settlement = createDispatchSettlement(ack, logger);
  // The two settlements below record the public command's outcome and any
  // activation the Desktop handoff actually performed or parked.
  try {
    // Validate inside the try so argument refusals reach the dispatcher.
    refuseEmptyVersionRequest(args.versionRequest);
    const intent: "install" | HostUpdateBoundIntent =
      parseBoundIntent(args.intent, args.expectAttempt) ?? "install";
    // Parsed ONCE, here, beside the intent it qualifies: both are argv
    // authority, and both must be refused before anything is read or written.
    const expectedIdentity = parseBoundExpectedIdentity(args, intent);
    const originBinding = parseOriginBinding(args, expectedIdentity, trigger);
    const expectedPark = originBinding?.expected ?? null;
    if (
      args.requireCooperativeStop === true &&
      (args.force ||
        intent !== "activate" ||
        expectedIdentity === null ||
        args.versionRequest === null)
    ) {
      throw cliError({
        code: CLI_ERROR_CODES.INVALID_ARGUMENT,
        message:
          "host update: --require-cooperative-stop requires an unforced exact bound activation on a supported platform",
        details: null,
        exitCode: 1,
      });
    }

    // Released dispatchers carry the trigger but have no origin argv.
    // Capture once, before planning or waiting can expose a successor.
    const origin = capturesReleasedChannelOrigin
      ? await capturePublishedUpdateOrigin(environment)
      : (originBinding?.origin ?? null);
    if (capturesReleasedChannelOrigin && origin === null) {
      await refuseUpdateOrigin(args, "origin-changed", settlement);
    }

    // Bind a manual retry before a wait or registry lookup can expose a
    // successor attempt for the same release.
    const platform = currentInstallPlatform();
    const beforeWait =
      platform === "win32" &&
      trigger === "manual" &&
      intent === "install" &&
      args.ackNonce === null &&
      args.desktopActivation === undefined
        ? await readUpdateAttemptRecord(home)
        : null;

    // Ahead of the service read and the plan, which can take a slow machine
    // minutes: a person whose update cannot start hears why before any of it.
    contendedVersionPick =
      (await waitOutUpdateLock(args)).waited && isVersionPick;
    // Before the plan, which would count on that stage.
    await dropStageOfCutOffUpdate(environment);
    // The legacy service check updates deferred markers. An origin-guarded
    // child proves eligibility in its first selector with a read-only check.
    const preSwapWarning =
      origin === null
        ? await refuseUpdateOverUnstartableService(
            environment,
            logger,
            "host update",
          )
        : null;
    const pickBasis = isVersionPick
      ? await readVersionPickBasis(home, environment)
      : null;
    let rebuiltVersionPick = false;
    let plan = await resolvePlan(args, intent, selection).then(
      (value): AdvisoryPlan => ({ kind: "resolved", value }),
      (error: unknown): AdvisoryPlan => ({ kind: "failed", error }),
    );
    if (plan.kind === "resolved") {
      attempt.targetVersion =
        planTargetVersion(plan.value) ?? attempt.targetVersion;
    } else if (origin === null) {
      // An unrelated lock holder must not replace the registry error.
      if (
        pickBasis === null ||
        (!contendedVersionPick &&
          !(await versionPickBasisMoved(home, environment, pickBasis)))
      ) {
        throw plan.error;
      }
      contendedVersionPick = true;
    }
    // A continuation that needs a transfer can wait on the registry. Check
    // its origin after that wait, and let ineligibility take priority over
    // advisory plan failures caused by a moved or discarded park.
    const afterPlan = await waitOutUpdateLock(args);
    contendedVersionPick ||= isVersionPick && afterPlan.waited;
    const recovery =
      beforeWait === null
        ? null
        : await preparingUpdate(beforeWait, args.versionRequest, plan);
    const requireEligibleOrigin = async (): Promise<void> => {
      if (origin === null) return;
      const eligibility = await checkUpdateOrigin(environment, origin);
      if (eligibility !== "eligible") {
        await refuseUpdateOrigin(args, eligibility, settlement);
      }
    };
    const segment = await runLocalAttemptExecutorSegment(
      {
        platform,
        contender: executorContenderOptions(environment),
        authorizeCorruptAttemptRepair:
          recovery === null &&
          intent === "install" &&
          args.desktopActivation === undefined
            ? requireEligibleOrigin
            : null,
        ...(recovery === null
          ? {}
          : {
              validateRecoveryEvidence: (
                observation: AttemptRecoveryEvidenceObservation,
              ) => requireStagedUpgrade(recovery, observation),
            }),
        request: async (current) => {
          if (expectedPark !== null) {
            await assertOriginBoundPark(
              args.versionRequest,
              expectedPark,
              current,
              settlement,
            );
          }
          await requireEligibleOrigin();
          if (
            pickBasis !== null &&
            !rebuiltVersionPick &&
            (plan.kind === "failed" ||
              (await versionPickPlanIsStale(
                environment,
                pickBasis,
                plan.value,
                current,
              )))
          ) {
            // The old plan may describe bytes from before the lock winner's
            // swap. Rebuild once while no other executor can change them.
            rebuiltVersionPick = true;
            contendedVersionPick = true;
            selection.planActivationReading = null;
            selection.lastSeenRunningVersion = null;
            plan = {
              kind: "resolved",
              value: await resolvePlan(args, intent, selection),
            };
          }
          if (plan.kind === "failed") throw plan.error;
          if (beforeWait !== null) {
            await checkInterruptedUpdate(
              args,
              current,
              recovery,
              afterPlan.holder,
              plan,
            );
          }
          return selectClaim({
            args,
            intent,
            expectedIdentity,
            trigger,
            hasOriginBinding: originBinding !== null,
            plan: plan.value,
            selection,
            current,
          });
        },
        // This caller performs the activation itself, so a recovered
        // `activate` continuation is handed to `execute` rather than re-parked.
        recoveredActivation: "execute",
        // A dispatcher that named a target still wants it: an interrupted A
        // followed by a request for B completes A and then starts B.
        afterRecovery: "reselect",
        recoveryConclusions: "any",
        nowIso: () => new Date().toISOString(),
        faults: NO_UPDATE_EXECUTOR_FAULTS,
      },
      async (claim) => {
        attempt.claimedAttemptId = claim.identity.attemptId;
        // The claim can differ from the plan: an install landing during the
        // waits above is what an implicit run then activates.
        attempt.targetVersion = claim.record.targetVersion;
        await settlement.claimed(claim);
      },
      async (capability, claim, complete, advance) => {
        if (plan.kind === "failed") throw plan.error;
        return runArm({
          args,
          shutdown:
            args.force && args.requireCooperativeStop !== true
              ? undefined
              : {
                  shutdownMode: "require-cooperative",
                  ...(origin === null ? {} : { expectedShutdownHost: origin }),
                },
          plan: plan.value,
          requireExistingStage: recovery !== null,
          selection,
          mirror,
          writerRef,
          onProgress,
          capability,
          claim,
          complete,
          advance,
          preSwapWarning,
        });
      },
    );
    // Ahead of the projection, which can throw over the attempt it concluded.
    concludeAttempt(attempt, segment);
    const outcome = await projectSegment({
      args,
      settlement,
      selection,
      segment,
    });
    if (
      (!preservesUnclaimedDiagnostic && !contendedVersionPick) ||
      attempt.claimedAttemptId !== null
    ) {
      await recordReturnedAttempt(args, attempt, outcome);
    }
    return outcome;
  } catch (err) {
    await settlement.refused(refusedAckReason(err));
    if (
      (preservesUnclaimedDiagnostic ||
        contendedVersionPick ||
        (isVersionPick &&
          err instanceof CliError &&
          err.code === CLI_ERROR_CODES.CLI_LOCK_BUSY) ||
        args.requireCooperativeStop === true) &&
      attempt.claimedAttemptId === null
    ) {
      throw err;
    }
    // A busy host parks by throwing, so the record is read here too.
    const phase = await claimedPhase(attempt);
    if (
      args.desktopActivation !== undefined &&
      (err instanceof DesktopActivationHostChangedError ||
        (phase !== "waiting-to-activate" && !mirror.disturbed))
    ) {
      throw err;
    }
    const outcome =
      outcomeOfPhase(phase) ??
      outcomeOfThrow(
        err,
        attempt.claimedAttemptId !== null && phase !== "superseded",
      );
    await writeHostUpdateLastAttempt(
      home,
      { ...attemptFields(attempt), outcome, ...errorFacts(err) },
      logger,
    );
    throw err;
  }
}

// ---------------------------------------------------------------------------
// The update lock at entry, and the record of how the run ended
// ---------------------------------------------------------------------------

/**
 * Say who holds the update lock, then wait out the same bounded budget the
 * lock acquisition has.
 *
 * Wait out short holders such as `host ensure` before planning and check again
 * afterward. Planning time does not consume either wait budget.
 *
 * Read-only on purpose: a holder that died reads as `no-holder`, and breaking
 * its lock stays the acquisition's job. The final observation also lets
 * a staged Windows retry refuse an indeterminate holder.
 */
async function waitOutUpdateLock(args: HostUpdateRunArgs): Promise<{
  readonly waited: boolean;
  readonly holder: AttemptHolderEvidence;
}> {
  const home = hostHomeDir(args.environment);
  const probe = (): Promise<AttemptHolderEvidence> =>
    probeAttemptHolder({ hostHomeDir: home, nowMs: Date.now(), cacheTtlMs: 0 });
  const first = await probe();
  if (first.kind !== "holder-live") return { waited: false, holder: first };
  const budgetMs = args.lockWaitMs ?? CONTENDER_WAIT_MS;
  const notice = `${describeUpdateLockHolder(first.holder)}. Waiting up to ${String(Math.ceil(budgetMs / 1_000))} seconds for it to finish; you can also watch 'traycer host status'.`;
  args.logger.info("Host update found the update lock held", {
    environment: args.environment,
    holderReason: first.holder.reason,
  });
  args.onUpdateLockWait(notice);
  const deadline = Date.now() + budgetMs;
  let holder = first.holder;
  while (Date.now() < deadline) {
    await delay(Math.min(LOCK_WAIT_POLL_INTERVAL_MS, deadline - Date.now()));
    const current = await probe();
    if (current.kind !== "holder-live")
      return { waited: true, holder: current };
    holder = current.holder;
  }
  throw cliError({
    code: CLI_ERROR_CODES.CLI_LOCK_BUSY,
    message: updateLockBusyMessage(holder),
    details: { reason: "host-update", holder },
    exitCode: 75,
  });
}

interface RunAttemptFacts {
  readonly home: string;
  readonly initiator: HostUpdateTrigger;
  /** The request, then the plan's, the claim's or the settled attempt's target. */
  targetVersion: string | null;
  claimedAttemptId: string | null;
  /** The interrupted attempt this run settled, when that is what it did. */
  concluded: HostUpdateAttemptRecord | null;
}

function attemptFields(
  attempt: RunAttemptFacts,
): Pick<
  HostUpdateLastAttempt,
  "command" | "initiator" | "targetVersion" | "attemptId"
> {
  return {
    command: "host update",
    initiator: attempt.initiator,
    targetVersion: attempt.targetVersion,
    attemptId: attempt.claimedAttemptId,
  };
}

async function claimedPhase(
  attempt: RunAttemptFacts,
): Promise<HostUpdateAttemptPhase | null> {
  if (attempt.claimedAttemptId === null) return null;
  const read = await readUpdateAttemptRecord(attempt.home);
  return read.kind === "valid" &&
    read.value.attemptId === attempt.claimedAttemptId
    ? read.value.phase
    : null;
}

/**
 * What the record says a thrown run came to, or `null` when it does not settle
 * it, which `superseded` does not: `outcomeOfThrow` decides that one.
 */
function outcomeOfPhase(
  phase: HostUpdateAttemptPhase | null,
): HostUpdateAttemptOutcome | null {
  if (phase === null) return null;
  if (isParkedPhase(phase)) return "parked";
  return phase === "complete" || phase === "failed" ? phase : null;
}

/**
 * The attempt a release concluded, when it did: a run that recovers an
 * interrupted attempt and then finds nothing left to do releases, and what it
 * reports is that attempt's fate. `null` for a plain release.
 */
function concludedRecordOf(
  segment: ExecutorSegmentOutcome<LegacyHostUpdateResult>,
): HostUpdateAttemptRecord | null {
  if (segment.kind === "terminalized") return segment.record;
  return segment.kind === "released" ? segment.outcome : null;
}

/**
 * Take on the attempt a release concluded as the one this run reports. Not one
 * it closed in passing on the way to `nothing-to-do`: that run's own answer is
 * that it owed no work, for a target the closed attempt never named.
 */
function concludeAttempt(
  attempt: RunAttemptFacts,
  segment: ExecutorSegmentOutcome<LegacyHostUpdateResult>,
): void {
  if (
    segment.kind === "released" &&
    baseDispatchAckReason(segment.reason) === "nothing-to-do"
  ) {
    return;
  }
  attempt.concluded = concludedRecordOf(segment);
  attempt.claimedAttemptId ??= attempt.concluded?.attemptId ?? null;
  attempt.targetVersion =
    attempt.concluded?.targetVersion ?? attempt.targetVersion;
}

/**
 * What a returned run came to. A park never returns: every park here throws.
 * A release is read from the record it concluded, if it did: its reason is
 * written for the dispatcher, and carries no outcome. `foreignRuntimeVersion`
 * is a run that left a developer's build alone, which started nothing.
 */
function returnedOutcome(
  outcome: HostUpdateRunOutcome,
  concluded: HostUpdateAttemptRecord | null,
): Pick<HostUpdateLastAttempt, "outcome" | "code"> {
  if (outcome.releasedReason === null) {
    return outcome.foreignRuntimeVersion === null
      ? { outcome: "complete", code: null }
      : { outcome: "no-op", code: null };
  }
  if (baseDispatchAckReason(outcome.releasedReason) === "nothing-to-do") {
    return { outcome: "no-op", code: null };
  }
  if (concluded?.phase === "complete") {
    return { outcome: "complete", code: outcome.releasedReason };
  }
  return concluded?.phase === "failed"
    ? { outcome: "failed", code: outcome.releasedReason }
    : { outcome: "refused", code: outcome.releasedReason };
}

async function recordReturnedAttempt(
  args: HostUpdateRunArgs,
  attempt: RunAttemptFacts,
  outcome: HostUpdateRunOutcome,
): Promise<void> {
  const returned = returnedOutcome(outcome, attempt.concluded);
  // A handoff that did no work leaves the preceding apply's result. Likewise,
  // a guarded idle taker must leave the result of the taker that won its park.
  if (
    (args.desktopActivation !== undefined ||
      args.requireCooperativeStop === true) &&
    (returned.outcome === "refused" ||
      returned.outcome === "no-op" ||
      (returned.outcome === "complete" &&
        outcome.legacy.serviceLifecycle.postSwapAction === "none"))
  ) {
    return;
  }
  await writeHostUpdateLastAttempt(
    attempt.home,
    {
      ...attemptFields(attempt),
      ...returned,
      targetVersion: attempt.targetVersion ?? outcome.legacy.version,
      message: attempt.concluded?.error?.message ?? null,
    },
    args.logger,
  );
}

// ---------------------------------------------------------------------------
// The dispatch contract (Plan D11, D16)
// ---------------------------------------------------------------------------

export function triggerFromEnvironment(
  env: Readonly<Record<string, string | undefined>>,
): HostUpdateTrigger {
  const raw = env[TRIGGER_ENV_VAR];
  if (raw === "automatic" || raw === "support-floor") return raw;
  // Absent OR unknown. An unrecognized value is provenance this build cannot
  // interpret, and inventing one would put a wrong `trigger` on a durable
  // record; `manual` is the honest floor.
  return "manual";
}

/**
 * An EXPLICIT empty target is a mistake, not a request for latest.
 *
 * `--version=`, `--release=` and an unset shell variable (`--release "$PIN"`)
 * all arrive as `""`, and treating that as "resolve latest" would silently
 * update a machine the caller meant to pin.
 *
 * Check after ACK setup so the dispatcher learns of the refusal without
 * waiting for a timeout. Downstream readers expect null or a nonempty version.
 */
function refuseEmptyVersionRequest(versionRequest: string | null): void {
  if (versionRequest === null || versionRequest.length > 0) return;
  throw cliError({
    code: CLI_ERROR_CODES.INVALID_ARGUMENT,
    message:
      "host update: --release (or its --version alias) needs a version; pass one, or omit the flag entirely to update to the latest release",
    details: { release: versionRequest },
    exitCode: 1,
  });
}

/**
 * The `--intent` / `--expect-attempt` pairing and legal-value check.
 *
 * Commander has no option pairing: its parser rejects UNKNOWN options - which
 * is the whole point of putting the intent on argv, so a pre-cutover parser
 * exits before any body runs - but it has nothing to say about two options
 * that are only meaningful together. A bound intent with no attempt to bind to
 * is an authorization with no subject, and running it as a plain install would
 * be exactly the broader authorization the argv contract exists to prevent.
 *
 * The value arrives RAW from argv so an illegal one is refused with a CLI
 * error a caller can read, rather than being silently widened at the
 * registration site.
 */
function parseBoundIntent(
  intent: string | null,
  expectAttempt: string | null,
): HostUpdateBoundIntent | null {
  if (intent !== null && intent !== "activate" && intent !== "continue") {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message: `host update: --intent must be 'activate' or 'continue' (got '${intent}')`,
      details: { intent },
      exitCode: 1,
    });
  }
  if (intent === null && expectAttempt !== null) {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message:
        "host update: --expect-attempt names the attempt a bound intent acts on; pass --intent too",
      details: { expectAttempt },
      exitCode: 1,
    });
  }
  if (intent !== null && expectAttempt === null) {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message: `host update: --intent ${intent} needs the attempt it is bound to; pass --expect-attempt <id>`,
      details: { intent },
      exitCode: 1,
    });
  }
  return intent;
}

/**
 * The run's single answer to its dispatcher.
 *
 * One run, one ACK: whichever of the two arms is reached FIRST is the true
 * one, and every later exit is a consequence of it rather than a better
 * description of it. A rejected segment reports the claim refusal and then
 * throws `E_HOST_UPDATE_ATTEMPT_ACTIVE`; a release whose projection cannot read
 * the install record reports the release and then throws
 * `E_HOST_NOT_INSTALLED`. Letting the second win would replace "the cohort
 * refused this claim" with "something was already active".
 *
 * Idempotent HERE as well as inside the stamper, and the difference matters:
 * the stamper's flag makes a second write a no-op, this makes the second CALL
 * one - so "stamped exactly once" is observable at the call site and not only
 * in the file that survives.
 */
interface DispatchSettlement {
  readonly claimed: (claim: {
    readonly identity: HostUpdateAttemptIdentity;
  }) => Promise<void>;
  readonly refused: (reason: string) => Promise<void>;
}

function createDispatchSettlement(
  ack: DispatchAckStamper | null,
  logger: ILogger,
): DispatchSettlement {
  let settled = false;
  return {
    claimed: async (claim): Promise<void> => {
      if (settled) return;
      settled = true;
      // NOT swallowed, unlike the refusal below: this one runs at the
      // executor's acknowledgement boundary, where a throw is the executor's
      // to handle, and a run that cannot answer a dispatcher which is waiting
      // on a claim has not quietly succeeded.
      if (ack !== null) await ack.acknowledge(claim);
    },
    refused: async (reason): Promise<void> => {
      if (settled) return;
      settled = true;
      if (ack === null) return;
      try {
        await ack.noAttempt(reason);
      } catch {
        // The ACK is correlation, not the outcome: a stamp that cannot land
        // turns the dispatcher's wait into a deadline, which is a true
        // answer. It must never replace the error (or the result) this run is
        // actually reporting.
        logger.info(
          "Host update could not stamp its dispatch acknowledgement",
          {
            reason,
          },
        );
      }
    },
  };
}

/**
 * The ACK reason for a throw that happened BEFORE any claim.
 *
 * `E_HOST_NOT_INSTALLED` becomes `refused-e-host-not-installed`; anything that
 * is not a `CliError` (an fs error, a bare `Error`) is `refused-unexpected`.
 * The result is forced into the ACK's reason grammar rather than trusted to
 * match it, because the value crosses a repository boundary.
 */
function refusedAckReason(err: unknown): string {
  if (!(err instanceof CliError)) return "refused-unexpected";
  const mapped = `refused-${err.code.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`;
  return mapped.length <= 64 ? mapped : "refused-unexpected";
}

// ---------------------------------------------------------------------------
// The advisory plan (Plan D1)
// ---------------------------------------------------------------------------

/**
 * What the plan and the selector learned, carried between them and the arm.
 *
 * The selector distinguishes debt from an absent host under the lock.
 * An absent host has no live work for the busy gate to protect.
 */
interface SelectionFacts {
  /** The install record the selector read under the lock, for the backfill. */
  installedUnderLock: HostInstallRecord | null;
  debtReading: "debt" | "no-live-host" | null;
  /** What was serving when the SELECTOR saw the debt, under the lock. */
  underLockRunningVersion: string | null;
  /** What was serving when the PLAN saw the debt; the legacy "before". */
  lastSeenRunningVersion: string | null;
  /** The PLAN's activation reading, the stale-`failed` clear's precondition. */
  planActivationReading: ActivationReading | null;
  /**
   * The non-release string a live host was publishing when an arm decided to
   * leave it alone. A `superseded` record carries no error, so pass the
   * version to `projectSegment` here to report which build stayed live
   * without activation.
   */
  foreignRuntimeVersion: string | null;
  /**
   * Written by the ACTIVATION ARM, under its lock: its restart was taken on a
   * `no-live-host` reading, so the run started a stopped host rather than
   * replacing a live one. See `HostUpdateRunOutcome.startedStoppedHost` for
   * why the legacy projection cannot carry this.
   */
  activationStartedStoppedHost: boolean;
}

/**
 * The advisory plan as this run consumes it: `resolveUpdatePlan`'s installer-
 * side variants, plus the one shape only this layer can compose.
 *
 * `activation-debt` is not a member of the installer's plan union on purpose
 * (execution-run D-1): the RUNNING half of a debt is a fact about the live
 * host, and reading it from `installer/download-stage.ts` would invert the
 * layering. It is layered here, over a `no-op` (install intent) or over an
 * `activate` plan, by the same `readActivationState` the legacy command used.
 */
type RunPlan =
  | { readonly kind: "installer"; readonly plan: HostUpdatePlan }
  | {
      readonly kind: "activation-debt";
      readonly identity: HostUpdatePlanIdentity;
      readonly installedVersion: string;
      /** `null` when the plan's reading saw no live host to name. */
      readonly runningVersion: string | null;
    };

type AdvisoryPlan =
  | { readonly kind: "resolved"; readonly value: RunPlan }
  | { readonly kind: "failed"; readonly error: unknown };

interface VersionPickBasis {
  /** Undefined means the attempt read could not establish whether a park exists. */
  readonly park: HostUpdateAttemptIdentity | null | undefined;
  readonly installGeneration: string | null;
}

async function readVersionPickBasis(
  home: string,
  environment: Environment,
): Promise<VersionPickBasis> {
  const [attempt, installed] = await Promise.all([
    readUpdateAttemptRecord(home),
    readHostInstallRecord(environment),
  ]);
  return {
    park: parkContinuationIdentity(attempt),
    installGeneration:
      installed === null ? null : installGenerationOf(installed),
  };
}

function parkContinuationIdentity(
  attempt: HostUpdateAttemptRead,
): HostUpdateAttemptIdentity | null | undefined {
  if (attempt.kind !== "valid" && attempt.kind !== "absent") return undefined;
  return attempt.kind === "valid" &&
    attempt.value.execution !== "terminal" &&
    (attempt.value.execution === "parked" ||
      attempt.value.continuation !== null)
    ? attemptIdentityOf(attempt.value)
    : null;
}

function parkGenerationMoved(
  left: VersionPickBasis["park"],
  right: VersionPickBasis["park"],
): boolean {
  return (
    left !== undefined &&
    right !== undefined &&
    (left?.attemptId !== right?.attemptId ||
      left?.generation !== right?.generation)
  );
}

async function versionPickBasisMoved(
  home: string,
  environment: Environment,
  before: VersionPickBasis,
): Promise<boolean> {
  const after = await readVersionPickBasis(home, environment).catch(() => null);
  return (
    after !== null &&
    (after.installGeneration !== before.installGeneration ||
      parkGenerationMoved(after.park, before.park))
  );
}

async function versionPickPlanIsStale(
  environment: Environment,
  basis: VersionPickBasis,
  plan: RunPlan,
  current: HostUpdateAttemptRead,
): Promise<boolean> {
  if (parkGenerationMoved(parkContinuationIdentity(current), basis.park)) {
    return true;
  }
  const installed = await readHostInstallRecord(environment);
  const liveGeneration =
    installed === null ? null : installGenerationOf(installed);
  const generation =
    plan.kind === "activation-debt"
      ? plan.identity.installGeneration
      : plan.plan.kind === "not-installed"
        ? null
        : plan.plan.identity.installGeneration;
  return liveGeneration !== generation;
}

async function resolvePlan(
  args: HostUpdateRunArgs,
  intent: "install" | HostUpdateBoundIntent,
  selection: SelectionFacts,
): Promise<RunPlan> {
  const { environment } = args;
  if (intent === "activate" || args.desktopActivation !== undefined) {
    // Local evidence only: no version to resolve, therefore no registry,
    // therefore no way for an unreachable registry to fail an activation.
    const plan = await resolveUpdatePlan({
      environment,
      request: { intent: "activate" },
      onProgress: args.onProgress,
      registryClient: args.registryClient,
    });
    if (plan.kind !== "activate") return { kind: "installer", plan };
    const reading = await readActivationState(environment);
    selection.planActivationReading = reading;
    const runningVersion =
      reading.kind === "debt" ? reading.runningVersion : null;
    selection.lastSeenRunningVersion = runningVersion;
    return {
      kind: "activation-debt",
      identity: plan.identity,
      installedVersion: plan.identity.installedVersion,
      runningVersion,
    };
  }

  if (intent === "continue") {
    const targetVersion = await boundContinueTarget(args);
    return {
      kind: "installer",
      plan: await resolveUpdatePlan({
        environment,
        request: {
          intent: "continue",
          targetVersion,
          // The ONLY case that touches the registry: a `resume-apply` park
          // with no usable stage, which is the downgrade re-download (Plan
          // D14). Every other park resumes from bytes already on disk - and
          // an ACTIVATION park has no bytes to fetch at all, so a `continue`
          // that resolved an asset for one would fail offline on work that
          // needs no network.
          needsTransfer: await parkNeedsTransfer(
            environment,
            args.expectAttempt,
          ),
        },
        onProgress: args.onProgress,
        registryClient: args.registryClient,
      }),
    };
  }

  const plan = await resolveUpdatePlan({
    environment,
    request: {
      intent: "install",
      versionRequest: args.versionRequest,
      allowDowngrade: args.allowDowngrade,
    },
    onProgress: args.onProgress,
    registryClient: args.registryClient,
  });
  if (plan.kind !== "no-op") return { kind: "installer", plan };
  // "Installed" is a fact about `install.json`; "running" is a fact about the
  // process, and the two disagree whenever bytes were swapped by a caller that
  // could not restart the host. Activation debt is an update this command
  // OWES, not a no-op it may report.
  const reading = await readActivationState(environment);
  selection.planActivationReading = reading;
  if (reading.kind !== "debt") return { kind: "installer", plan };
  // An EXPLICIT request owes the activation of ITS version and no other.
  //
  // For an explicit request the `no-op` plan above fires only for a record
  // that IS the request - `resolveUpdatePlan` refuses any other record at or
  // above it before it ever returns `no-op` - so the record this debt read
  // sees can name another version only if it MOVED between the two reads:
  // another actor's commit in the gap. A record above the request (2.0.0
  // after `--version 1.2.0`) is not this run's to restart onto; the caller
  // confirmed 1.2.0, and checked ITS floor, and nothing else.
  //
  // Left, not refused: this run has claimed nothing, announced nothing and
  // written nothing, so there is no failure to report - the debt is real and
  // stays owed to an implicit `host update` or a `host restart`. Logged so
  // the reason a debt was visibly skipped is on the record, and reported as
  // the no-op the up-to-date plan already resolved to.
  const requested = requestedVersion(args);
  if (requested !== null && reading.installedVersion !== requested) {
    args.logger.info(
      "Host update leaves the install record's activation debt: the explicit request names another version",
      {
        environment,
        requestedVersion: requested,
        installedVersion: reading.installedVersion,
        runningVersion: reading.runningVersion,
      },
    );
    return { kind: "installer", plan };
  }
  selection.lastSeenRunningVersion = reading.runningVersion;
  return {
    kind: "activation-debt",
    identity: plan.identity,
    installedVersion: reading.installedVersion,
    runningVersion: reading.runningVersion,
  };
}

/**
 * `--expect-attempt` identifies the record whose target `continue` must
 * resume. The caller need not supply `--version` again.
 *
 * An explicit `--version` is still honoured, and is checked rather than
 * trusted: a caller who names a version that is not this attempt's target has
 * misunderstood which attempt they are resuming, and quietly preferring either
 * value would resume the wrong work under a confirmation made for the other.
 * That is a NAMED refusal, not a silent reconciliation.
 *
 * ## This guard is the ONLY layer, which is why it is here
 *
 * Check here because `resumeSelection` builds the claim from the record's
 * target. `decideAttemptClaim` never sees the explicit version and cannot
 * detect a mismatch. A later installed-version error would obscure which
 * attempt the caller meant.
 */
async function boundContinueTarget(args: HostUpdateRunArgs): Promise<string> {
  const { environment } = args;
  const read = await readUpdateAttemptRecord(hostHomeDir(environment));
  const record = read.kind === "valid" ? read.value : null;
  const bound =
    record !== null && record.attemptId === args.expectAttempt ? record : null;
  if (bound !== null) {
    if (
      args.versionRequest !== null &&
      args.versionRequest !== bound.targetVersion
    ) {
      throw cliError({
        code: CLI_ERROR_CODES.INVALID_ARGUMENT,
        message: `host update: --version ${args.versionRequest} does not match attempt ${bound.attemptId}, whose target is ${bound.targetVersion}. Drop --version to continue that attempt, or check which attempt you meant.`,
        details: {
          environment,
          attemptId: bound.attemptId,
          targetVersion: bound.targetVersion,
          versionRequest: args.versionRequest,
        },
        exitCode: 1,
      });
    }
    return bound.targetVersion;
  }
  // No record this intent is bound to. An explicit `--version` still resolves a
  // plan, and the SELECTOR then answers `refused-attempt-gone` under the lock,
  // which is the existing and correct path - the record is what decides, and it
  // must be read under the lock rather than here.
  if (args.versionRequest !== null) return args.versionRequest;
  // Nothing names a target: no record to read one from, and no argument. This
  // is still `E_INVALID_ARGUMENT`, but it now says which attempt could not be
  // found instead of demanding a flag that would not have helped.
  throw cliError({
    code: CLI_ERROR_CODES.INVALID_ARGUMENT,
    message: `host update: no attempt ${args.expectAttempt ?? "<none>"} is recorded, so there is no target to continue; pass --version to name one explicitly`,
    details: { environment, expectAttempt: args.expectAttempt },
    exitCode: 1,
  });
}

/**
 * Check the continuation before the stage. Activation already has installed
 * bytes and must work offline even without a stage. Skip registry access
 * for missing, unreadable or unrelated records and let the locked selector
 * decide whether the attempt can resume.
 */
async function parkNeedsTransfer(
  environment: Environment,
  expectAttempt: string | null,
): Promise<boolean> {
  const read = await readUpdateAttemptRecord(hostHomeDir(environment));
  const record = read.kind === "valid" ? read.value : null;
  if (record === null) return false;
  if (expectAttempt !== null && record.attemptId !== expectAttempt)
    return false;
  if (record.continuation !== "resume-apply") return false;
  // Advisory: the resume arm decides on the stage under its own lock.
  const staged = (await observeHostStage(environment))?.record ?? null;
  // "Usable" is all three: present, fingerprinted, and AT this park's target.
  return (
    staged === null ||
    staged.stageId === null ||
    staged.version !== record.targetVersion
  );
}

/** The target this run would work toward, as the plan sees it (advisory). */
function planTargetVersion(plan: RunPlan): string | null {
  if (plan.kind === "activation-debt") return plan.installedVersion;
  switch (plan.plan.kind) {
    case "not-installed":
      return null;
    case "activate":
      return plan.plan.identity.installedVersion;
    default:
      return plan.plan.targetVersion;
  }
}

// ---------------------------------------------------------------------------
// Claim selection under the lock (Plan D4, D16, D19)
// ---------------------------------------------------------------------------

interface SelectClaimInput {
  readonly args: HostUpdateRunArgs;
  readonly intent: "install" | HostUpdateBoundIntent;
  /** The dispatcher's observed position, parsed once; `null` when unsent. */
  readonly expectedIdentity: BoundExpectedIdentity | null;
  readonly trigger: HostUpdateTrigger;
  readonly hasOriginBinding: boolean;
  readonly plan: RunPlan;
  readonly selection: SelectionFacts;
  readonly current: HostUpdateAttemptRead;
}

async function selectClaim(
  input: SelectClaimInput,
): Promise<ExecutorClaimSelection> {
  const { args, intent, current } = input;
  if (
    args.desktopActivation !== undefined &&
    !(await args.desktopActivation.hostCurrent())
  ) {
    throw new DesktopActivationHostChangedError();
  }
  if (current.kind !== "valid" && current.kind !== "absent") {
    // The executor's own decision surface refuses this too; saying so here
    // keeps the release reason inside the ACK's grammar.
    return {
      kind: "release",
      boundAttemptId: args.expectAttempt,
      boundIdentity: null,
      reason: "record-fail-closed",
    };
  }
  const record =
    current.kind === "valid" && current.value.execution !== "terminal"
      ? current.value
      : null;

  if (intent === "activate")
    return selectBoundResume(input, record, "activate");
  if (intent === "continue")
    return selectBoundResume(input, record, "continue");

  if (args.desktopActivation !== undefined && record !== null) {
    if (
      record.phase === "waiting-to-activate" &&
      record.targetVersion === args.versionRequest &&
      record.claim?.installGeneration ===
        args.desktopActivation.installGeneration
    ) {
      const installed = await readHostInstallRecord(args.environment);
      if (installed === null) throw hostNotInstalled(args.environment);
      assertDesktopActivationGeneration(args, installed);
      if (!(await args.desktopActivation.hostCurrent())) {
        throw new DesktopActivationHostChangedError();
      }
      const identity = attemptIdentityOf(record);
      args.desktopActivation.onParked(identity);
      return {
        kind: "release",
        boundAttemptId: record.attemptId,
        boundIdentity: identity,
        reason: "activation-already-parked",
      };
    }
    throw cliError({
      code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
      message: "a host update attempt is in progress",
      details: { environment: args.environment, phase: record.phase },
      exitCode: 75,
    });
  }

  // ---- `install` -----------------------------------------------------------
  if (record !== null) {
    if (record.targetVersion === planTargetVersion(input.plan)) {
      if (
        record.execution === "parked" &&
        input.trigger !== "manual" &&
        !input.hasOriginBinding
      ) {
        // A channel tick can observe no park and still arrive after a park
        // was published and teardown fenced it. The next exact tick may resume.
        return {
          kind: "release",
          boundAttemptId: record.attemptId,
          boundIdentity: attemptIdentityOf(record),
          reason: "park-requires-bound-resume",
        };
      }
      return resumeSelection(input, record);
    }
    if (isNoOpPlan(input.plan)) {
      // A park is left for its own continuation and an interrupted record for
      // the next `host update` naming THAT target; a plain up-to-date run
      // supersedes neither.
      await readInstalledUnderLock(args.environment, input.selection);
      return {
        kind: "release",
        boundAttemptId: null,
        boundIdentity: null,
        reason: "nothing-to-do",
      };
    }
    // Another target and real work to do: `start` for the plan's target, which
    // the core turns into supersede-then-create.
  }
  return startSelection(input);
}

function isNoOpPlan(plan: RunPlan): boolean {
  return plan.kind === "installer" && plan.plan.kind === "no-op";
}

/** A manual Windows update can encounter an interrupted pre-swap stage. */
async function preparingUpdate(
  read: HostUpdateAttemptRead,
  requested: string | null,
  plan: AdvisoryPlan,
): Promise<HostUpdateAttemptRecord | null> {
  if (read.kind !== "valid") return null;
  const record = read.value;
  if (
    record.execution !== "active" ||
    record.phase !== "preparing" ||
    record.continuation === "activate" ||
    // A private downgrade does not use the shared staged build.
    (record.claim?.allowDowngrade &&
      !strictlyNewer(record.targetVersion, record.claim.installedVersion)) ||
    // A known reboot discards the stage in dropStageOfCutOffUpdate.
    // Leave that recovery to the existing fresh transfer path.
    (await activeSinceAnotherBoot(record))
  ) {
    return null;
  }
  if (requested !== null) {
    return requested === record.targetVersion ? record : null;
  }
  if (plan.kind !== "resolved") return null;
  if (planTargetVersion(plan.value) === record.targetVersion) return record;
  if (plan.value.kind !== "installer" || plan.value.plan.kind !== "no-op") {
    return null;
  }
  // An unrelated attempt already overtaken by the installed host still
  // goes through the executor's normal stale-attempt cleanup.
  return strictlyNewer(
    plan.value.plan.identity.installedVersion,
    record.targetVersion,
  )
    ? null
    : record;
}

function recoveryRefused(message: string): CliError {
  return cliError({
    code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
    message,
    details: null,
    exitCode: 75,
  });
}

function requireStagedUpgrade(
  record: HostUpdateAttemptRecord,
  observation: AttemptRecoveryEvidenceObservation,
): void {
  requireMatchingArtifacts(record, observation);
  const { running } = observation.evidence;
  if (
    running.kind !== "absent" &&
    (running.kind !== "verified" ||
      !observation.identityCompared ||
      running.version !== record.claim?.installedVersion)
  ) {
    throw recoveryRefused(
      "Traycer could not verify the running host. Sign in and run 'traycer host status' before retrying.",
    );
  }
}

// Reporting a possible next command does not require access to the
// signed-in host. Executing it still needs both locked runtime checks.
function requireMatchingArtifacts(
  record: HostUpdateAttemptRecord,
  observation: AttemptRecoveryEvidenceObservation,
): void {
  const { claim, targetVersion } = record;
  const { installed, staged } = observation.evidence;
  if (
    claim === undefined ||
    installed.kind !== "verified" ||
    installed.version !== claim.installedVersion ||
    observation.installIdentity === null ||
    encodeInstallGeneration(observation.installIdentity) !==
      claim.installGeneration ||
    !strictlyNewer(targetVersion, installed.version) ||
    staged.kind !== "verified" ||
    staged.version !== targetVersion ||
    claim.stageFingerprint === null ||
    observation.stageFingerprint !== claim.stageFingerprint
  ) {
    throw recoveryRefused(
      "Traycer could not verify the installed host and staged update. Run 'traycer host doctor' before retrying.",
    );
  }
}

async function checkInterruptedUpdate(
  args: HostUpdateRunArgs,
  current: HostUpdateAttemptRead,
  expected: HostUpdateAttemptRecord | null,
  holder: AttemptHolderEvidence,
  plan: Extract<AdvisoryPlan, { readonly kind: "resolved" }>,
): Promise<void> {
  const record = await preparingUpdate(current, args.versionRequest, plan);
  if (expected === null && record === null) return;
  if (
    expected === null ||
    record === null ||
    !sameAttemptIdentity(
      attemptIdentityOf(expected),
      attemptIdentityOf(record),
    ) ||
    expected.targetVersion !== record.targetVersion ||
    expected.claim?.installedVersion !== record.claim?.installedVersion ||
    expected.claim?.installGeneration !== record.claim?.installGeneration ||
    expected.claim?.stageFingerprint !== record.claim?.stageFingerprint
  ) {
    throw recoveryRefused(
      "The pending update changed. Run 'traycer host status' before retrying.",
    );
  }
  // The executor now owns the attempt lock. Probing here would see our
  // own process. Use the uncached pre-acquisition probe with the locked
  // record, and always require the full grace period for a staged retry.
  const liveness = deriveAttemptLiveness({
    current,
    holder,
    nowMs: Date.now(),
    stalenessMs: RECOMMENDED_ATTEMPT_STALENESS_MS,
    bootId: null,
  });
  if (liveness.kind !== "interrupted") {
    throw recoveryRefused(
      "A host update may still be running. Wait two minutes, then try again.",
    );
  }
  if (args.force) {
    throw recoveryRefused("Retry the interrupted update without --force.");
  }
  if (planTargetVersion(plan.value) === record.targetVersion) return;
  if (args.versionRequest !== null || !isNoOpPlan(plan.value)) {
    throw recoveryRefused(
      "The requested release could not be confirmed. Run 'traycer host status' before retrying.",
    );
  }

  // Leave the attempt intact. Following stable must not opt a user
  // into a newer staged prerelease without an explicit request.
  requireMatchingArtifacts(
    record,
    await observeAttemptRecoveryEvidence(
      args.environment,
      hostHomeDir(args.environment),
      "identity-required",
    ),
  );
  throw recoveryRefused(
    `The update to host ${record.targetVersion} was interrupted. To resume it, sign in, let work finish, then run 'traycer host update --release ${record.targetVersion}' in a terminal outside Traycer.`,
  );
}

/**
 * The `start` a fresh `install` run claims.
 *
 * Recheck activation under the lock. Both sides of the debt can move
 * during admission, and an up-to-date host owes nothing even when busy.
 */
async function startSelection(
  input: SelectClaimInput,
): Promise<ExecutorClaimSelection> {
  const { args, plan, selection } = input;
  if (plan.kind === "activation-debt") return selectDebtStart(input);
  if (plan.plan.kind === "not-installed")
    throw hostNotInstalled(args.environment);
  if (plan.plan.kind === "activate") return selectDebtStart(input);
  if (plan.plan.kind === "no-op") {
    // Read the install record under lock for backfill. A missing record
    // must fail before we report the host as up to date.
    await readInstalledUnderLock(args.environment, selection);
    return {
      kind: "release",
      boundAttemptId: null,
      boundIdentity: null,
      reason: "nothing-to-do",
    };
  }
  const identity = plan.plan.identity;
  return {
    kind: "claim",
    request: {
      targetVersion: plan.plan.targetVersion,
      trigger: input.trigger,
      action: "start",
      expected: null,
      newAttemptId: randomUUID(),
      initialPhase:
        plan.plan.kind === "already-staged" ? "preparing" : "downloading",
      initialContinuation: null,
      claim: baselineFrom(
        identity,
        args.allowDowngrade,
        args.acceptStoreFormatLoss,
      ),
    },
  };
}

/**
 * Under the lock, require an installed record, then read activation state
 * before the busy gate.
 *
 * A cleared debt must stay a RELEASE and never become a `start` that parks or
 * completes: a `start` here writes `preparing` and then `restarting` or
 * `failed`, and the legacy contract is that a cleared debt writes NOTHING.
 */
async function selectDebtStart(
  input: SelectClaimInput,
): Promise<ExecutorClaimSelection> {
  const { args, selection } = input;
  const installed = await readHostInstallRecord(args.environment);
  if (installed === null) throw hostNotInstalled(args.environment);
  // Held to the request BEFORE the activation reading, and therefore before
  // the busy gate and the entry mirror's marker takeover - both of which live
  // past the claim this function is deciding. A record another actor moved
  // while this run waited for admission is refused here, with nothing claimed
  // and nothing written: the pre-lock gate in `resolvePlan` saw the record as
  // the request, and this read is the first that could see otherwise.
  const mismatch = installedVersionMismatch(
    requestedVersion(args),
    installed.version,
  );
  if (mismatch !== null) throw mismatch;
  assertDesktopActivationGeneration(args, installed);
  if (args.desktopActivation !== undefined) {
    await refuseDesktopDisruptionOfForegroundRun(
      "host restart",
      args.environment,
      "desktop",
    );
  }
  selection.installedUnderLock = installed;
  const reading = await readActivationState(args.environment);
  if (reading.kind !== "debt" && reading.kind !== "no-live-host") {
    // `activated`, `foreign-runtime`, or a record that vanished between the
    // two reads: the legacy no-ops on anything but `debt` / `no-live-host`.
    // No stale-`failed` clear - the legacy clears only when the PRE-lock
    // reading was `activated`, and this run's was `debt`.
    return {
      kind: "release",
      boundAttemptId: null,
      boundIdentity: null,
      reason: "nothing-to-do",
    };
  }
  selection.debtReading = reading.kind;
  selection.underLockRunningVersion =
    reading.kind === "debt" ? reading.runningVersion : null;
  return {
    kind: "claim",
    request: {
      targetVersion: installed.version,
      trigger: input.trigger,
      action: "start",
      expected: null,
      newAttemptId: randomUUID(),
      // `preparing` is not a choice beside the continuation below, it is the
      // only phase an `activate` birth has: the bytes are already placed, so
      // there is nothing to download or apply, and `ExecutorClaimRequest`'s
      // union admits the pair only in this shape (Codex #1773).
      initialPhase: "preparing",
      // Without it a busy host at the activation gate has no legal park:
      // `waiting-to-activate` requires placed bytes or an existing
      // activation segment that can re-park.
      initialContinuation: "activate",
      claim: {
        installedVersion: installed.version,
        installGeneration: installGenerationOf(installed),
        stageFingerprint: null,
        allowDowngrade: args.allowDowngrade,
        acceptStoreFormatLoss: args.acceptStoreFormatLoss,
      },
    },
  };
}

/** The resume every intent uses: one identity-bound `continue` action. */
function resumeSelection(
  input: SelectClaimInput,
  record: HostUpdateAttemptRecord,
): ExecutorClaimSelection {
  return {
    kind: "claim",
    request: {
      targetVersion: record.targetVersion,
      trigger: record.trigger,
      // `continue` adopts EITHER continuation: the dispatcher named an
      // attempt, not an operation, and the record is what says which.
      action: "continue",
      expected: attemptIdentityOf(record),
      newAttemptId: randomUUID(),
      initialPhase: "preparing",
      initialContinuation: null,
      claim: null,
    },
  };
}

/**
 * The dispatcher's observed attempt position, parsed from argv.
 *
 * ## Why the CLI checks a fact the host already checked
 *
 * The host compares the `attemptId` it observed before it spawns
 * (`observeBoundDispatchTarget`), and that check is real - but it closes only
 * the window between the host's own two reads. Between the host's dispatch and
 * this CLI taking the executor lock, the SAME attempt can advance and park
 * again: `attemptId` is unchanged, so every id-keyed guard in the chain stays
 * silent, and the bound verb resumes a park nobody confirmed. The position is
 * the only thing that differs, so it is the only thing that can refuse.
 */
interface BoundExpectedIdentity {
  readonly generation: number;
  readonly sequence: number;
}

interface OriginBinding {
  readonly origin: UpdateResumeOrigin;
  readonly expected: HostUpdateAttemptIdentity | null;
}

function parseOriginBinding(
  args: HostUpdateRunArgs,
  expected: BoundExpectedIdentity | null,
  trigger: HostUpdateTrigger,
): OriginBinding | null {
  const { pid, startIdentity } = args.originBindingArgs ?? {
    pid: null,
    startIdentity: null,
  };
  if (pid === null && startIdentity === null) return null;
  const attemptId = args.expectAttempt;
  const position =
    expected !== null && attemptId !== null && attemptId.trim().length > 0
      ? { attemptId, ...expected }
      : null;
  const allowed =
    args.intent === null
      ? trigger !== "manual" && args.versionRequest !== null
      : !args.force && position !== null;
  if (pid === null || !isProcessStartIdentity(startIdentity) || !allowed) {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message:
        "host update: --expect-origin-pid and --expect-origin-start-identity require a channel update with an explicit release or an unforced exact bound update",
      details: null,
      exitCode: 1,
    });
  }
  return {
    origin: {
      pid: parseBoundIdentityComponent(args, "--expect-origin-pid", pid),
      startIdentity,
    },
    expected: position,
  };
}

async function assertOriginBoundPark(
  versionRequest: string | null,
  expected: HostUpdateAttemptIdentity,
  current: HostUpdateAttemptRead,
  settlement: DispatchSettlement,
): Promise<void> {
  if (
    current.kind !== "valid" ||
    current.value.execution !== "parked" ||
    !sameAttemptIdentity(attemptIdentityOf(current.value), expected) ||
    (versionRequest !== null && versionRequest !== current.value.targetVersion)
  ) {
    const reason = "refused-attempt-moved";
    await settlement.refused(reason);
    throw cliError({
      code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
      message:
        current.kind === "valid" && current.value.execution === "active"
          ? "a host update attempt is in progress"
          : "The pending host update changed before it could resume.",
      details: { reason },
      exitCode: 1,
    });
  }
}

async function refuseUpdateOrigin(
  args: HostUpdateRunArgs,
  eligibility: "origin-changed" | "service-unstartable",
  settlement: DispatchSettlement,
): Promise<never> {
  if (eligibility === "service-unstartable") {
    const reason = "refused-origin-service-unstartable";
    await settlement.refused(reason);
    throw unstartableOriginServiceError(reason);
  }
  // A channel origin can disappear in a normal restart. Let the watcher
  // retry without latching an automatic-target refusal for this CLI slot.
  const reason = "refused-origin-changed";
  await settlement.refused(reason);
  throw cliError({
    code: CLI_ERROR_CODES.HOST_NOT_RUNNING,
    message: "The host changed before the update could start.",
    details: { reason },
    exitCode: args.intent === null ? 75 : 1,
  });
}

/**
 * Both flags or neither, positive integers, and only on a bound verb.
 *
 * Commander accepts any string. Reject malformed identities after ACK
 * setup so the dispatcher receives the refusal.
 *
 * ABSENCE IS NOT AN ERROR, and that is the compatibility mechanism rather than
 * a leniency: a dispatcher that predates these flags sends neither, and gets
 * exactly today's behaviour with no branch of its own. A CLI too old to know
 * them takes the opposite path and exits on an unknown option, which is what
 * the host's `boundIntentCliIsTooOld` is for.
 */
function parseBoundExpectedIdentity(
  args: HostUpdateRunArgs,
  intent: "install" | HostUpdateBoundIntent,
): BoundExpectedIdentity | null {
  const { expectGeneration, expectSequence, environment } = args;
  if (expectGeneration === null && expectSequence === null) return null;
  if (expectGeneration === null || expectSequence === null) {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message:
        "host update: --expect-generation and --expect-sequence must be passed together; they are two thirds of one attempt identity.",
      details: { environment, expectGeneration, expectSequence },
      exitCode: 1,
    });
  }
  if (intent === "install") {
    // They qualify an authorization, and a plain `install` carries none: a
    // position with nothing bound to it would be checked against a record this
    // run is free to supersede anyway.
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message:
        "host update: --expect-generation and --expect-sequence are only meaningful with --intent; they qualify a bound attempt.",
      details: { environment, expectGeneration, expectSequence },
      exitCode: 1,
    });
  }
  return {
    generation: parseBoundIdentityComponent(
      args,
      "--expect-generation",
      expectGeneration,
    ),
    sequence: parseBoundIdentityComponent(
      args,
      "--expect-sequence",
      expectSequence,
    ),
  };
}

/**
 * One component, named in its own error.
 *
 * The whole argument for two flags over a packed `id:gen:seq` is that a bad
 * value can say WHICH value is bad; a shared parser that reported "malformed
 * identity" would give that back.
 */
function parseBoundIdentityComponent(
  args: HostUpdateRunArgs,
  flag: string,
  raw: string,
): number {
  // `Number.parseInt` would accept "3abc" and a bare `Number()` accepts "3.0",
  // " 3" and "". A position is a positive integer or it is a typo.
  const value = /^[0-9]+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message: `host update: ${flag} must be a positive integer, not ${JSON.stringify(raw)}.`,
      details: { environment: args.environment, flag, value: raw },
      exitCode: 1,
    });
  }
  return value;
}

/** Bound intents can resume the named attempt but never start a new one. */
async function selectBoundResume(
  input: SelectClaimInput,
  record: HostUpdateAttemptRecord | null,
  intent: HostUpdateBoundIntent,
): Promise<ExecutorClaimSelection> {
  const expect = input.args.expectAttempt;
  if (record === null || expect === null || record.attemptId !== expect) {
    return {
      kind: "release",
      boundAttemptId: expect,
      boundIdentity: null,
      reason: "refused-attempt-gone",
    };
  }
  // `refused-attempt-moved` is deliberately not folded into
  // `refused-attempt-gone` above. The attempt is here and it is the one the
  // dispatcher named; what changed is its position, so the two need different
  // copy - "re-read and confirm again" against "there is nothing to do" - and
  // collapsing them would report a consent failure as a routine no-op.
  //
  // Checked BEFORE the parked/active split below, because the split does not
  // bear on it: resuming a moved park and recovering a moved interrupted
  // record are equally unauthorized, and `interruptedResume` is a resume too.
  const expectedIdentity = input.expectedIdentity;
  if (
    expectedIdentity !== null &&
    (record.generation !== expectedIdentity.generation ||
      record.sequence !== expectedIdentity.sequence)
  ) {
    return {
      kind: "release",
      boundAttemptId: expect,
      // The identity the VERB bound to, not the record's: the closer compares
      // them, and this is the half that authorizes.
      boundIdentity: {
        attemptId: expect,
        generation: expectedIdentity.generation,
        sequence: expectedIdentity.sequence,
      },
      reason: "refused-attempt-moved",
    };
  }
  if (record.execution !== "parked") {
    // An active record can be interrupted. Per-arm mutation locks alone
    // cannot exclude a live holder. The outer executor lock spans the
    // segment and `decideAttemptRecovery` independently requires
    // `recovery-lock-held`. Let recovery assess the evidence.
    // Reporting the attempt gone would tell the host there is nothing to
    // continue and stop the reconciler from requesting recovery.
    return interruptedResume(input, record, intent);
  }
  if (intent === "activate" && record.phase !== "waiting-to-activate") {
    return {
      kind: "release",
      boundAttemptId: expect,
      boundIdentity: null,
      reason: "refused-attempt-gone",
    };
  }
  const baseline = record.claim;
  if (record.phase === "waiting-to-activate") {
    // NO ordering test: `target === installed` by construction on every
    // activation park. A claim-less one is unverifiable (D19, 01's ignore
    // rule) - version ordering cannot establish an earlier authorization.
    if (baseline === undefined) {
      return {
        kind: "release",
        boundAttemptId: expect,
        boundIdentity: null,
        reason: "refused-unverifiable",
      };
    }
    return resumeSelection(input, record);
  }
  if (baseline === undefined) {
    // A claim-less park is resumable only as an upgrade above the LIVE
    // installed version - there is no baseline to consent with.
    const installed = await readHostInstallRecord(input.args.environment);
    if (installed === null) throw hostNotInstalled(input.args.environment);
    input.selection.installedUnderLock = installed;
    return strictlyNewer(record.targetVersion, installed.version)
      ? resumeSelection(input, record)
      : {
          kind: "release",
          boundAttemptId: expect,
          boundIdentity: null,
          reason: "refused-unverifiable",
        };
  }
  // The ordering operand is the PARK's baseline, never the live install
  // record: this is a CONSENT check (was this park an upgrade, or a downgrade
  // the claimant consented to). Read the live record here instead and a park
  // whose stage another actor consumed - installed now EQUALS the target -
  // is released before the claim, so its `install-changed` terminalization
  // never runs and the level-triggered reconciler re-spawns the refusal every
  // idle tick.
  // Starting this attempt already permitted replacing an incomparable local
  // install (transferUnderClaim uses automatic: false for every trigger).
  // Preserve that permission across a busy park without treating a malformed
  // target as authorization. Comparable downgrades still need recorded consent.
  const comparison = compareHostVersions(
    record.targetVersion,
    baseline.installedVersion,
  );
  const consented =
    baseline.allowDowngrade ||
    (comparison.comparable
      ? comparison.ordering === "greater"
      : isValidHostVersion(record.targetVersion));
  return consented
    ? resumeSelection(input, record)
    : {
        kind: "release",
        boundAttemptId: expect,
        boundIdentity: null,
        reason: "refused-unverifiable",
      };
}

/**
 * The claim a BOUND verb makes on an interrupted attempt it named.
 *
 * The action is the VERB's, and that is the whole of the safety argument.
 * `resumeSelection`'s `continue` adopts either continuation by design - the
 * dispatcher named an attempt and the record says what it is - which is right
 * for `continue` and would be an over-authorization for `activate`: an
 * `activate` that reached `resume-new-generation` on a `resume-apply`
 * continuation would apply a stage nobody asked it to. Carrying the verb
 * through means `actionMayResume` refuses that pair inside the core, as
 * `request-action-mismatch`, instead of this function having to re-derive the
 * rule and get it wrong in a second place.
 *
 * `expected` is the record's own identity, so a record that moves between this
 * read and the claim is refused rather than resumed.
 */
function interruptedResume(
  input: SelectClaimInput,
  record: HostUpdateAttemptRecord,
  intent: HostUpdateBoundIntent,
): ExecutorClaimSelection {
  return {
    kind: "claim",
    request: {
      targetVersion: record.targetVersion,
      trigger: record.trigger,
      action: intent === "continue" ? "continue" : "activate",
      expected: attemptIdentityOf(record),
      newAttemptId: randomUUID(),
      initialPhase: "preparing",
      initialContinuation: null,
      claim: null,
    },
  };
}

function strictlyNewer(candidate: string, floor: string): boolean {
  const comparison = compareHostVersions(candidate, floor);
  return comparison.comparable && comparison.ordering === "greater";
}

// ---------------------------------------------------------------------------
// The explicit request's version binding (#1752 round 14)
// ---------------------------------------------------------------------------

/**
 * The version an EXPLICIT `host update <version>` is bound to, or `null` for
 * an implicit "latest".
 *
 * It is the ARGUMENT, not the claim's target, and the difference matters on
 * exactly one arm. For every arm that delivers bytes the two are the same
 * string - `resolveUpdatePlan` sets `targetVersion` from `versionRequest`
 * verbatim - but the activation-debt claim's target is the INSTALL RECORD's
 * version (`selectDebtStart`), which is precisely the value the binding must
 * be able to disagree with. Reading the claim there would compare the record
 * against itself and pass every time.
 */
function requestedVersion(args: HostUpdateRunArgs): string | null {
  return args.versionRequest;
}

export class DesktopActivationHostChangedError extends Error {
  constructor() {
    super("The running host changed during the activation handoff");
  }
}

function assertDesktopActivationGeneration(
  args: HostUpdateRunArgs,
  installed: HostInstallRecord,
): void {
  if (
    args.desktopActivation !== undefined &&
    args.desktopActivation.installGeneration !== installGenerationOf(installed)
  ) {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_INSTALL_RECORD_INVALID,
      message: "host update: the installed host changed before activation",
      details: { environment: args.environment },
      exitCode: 1,
    });
  }
}

/**
 * The refusal a reading that NAMES a record owes an explicit request, or
 * `null` when the record is the request (or there is no request to hold it
 * to).
 *
 * Identity is the STRING, the grain the apply binding uses: the request
 * resolved to a catalog version and the record names the catalog version it
 * committed, so the same artifact reads equal and `2.0.0+hotfix` is another
 * artifact. A record that is not a release version (`local-*`,
 * `host install --file`) is by construction not the requested one - it cannot
 * be compared, and it is exactly a record another actor wrote.
 *
 * A record NEWER than the request is the fact the promote-time discard
 * reports as `E_HOST_UPDATE_NOT_NEWER`, so it carries that code and the same
 * remedies - and, like it, is a SUPERSEDED request: `writeFailure` ends the
 * attempt `superseded` and the mirror withdraws the marker, rather than
 * stamping a `failed` over a request nothing went wrong with (D-46). Any other
 * mismatch is `E_UNEXPECTED`, a failure before any disruption that IS stamped
 * over this run's own record, naming the version it announced.
 */
function installedVersionMismatch(
  expectedInstalledVersion: string | null,
  installedVersion: string,
): CliError | null {
  if (
    expectedInstalledVersion === null ||
    installedVersion === expectedInstalledVersion
  ) {
    return null;
  }
  const comparison = compareHostVersions(
    installedVersion,
    expectedInstalledVersion,
  );
  const details = {
    expectedInstalledVersion,
    actualInstalledVersion: installedVersion,
  };
  if (comparison.comparable && comparison.ordering === "greater") {
    return cliError({
      code: CLI_ERROR_CODES.HOST_UPDATE_NOT_NEWER,
      message: `host update: the installed host is ${installedVersion}, newer than the ${expectedInstalledVersion} this run was updating to - another actor installed it meanwhile; nothing was restarted. Run 'traycer host status' to see what is installed and running, or pass --allow-downgrade to install ${expectedInstalledVersion} over it`,
      details,
      exitCode: 1,
    });
  }
  return cliError({
    code: CLI_ERROR_CODES.UNEXPECTED,
    message: `host update: the installed host is ${installedVersion}, not the ${expectedInstalledVersion} this run was updating to - another actor changed the install before it could be activated; nothing was restarted. Run the update again`,
    details,
    exitCode: 1,
  });
}

/** Every reading that NAMES a record, held to the request. */
function refuseReadingAgainstRequest(
  reading: ActivationReading,
  requested: string | null,
): void {
  if (reading.kind === "no-install") return;
  const mismatch = installedVersionMismatch(
    requested,
    reading.installedVersion,
  );
  if (mismatch !== null) throw mismatch;
}

async function readInstalledUnderLock(
  environment: Environment,
  selection: SelectionFacts,
): Promise<HostInstallRecord> {
  const installed = await readHostInstallRecord(environment);
  if (installed === null) throw hostNotInstalled(environment);
  selection.installedUnderLock = installed;
  return installed;
}

function hostNotInstalled(environment: Environment): CliError {
  return cliError({
    code: CLI_ERROR_CODES.HOST_NOT_INSTALLED,
    message: `host update: no host installed for environment=${environment}; run 'traycer host install' first`,
    details: { environment },
    exitCode: 1,
  });
}

function baselineFrom(
  identity: HostUpdatePlanIdentity,
  allowDowngrade: boolean,
  acceptStoreFormatLoss: boolean,
): HostUpdateAttemptClaimBaseline {
  return {
    installedVersion: identity.installedVersion,
    installGeneration: identity.installGeneration,
    stageFingerprint: identity.stageFingerprint,
    allowDowngrade,
    acceptStoreFormatLoss,
  };
}

/**
 * Whether the store-format floor may be overridden on this arm: the consent
 * this invocation carries, OR the consent the park's claim recorded.
 *
 * The claim is what makes a bound resume work at all. `host.update.continue`
 * spawns `host update --intent continue` with no `--accept-store-format-loss`
 * (the dispatcher never carries it, the same way it never carries
 * `--allow-downgrade`), so a downgrade the person consented to through
 * "Install anyway" would park on a busy host and then be refused by the very
 * floor that consent was given for. The claim carries the authorization the
 * park was made under, exactly as `allowDowngrade` does in `selectBoundResume`.
 * A fresh run's claim was just minted from `args`, so the two operands agree
 * there and this only ever decides a RESUME.
 *
 * Not only the bound one. `selectClaim` routes an UNBOUND `host update` onto
 * `resumeSelection` when the plan's target equals the parked record's, so a
 * plain `traycer host update <that version>` with no flag also inherits the
 * park's consent - correctly, since it is the same attempt finishing the same
 * move the consent was given for. A resume onto a DIFFERENT target is a
 * different move and takes a fresh claim, hence fresh consent.
 */
function storeFormatLossAccepted(input: RunArmInput): boolean {
  return (
    input.args.acceptStoreFormatLoss ||
    input.claim.record.claim?.acceptStoreFormatLoss === true
  );
}

function installGenerationOf(record: HostInstallRecord): string {
  // The RECORD, not a rebuilt literal: this string is compared byte-for-byte
  // against the one `host start`'s relaunch admission computes, and a
  // per-site field mapping is what could drift between them silently.
  return encodeInstallGeneration(record);
}

// ---------------------------------------------------------------------------
// One writer, fixed barriers (Plan D2, D3)
// ---------------------------------------------------------------------------

/**
 * Every record write this run makes, on one queue.
 *
 * One in-flight write; `progress` coalesces (latest wins, one queued) and a
 * barrier discards whatever tick is still queued. A write failure is STORED:
 * it rejects the barrier that issued it and is rethrown by the next call, so
 * an arm can never pass a barrier that did not land and go on to actuate.
 */
class AttemptRecordWriter {
  private held: HostUpdateAttemptIdentity;
  private phaseNow: HostUpdateAttemptPhase;
  private continuationNow: HostUpdateAttemptContinuation;
  /** Never rejects: it is the serialization point, not an error channel. */
  private current: Promise<void> = Promise.resolve();
  private queuedTick: HostUpdateAttemptProgress = null;
  private failure: unknown = null;
  private disposed = false;
  private lastTickAtMs = 0;
  private lastTickPercent: number | null = null;

  constructor(
    /**
     * The segment's own write, built by `update-executor.ts` next to
     * `complete`. This class holds no capability and no host home: the
     * contender module is a two-importer module by construction (the shared
     * barrel and the executor), so an executing caller writes through the
     * closure it was handed or not at all - and `clients/shared`'s
     * architecture suite pins exactly that.
     */
    private readonly advance: AdvanceExecutorSegment,
    private readonly mirror: MarkerMirror,
    record: HostUpdateAttemptRecord,
  ) {
    this.held = attemptIdentityOf(record);
    this.phaseNow = record.phase;
    this.continuationNow = record.continuation;
  }

  get phase(): HostUpdateAttemptPhase {
    return this.phaseNow;
  }

  /** Whether the record has already reached a park or a terminal. */
  get settled(): boolean {
    return isTerminalPhase(this.phaseNow) || isParkedPhase(this.phaseNow);
  }

  /** A download tick. Fire-and-forget by contract: progress never blocks. */
  progress(tick: HostUpdateAttemptProgress): void {
    if (this.disposed || this.failure !== null || tick === null) return;
    if (!this.tickIsWorthWriting(tick)) return;
    this.queuedTick = tick;
    this.current = this.current.then(async () => {
      const queued = this.queuedTick;
      // `null` here means a barrier discarded it while it waited.
      if (queued === null || this.disposed) return;
      this.queuedTick = null;
      try {
        await this.commit({
          phase: this.phaseNow,
          continuation: this.continuationNow,
          progress: queued,
          error: null,
          claimRefresh: null,
          verification: null,
          nowIso: new Date().toISOString(),
        });
      } catch (err) {
        this.failure ??= err;
      }
    });
  }

  /**
   * Require an explicit choice. Pass `null` to carry the baseline within
   * one install state. On `applying` → `restarting` after a swap, refresh
   * the generation even for a same-version reinstall, which mints a new id.
   * A missing install record also yields a null refresh, so null does not
   * prove the install stayed unchanged.
   */
  async phaseWrite(
    phase: HostUpdateAttemptPhase,
    claimRefresh: AttemptClaimRefresh | null,
  ): Promise<void> {
    await this.barrier({
      phase,
      continuation: this.continuationNow,
      progress: null,
      error: null,
      claimRefresh,
      verification: null,
      nowIso: new Date().toISOString(),
    });
    // AFTER the barrier drains, never inside `commit`.
    //
    // `commit` runs inside this writer's serialized queue, so a park or fail
    // issued from there enqueues BEHIND the very commit that issued it and
    // the run deadlocks.
    await this.abortOnConcurrentLegacyUpdater(phase);
  }

  async park(
    phase: "waiting-for-work" | "waiting-to-activate",
    refresh: AttemptClaimRefresh | null,
  ): Promise<HostUpdateAttemptIdentity> {
    await this.barrier({
      phase,
      continuation: phase === "waiting-for-work" ? "resume-apply" : "activate",
      progress: null,
      error: null,
      claimRefresh: refresh,
      verification: null,
      nowIso: new Date().toISOString(),
    });
    return this.held;
  }

  fail(error: {
    readonly code: string;
    readonly message: string;
    readonly phase: string;
  }): Promise<void> {
    return this.barrier({
      phase: "failed",
      continuation: null,
      progress: null,
      error,
      claimRefresh: null,
      verification: null,
      nowIso: new Date().toISOString(),
    });
  }

  /**
   * Another actor can deliver or outgrow the target. `superseded` is legal
   * from every active phase and carries no error. The GUI projects it as
   * idle or drops the record. A spurious failure can persist because the
   * CLI and older hosts need the exact target running to clear it, while
   * current hosts can suppress it on a newer version.
   *
   * Carries the same `held` identity discipline as every other advance - it
   * goes through `barrier` and the segment's own closure - so a segment whose
   * claim was superseded underneath it is rejected here as it is anywhere
   * else, rather than terminalizing a record it no longer owns.
   */
  supersede(): Promise<void> {
    return this.barrier({
      phase: "superseded",
      continuation: null,
      progress: null,
      error: null,
      claimRefresh: null,
      verification: null,
      nowIso: new Date().toISOString(),
    });
  }

  /** Settles the in-flight write through the closure and drops the queue. */
  async dispose(): Promise<void> {
    this.disposed = true;
    this.queuedTick = null;
    await this.current;
  }

  private async barrier(advance: AttemptAdvance): Promise<void> {
    // Queued ticks are DISCARDED, not flushed: the phase this barrier writes
    // is what the record should say next, and a tick landing after it would
    // describe a phase the run has left.
    this.queuedTick = null;
    await this.current;
    if (this.failure !== null) throw this.failure;
    const op = this.commit(advance);
    this.current = op.catch(() => undefined);
    try {
      await op;
    } catch (err) {
      this.failure ??= err;
      throw err;
    }
  }

  private async commit(advance: AttemptAdvance): Promise<void> {
    const outcome = await this.advance({
      kind: "advance",
      held: this.held,
      advance,
    });
    if (outcome.kind !== "committed") {
      throw cliError({
        code: CLI_ERROR_CODES.HOST_INSTALL_RECORD_INVALID,
        message: `host update: the attempt record refused a ${advance.phase} write`,
        details: {
          phase: advance.phase,
          outcome: outcome.kind,
          reason: outcome.kind === "rejected" ? outcome.reason : outcome.cause,
        },
        exitCode: 1,
      });
    }
    this.held = outcome.identity;
    this.phaseNow = outcome.record.phase;
    this.continuationNow = outcome.record.continuation;
    await this.mirror.record(outcome.record);
  }

  /**
   * The detective half's firing point (ticket 07).
   *
   * HERE rather than at the claim boundary, and the reason is the whole
   * finding: the evidence is a transition, this is the only thing that runs
   * REPEATEDLY inside the segment, and the mirror it just called is the only
   * thing that knows whether its own write landed. A claim-time check sees
   * one sample and cannot tell a stale marker from a live updater.
   *
   * Re-entrancy needs no guard, and that is a property of WHERE this runs
   * rather than luck: only `phaseWrite` calls it, and the park/fail it issues
   * go through `barrier`/`commit`, which do not.
   */
  private async abortOnConcurrentLegacyUpdater(
    phase: HostUpdateAttemptPhase,
  ): Promise<void> {
    if (!this.mirror.foreignTakeoverObserved) return;
    const verdict = decideLegacyMarkerConcurrency({
      legacyMarkerPresent: true,
      attemptPhase: phase,
    });
    if (verdict.kind === "clear") return;
    // Park or terminalize per the disposition the pure function chose, then
    // throw. The record must not be left `active` describing a segment that
    // is about to stop running.
    if (verdict.disposition === "park") {
      await this.park("waiting-for-work", null);
    } else {
      await this.fail({
        code: "concurrent-legacy-updater",
        message: verdict.diagnostic,
        phase,
      });
    }
    throw cliError({
      code: CLI_ERROR_CODES.HOST_UPDATE_CONCURRENT_LEGACY_UPDATER,
      message: `host update: ${verdict.diagnostic}`,
      details: { phase, disposition: verdict.disposition },
      exitCode: 1,
    });
  }

  private tickIsWorthWriting(
    tick: Exclude<HostUpdateAttemptProgress, null>,
  ): boolean {
    const now = Date.now();
    const percent = tick.percent;
    const farEnough =
      percent !== null &&
      (this.lastTickPercent === null ||
        Math.abs(percent - this.lastTickPercent) >= PROGRESS_MIN_PERCENT_DELTA);
    if (now - this.lastTickAtMs < PROGRESS_MIN_INTERVAL_MS && !farEnough) {
      return false;
    }
    this.lastTickAtMs = now;
    this.lastTickPercent = percent;
    return true;
  }
}

function downloadTick(info: ProgressInfo): HostUpdateAttemptProgress {
  if (info.stage !== "download") return null;
  if (info.percent === null && info.bytes === null) return null;
  return {
    percent: info.percent,
    bytes: info.bytes,
    totalBytes: info.totalBytes,
  };
}

// ---------------------------------------------------------------------------
// The arms
// ---------------------------------------------------------------------------

interface RunArmInput {
  readonly shutdown: UpdateShutdownOptions | undefined;
  readonly args: HostUpdateRunArgs;
  readonly plan: RunPlan;
  readonly requireExistingStage: boolean;
  readonly selection: SelectionFacts;
  readonly mirror: MarkerMirror;
  readonly writerRef: { current: AttemptRecordWriter | null };
  readonly onProgress: (info: ProgressInfo) => void;
  readonly capability: UpdateMutationCapability;
  readonly claim: Extract<ExecutorClaimOutcome, { readonly kind: "claimed" }>;
  readonly complete: CompleteExecutorSegment;
  /**
   * The segment's own non-terminal write. `capability` stays alongside it
   * because the ACTUATORS still take it directly - the apply, the stop, the
   * downgrade installer and `withCliAttemptMutation` all do - but no writer in
   * this file holds it any more.
   */
  readonly advance: AdvanceExecutorSegment;
  /**
   * The pre-claim refusal's answer when it let the run go on over a task
   * another account owns: no host of this account's ran through that task,
   * and none can start through it after the swap (`postSwapStartFailure`).
   */
  readonly preSwapWarning: ServiceRegistrationWarning | null;
}

async function runArm(input: RunArmInput): Promise<LegacyHostUpdateResult> {
  const { claim, mirror } = input;
  // The ENTRY mirror, before the first actuator: the lock holder owns the
  // marker, so whatever the path holds is taken over here. The claim write
  // itself was made by the executor core, which the writer never sees.
  await mirror.record(claim.record);
  const writer = new AttemptRecordWriter(input.advance, mirror, claim.record);
  input.writerRef.current = writer;
  try {
    const live = await revalidateInstallIdentity(input, writer);
    return await runArmBody(input, writer, live);
  } catch (err) {
    if (err instanceof CliError && err.code === CLI_ERROR_CODES.HOST_BUSY) {
      // A PARK, not a failure: every busy gate on this path runs BEFORE it
      // touches the install, so nothing has changed except that a stage may
      // now be waiting. Never a `failed` write.
      throw err;
    }
    // A record that already settled said what happened - the identity
    // re-validation's `install-changed`, the evidence loop's `verify-timeout`.
    // Stamping a second cause over it would replace the specific with the
    // generic.
    if (!writer.settled) await writeFailure(writer, err, mirror.disturbed);
    throw err;
  } finally {
    input.writerRef.current = null;
    await writer.dispose().catch(() => undefined);
  }
}

/**
 * The terminal this arm's error deserves.
 *
 * A promote-time discard or a newer installed version can raise
 * `E_HOST_UPDATE_NOT_NEWER`. Supersede that request. Other mismatches,
 * including older or non-release installs, and lost downloads or changed
 * stages warrant failure.
 *
 * Pre-disruption only. Past the stop the host's state is this run's doing:
 * whatever it then finds installed, the run left a host mid-flight and that is
 * a failure to report, not a request someone else fulfilled. The marker mirror
 * applies the same cut to its own withdrawal, from the same flag.
 */
async function writeFailure(
  writer: AttemptRecordWriter,
  err: unknown,
  disturbed: boolean,
): Promise<void> {
  const phase = writer.phase;
  // The executor's refused completion leaves the writer unsettled. Keep
  // the record available for recovery instead of recording a false failure.
  // This code is safe to exempt only because `recordNotConcluded` is its
  // sole source and requires verified health at the target. Reusing it
  // before verification could strand an active record.
  if (
    err instanceof CliError &&
    err.code === CLI_ERROR_CODES.HOST_UPDATE_RECORD_NOT_CONCLUDED
  ) {
    return;
  }
  const superseded =
    !disturbed &&
    err instanceof CliError &&
    err.code === CLI_ERROR_CODES.HOST_UPDATE_NOT_NEWER;
  try {
    if (superseded) {
      await writer.supersede();
      return;
    }
    const code = err instanceof CliError ? err.code : "unexpected";
    const message = err instanceof Error ? err.message : String(err);
    // Older clients render this durable error verbatim. Keep the thrown CLI
    // error intact for a terminal, but store safe copy for every client and
    // for the progress marker that mirrors this record.
    await writer.fail({
      code,
      message: hostUpdateFailureMessage(code, message),
      phase,
    });
  } catch {
    // The writer already stored its own failure; the arm's error is the one
    // worth reporting, and a second write cannot repair the first.
  }
}

/**
 * Identity re-validation under the lock, before the first actuator.
 *
 * Compare both version and generation. After accounting for this attempt's
 * own swap and explicit request mismatches, a remaining mismatch is written
 * `failed {install-changed}` WITHOUT touching bytes - terminal, never a
 * refusal, because a same-target park admits only a resume and a refusal
 * would leave a park nothing can start over while a level-triggered
 * reconciler re-spawned it every idle tick.
 */
async function revalidateInstallIdentity(
  input: RunArmInput,
  writer: AttemptRecordWriter,
): Promise<HostInstallRecord | null> {
  const live = await readHostInstallRecord(input.args.environment);
  const baseline = input.claim.record.claim;
  // A claim-less upgrade park compares nothing: there is no baseline to be
  // equal to, and a refresh may not grant an authorization nobody issued.
  if (baseline === undefined) return live;
  const matches =
    live !== null &&
    live.version === baseline.installedVersion &&
    installGenerationOf(live) === baseline.installGeneration;
  if (matches) return live;
  // ...or the install moved to this attempt's OWN target because this attempt
  // is what put it there. Not a foreign change, and the baseline is simply
  // stale (Linux E6L, Q5).
  if (
    live !== null &&
    installedByThisAttempt(input.claim.record, baseline, live)
  ) {
    return live;
  }
  // Compare against an explicit request first. If another actor installed
  // a higher version, throw so `writeFailure` can supersede the attempt
  // and withdraw its marker. An implicit request has no version to outgrow
  // and falls through to `install-changed`.
  if (live !== null) {
    const outgrown = installedVersionMismatch(
      requestedVersion(input.args),
      live.version,
    );
    if (outgrown !== null) throw outgrown;
  }
  const message = `host update: the installed host changed while attempt ${input.claim.identity.attemptId} was waiting (expected ${baseline.installedVersion}, found ${live?.version ?? "none"})`;
  await writer.fail({
    code: "install-changed",
    message,
    phase: "preparing",
  });
  throw cliError({
    code: CLI_ERROR_CODES.HOST_INSTALL_RECORD_INVALID,
    message,
    details: {
      environment: input.args.environment,
      attemptId: input.claim.identity.attemptId,
      expectedInstalledVersion: baseline.installedVersion,
      installedVersion: live?.version ?? null,
    },
    exitCode: 1,
  });
}

/**
 * Does the live install record read as THIS attempt's own work, rather than
 * as a foreign change the baseline comparison above is there to catch?
 *
 * ## The seam this closes (Linux E6L, Q5)
 *
 * A crash after the swap can leave the pre-swap baseline at `restarting`.
 * Calling that a foreign install would terminalize the attempt and leave
 * the host down despite `recoveryContinuation` verifying the installed
 * target under the lock.
 *
 * ## Q12 moved the baseline, and this clause did NOT retire with it
 *
 * `afterSwap` normally refreshes the generation at `restarting`, so the
 * primary equality check succeeds. Older records can still carry the
 * pre-swap baseline. A missing install record at refresh time produces
 * the same result because `generationWrittenBySwap` returns `null`.
 * This fallback remains necessary even when all writers support refresh.
 *
 * ## The trap, stated because nothing red will state it for you
 *
 * Keep the `update-run.test.ts` recovery case with an unreadable install
 * record across `afterSwap`. Readable fixtures can pass the primary check
 * without exercising this fallback.
 *
 * ## Why the CONTINUATION is the carrier, and not the phase
 *
 * The rule is "the install equals the attempt's own target AND this attempt
 * is past the swap". The phase cannot say the second half here: `resumedRecord`
 * lands EVERY recovery resume at `preparing`, for both continuations and by
 * design, so the `restarting` / `verifying` the killed run left behind is gone
 * before this code sees the record. A phase test at this site would never
 * fire.
 *
 * The continuation survives, and says exactly the right thing. Quoting
 * `resumedRecord`'s own comment on retaining it: it "is what still says
 * 'bytes are already placed, do not re-apply' if this segment dies before it
 * reaches its next write". And it is not testimony - `recoveryContinuation`
 * returns `activate` ONLY when the installed artifact is attested-verified at
 * this record's `targetVersion`, decided under this same lock from bytes it
 * hashed itself.
 *
 * ## The move this forgives is exactly one, and only once
 *
 * A baseline that ALREADY names the target has nothing left to explain: this
 * attempt's swap is accounted for in it, so any later difference is somebody
 * else's. That is what keeps the rule narrow enough to leave the
 * re-materialized park terminal - a `waiting-to-activate` park whose baseline
 * was refreshed to 2.0.0 at the park and whose install is now a DIFFERENT
 * 2.0.0 is `host install --force` re-landing bytes this claim never
 * authorized, and version equality alone cannot see it. Only the pre-swap
 * baseline → target step is forgiven, which is the one step the attempt
 * itself performed.
 *
 * ## The narrow case this ACCEPTS, stated rather than denied (cold review B)
 *
 * That protection is conditional on a refresh that can fail quietly, so there
 * is one park this rule does forgive. `readClaimRefresh` returns
 * `{ refresh: null }` when `readHostInstallRecord` reads nothing, `park()`
 * passes that through, and `refreshedClaimBaseline` retains the PRIOR
 * baseline - so a `waiting-to-activate` park whose install-record read
 * transiently failed keeps its PRE-swap baseline. All three clauses then hold
 * on the next resume, and a foreign same-version install landed in the
 * meantime is forgiven with no generation comparison.
 *
 * It is accepted, not overlooked. It needs a transient read failure at park
 * time AND a foreign same-version install before the resume; the alternative
 * is refusing every genuine E6L recovery to catch it. The durable fix is at
 * the other end - a park should not silently keep a baseline it could not
 * refresh - and belongs with `readClaimRefresh`, not here.
 *
 * A fourth clause requiring the baseline's generation to differ from the live
 * one does NOT close it, and cannot: it is a tautology here. The second and
 * third clauses already force `baseline.installedVersion !== live.version`,
 * and two install records at different versions are necessarily different
 * generations, so such a clause is true whenever the first three are - in the
 * foreign case exactly as much as in the honest one.
 *
 * ## What still refuses, and why each one must
 *
 *  - `resume-apply`: the bytes are NOT placed, so a target-equal install is
 *    another actor consuming this park's stage - the case the plan requires
 *    to terminalize `install-changed` rather than resume (D19), because
 *    resuming would apply a stage that is no longer the reason this park
 *    exists;
 *  - a `null` continuation: a fresh start has placed nothing at all;
 *  - a baseline already AT the target: the re-materialized park above, still
 *    decided by the install generation;
 *  - any install that is neither the baseline nor the target: genuinely
 *    foreign, and today's terminal is unchanged.
 *
 * ## Why VERSION equality carries the target side
 *
 * The generation is not available to compare against: the pre-swap baseline
 * names the generation this attempt REPLACED, so there is nothing here that
 * records what its own swap wrote. Q12 does record it - but not on any path
 * that arrives HERE, which is the point of the section above: every record
 * that reaches this function is one whose swap-time refresh never landed.
 *
 * What decides instead is the layer that already looked:
 * `recoveryContinuation` returned `activate` only because the installed
 * artifact verified - hashed under this same lock - at this record's own
 * target. Re-deriving a stricter answer here from a baseline
 * that predates the swap would not be a second check; it would be a refusal
 * of the first one.
 *
 * The install record alone retains the new generation when refresh fails,
 * and a foreign installer can overwrite it.
 */
function installedByThisAttempt(
  record: HostUpdateAttemptRecord,
  baseline: HostUpdateAttemptClaimBaseline,
  live: HostInstallRecord,
): boolean {
  return (
    record.continuation === "activate" &&
    live.version === record.targetVersion &&
    baseline.installedVersion !== record.targetVersion
  );
}

/**
 * Which arm runs is the RECORD's decision first and the plan's second.
 *
 * A resumed park carries its continuation, and `install` on a same-target park
 * runs the continuation's arm - the resume - never the plan's, because the
 * plan is advisory and the record is what says what this attempt is.
 */
async function runArmBody(
  input: RunArmInput,
  writer: AttemptRecordWriter,
  live: HostInstallRecord | null,
): Promise<LegacyHostUpdateResult> {
  const continuation = input.claim.record.continuation;
  if (continuation === "activate") return activationArm(input, writer, live);
  if (continuation === "resume-apply") return resumedApplyArm(input, writer);
  const plan = input.plan;
  if (plan.kind === "activation-debt")
    return activationArm(input, writer, live);
  if (plan.plan.kind === "downgrade") return downgradeArm(input, writer);
  if (plan.plan.kind === "already-staged") {
    return applyArm(
      input,
      writer,
      await stageFingerprintForApply(
        input,
        input.claim.record.claim?.stageFingerprint ?? null,
      ),
      null,
    );
  }
  return upgradeArm(input, writer);
}

/**
 * The refusal a DISCARDED transfer owes an explicit request (#1752 round 14).
 *
 * The promote-time policy is right to keep what it kept; what changed is who
 * hears about it. A discard under an explicit request means the version the
 * caller named was not delivered, and saying so with the discard's own reason
 * beats letting the apply's version binding report a "replaced stage" it will
 * name the wrong cause for.
 */
function discardedExplicitRequestError(
  outcome: Extract<HostDownloadOutcome, { readonly outcome: "discarded" }>,
): CliError {
  const target = outcome.targetVersion;
  switch (outcome.reason) {
    case "not-newer-than-installed":
      return cliError({
        code: CLI_ERROR_CODES.HOST_UPDATE_NOT_NEWER,
        message: `host update: ${target} was downloaded, but the installed host is no longer older than it - another update landed meanwhile; nothing was applied. Run 'traycer host status' to see what is installed, or pass --allow-downgrade to install ${target} over it`,
        details: { targetVersion: target, reason: outcome.reason },
        exitCode: 1,
      });
    case "not-strictly-newer":
      return cliError({
        code: CLI_ERROR_CODES.UNEXPECTED,
        message: `host update: a newer host was staged while ${target} downloaded; nothing was applied - run the update again to install what is staged`,
        details: { targetVersion: target, reason: outcome.reason },
        exitCode: 1,
      });
    case "install-record-vanished":
      return cliError({
        code: CLI_ERROR_CODES.UNEXPECTED,
        message: `host update: the install record vanished while ${target} downloaded; nothing was applied - run 'traycer host doctor'`,
        details: { targetVersion: target, reason: outcome.reason },
        exitCode: 1,
      });
    case "automatic-refused-incomparable-installed":
      return cliError({
        code: CLI_ERROR_CODES.UNEXPECTED,
        message: `host update: the installed host's version cannot be compared with ${target}; nothing was applied - run 'traycer host status' to see what is installed`,
        details: { targetVersion: target, reason: outcome.reason },
        exitCode: 1,
      });
  }
}

/** Transfer, then apply. `beforeExtract` is the verified-bytes barrier. */
async function upgradeArm(
  input: RunArmInput,
  writer: AttemptRecordWriter,
): Promise<LegacyHostUpdateResult> {
  const { args } = input;
  const transfer = await transferUnderClaim(input, writer, args.versionRequest);
  const requested = requestedVersion(args);
  if (requested !== null && transfer.outcome === "discarded") {
    // An EXPLICIT request whose download was DISCARDED at promote time has
    // nothing of its own to apply. Decided HERE, before the apply, so a run
    // that has already decided not to act does not go on to open a mutation
    // lock and ask the installer about a stage it must not commit.
    const installed = await readHostInstallRecord(args.environment);
    // `not-newer-than-installed` covers EQUAL: the record can BE the request,
    // committed by another actor during the unlocked transfer (Desktop's
    // converge). That is the request DELIVERED, not discarded - and the
    // executor answers it the way it answers a consumed stage, one arm below.
    const deliveredByAnotherActor =
      transfer.reason === "not-newer-than-installed" &&
      installed !== null &&
      installed.version === input.claim.record.targetVersion;
    if (!deliveredByAnotherActor) {
      // The DISCARD's own reason, and only it. The record is deliberately NOT
      // put through `installedVersionMismatch` here: on this arm the record
      // being behind the request is the ordinary state of an upgrade that has
      // not landed yet, so holding it to the request would refuse every
      // discard as a changed handoff. The discard already carries the right
      // code - `not-newer-than-installed` IS the superseded request and
      // reports `E_HOST_UPDATE_NOT_NEWER`, which `writeFailure` ends
      // `superseded` with the marker withdrawn; every other reason is
      // `E_UNEXPECTED` and stamped.
      throw discardedExplicitRequestError(transfer);
    }
    return settleDeliveredByAnotherActor(
      input,
      writer,
      `host update: ${input.claim.record.targetVersion} was committed by another actor while it downloaded`,
    );
  }
  // The transfer's own promote-time policy may DISCARD what it fetched and
  // leave an unrelated stage standing (a pre-existing higher version is
  // `not-strictly-newer`, and no competing writer is needed for that). The
  // apply would then commit those bytes, because a null expected fingerprint
  // means "whatever is staged". So the stage is bound to the CLAIM's target
  // here, before any actuator, and the observed fingerprint - not the plan's,
  // which predates this very transfer - is what the apply is pinned to.
  return applyArm(
    input,
    writer,
    await stageFingerprintForApply(input, null),
    transfer,
  );
}

/** A resumed `resume-apply` park: re-download only when its stage is gone. */
async function resumedApplyArm(
  input: RunArmInput,
  writer: AttemptRecordWriter,
): Promise<LegacyHostUpdateResult> {
  const baseline = input.claim.record.claim;
  const target = input.claim.record.targetVersion;
  // A stage at the target is the one this resume applies, so its ML-DSA
  // evidence must be readable. A private downgrade neither applies nor
  // replaces the stage, so an unrelated stage's evidence does not stop it,
  // and any other stage present, readable or not, is a changed handoff below.
  const observed = await observeHostStage(input.args.environment);
  const staged = observed?.record ?? null;
  const stageIsHere = staged !== null && staged.version === target;
  if (input.requireExistingStage && !stageIsHere) {
    // Recovery authorized only the exact stage verified under the lock.
    // Never fall back to the parked update's ordinary re-download.
    return terminalizeStageMismatch(
      input,
      writer,
      staged,
      null,
      "the interrupted update resumed",
    );
  }
  if (stageIsHere) {
    if (observed?.evidenceReadable === false) {
      throw unreadableStageEvidenceError(input.args.environment);
    }
    return applyArm(
      input,
      writer,
      await stageFingerprintForApply(input, baseline?.stageFingerprint ?? null),
      null,
    );
  }
  if (
    baseline !== undefined &&
    baseline.allowDowngrade &&
    !strictlyNewer(target, baseline.installedVersion)
  ) {
    // A busy downgrade keeps no bytes: `installHostDowngrade` discards its
    // private source on any throw, so the resume re-downloads (Plan D14).
    // Safe to reach with a foreign stage present, and the reason is
    // structural: the downgrade installer stages into an owner-tokened temp
    // dir and commits from there, so its private download never PROMOTES
    // into the shared stage. An eligible newer stage keeps its id, sidecar
    // and bytes. The ordinary commit-time reconciliation still runs
    // (`reconcileHostStageWithAttempt`) and may remove a stale or invalid
    // stage - that is the reconcile rule's decision, not a transfer over it.
    await writer.phaseWrite("downloading", null);
    return downgradeArm(input, writer);
  }
  if (staged !== null) {
    // A stage IS here and it is NOT this park's. An ABSENT stage is a
    // legitimate re-download; this is a changed world, and re-downloading
    // over it would DESTROY it - the transfer below passes an explicit
    // version, and the settled promote-time policy for an explicit request is
    // replace-any-STAGE (D6), so it does not defend the bytes for us. The
    // park's authorization covered its own target and nothing else, so this
    // terminalizes before anything is fetched, let alone promoted.
    return terminalizeStageMismatch(
      input,
      writer,
      staged,
      null,
      "the resume was about to re-download",
    );
  }
  const transfer = await transferUnderClaim(input, writer, target);
  return applyArm(
    input,
    writer,
    await stageFingerprintForApply(input, null),
    transfer,
  );
}

/**
 * The stage FINGERPRINT this attempt pins its apply to, if any.
 *
 * The VERSION half of the binding is not here: it is the installer's
 * `expectedStagedVersion`, fed by `applyArm` with the claim's target (ticket
 * 08 decision 2 - one binding, decided before the busy gate and before
 * anything is announced). This function answers only the finer question the
 * version cannot: WHICH stage of that version.
 *
 * `claimFingerprint` is the claim's own expectation and wins where it exists -
 * it detects a stage REPLACED since the claim at the SAME version, which a
 * version check cannot see. It is deliberately NOT used on an arm whose own
 * transfer just ran: the claim's fingerprint predates that transfer, so
 * pinning to it would refuse the bytes this run just placed.
 *
 * A stage at any OTHER version contributes nothing: pinning its id would make
 * the installer answer `stage-fingerprint-mismatch` for what is really a
 * version mismatch, and the version binding says that in one sentence.
 */
async function stageFingerprintForApply(
  input: RunArmInput,
  claimFingerprint: string | null,
): Promise<string | null> {
  if (claimFingerprint !== null) return claimFingerprint;
  const staged = await readHostStagedRecord(input.args.environment);
  return staged !== null && staged.version === input.claim.record.targetVersion
    ? staged.stageId
    : null;
}

/**
 * The stage in front of this attempt is not the one it was authorized for.
 *
 * Terminal, and the same family as the identity re-validation above: the world
 * this claim was authorized against is not the world in front of it. Never a
 * refusal - a same-target park admits only a resume, so a refusal would leave
 * it for a level-triggered reconciler to re-spawn forever.
 */
interface ObservedStage {
  readonly version: string;
  readonly stageId: string | null;
}

async function terminalizeStageMismatch(
  input: RunArmInput,
  writer: AttemptRecordWriter,
  staged: ObservedStage | null,
  transfer: HostDownloadOutcome | null,
  moment: string,
): Promise<never> {
  const target = input.claim.record.targetVersion;
  const message = `host update: no stage for ${target} was present when ${moment} (found ${staged?.version ?? "none"})`;
  await writer.fail({ code: "install-changed", message, phase: "preparing" });
  throw cliError({
    code: CLI_ERROR_CODES.HOST_INSTALL_RECORD_INVALID,
    message,
    details: {
      environment: input.args.environment,
      attemptId: input.claim.identity.attemptId,
      targetVersion: target,
      stagedVersion: staged?.version ?? null,
      stagedFingerprint: staged?.stageId ?? null,
      // The transfer's own account of what it did, when there was one. A
      // `discarded` outcome is one cause and is not an error: the policy was
      // right to keep the newer stage, and wrong only if this attempt then
      // applied it. `null` means no transfer ran - which is the point of the
      // pre-transfer refusal, since a transfer here would have replaced the
      // very stage the mismatch is about.
      transferOutcome: transfer?.outcome ?? null,
      transferReason:
        transfer !== null && transfer.outcome !== "promoted"
          ? transfer.reason
          : null,
    },
    exitCode: 1,
  });
}

async function transferUnderClaim(
  input: RunArmInput,
  writer: AttemptRecordWriter,
  versionRequest: string | null,
): Promise<HostDownloadOutcome> {
  const { args } = input;
  const contenderOptions: StageMaintenanceContenderOptions = {
    environment: args.environment,
    reason: "host-update-stage",
    waitMs: CONTENDER_WAIT_MS,
    pollIntervalMs: CONTENDER_POLL_INTERVAL_MS,
    admission: "attempt-executor",
  };
  return downloadAndStageHostInSegment(
    {
      environment: args.environment,
      versionRequest,
      // Explicit-incomparable policy: a `local-*` install proceeds (D6 parity).
      automatic: false,
      onProgress: input.onProgress,
      registryClient: args.registryClient,
      // The record's `downloading` phase is the announcement; the coarse
      // marker follows it. Nothing extra to publish before the first byte.
      onWillDownload: null,
      // SHA and signature live inside `downloadAndVerify`, so this fires with
      // VERIFIED bytes on disk and an unbuilt tree - which is what `preparing`
      // means (Plan D3).
      beforeExtract: () => writer.phaseWrite("preparing", null),
      // This run IS the attempt the promote-time guard would otherwise yield
      // to; a foreign nonterminal record still wins (Plan D6).
      ownAttempt: input.claim.identity,
    },
    input.capability,
    contenderOptions,
  );
}

async function applyArm(
  input: RunArmInput,
  writer: AttemptRecordWriter,
  expectedStageFingerprint: string | null,
  transfer: HostDownloadOutcome | null,
): Promise<LegacyHostUpdateResult> {
  const { args } = input;
  const target = input.claim.record.targetVersion;
  if (writer.phase !== "preparing") await writer.phaseWrite("preparing", null);
  const contenderOptions = mutationContenderOptions(
    args.environment,
    "host-update-apply",
  );
  const outcome = await withCliAttemptMutation(
    input.capability,
    contenderOptions,
    async () => {
      try {
        // `maintenance`: this is `host update`'s own relaunch leg, bringing
        // back a run that already existed, whoever invoked the update.
        return await applyHostWithAttempt(
          input.capability,
          contenderOptions,
          "maintenance",
          {
            environment: args.environment,
            command: "host update",
            force: args.force,
            ...(input.shutdown === undefined
              ? {}
              : { shutdown: input.shutdown }),
            noService: false,
            // The apply arm can land older bytes too: a stage this executor did
            // not promote may be incomparable to the install, which reconcile's
            // stale-or-equal rule does not remove and no version test can prove
            // is an upgrade. `applyHost` gates it before its busy check. The
            // consent is the CLAIM's as much as the argument's - see
            // `storeFormatLossAccepted`.
            acceptStoreFormatLoss: storeFormatLossAccepted(input),
            expectedStageFingerprint,
            // The ONE version binding (#1752 round 10/14, ticket 08 decision 2).
            // The executor feeds the installer the CLAIM's target - not the
            // argument - because the claim is this attempt's authorization: an
            // implicit `latest` that resolved to 2.0.0 is as bound to 2.0.0 as
            // an explicit `--version 2.0.0`, and the stage another promoter
            // replaced in the unlocked wait must not be committed under either.
            // The installer decides it BEFORE the busy gate and before it
            // announces anything, and reports `stage-version-mismatch` having
            // consumed nothing.
            expectedStagedVersion: target,
            onProgress: input.onProgress,
            // Deliberately NO `onWillCommitStaged`: it fires BEFORE the
            // cooperative stop, so a denial there must still park from
            // `preparing`, and the coarse marker is record-driven now.
            onWillCommitStaged: null,
            onWillDisruptHost: () => input.mirror.markDisturbed(),
            hooks: {
              beforeSwapCommit: () => writer.phaseWrite("applying", null),
              afterSwap: async () =>
                writer.phaseWrite(
                  "restarting",
                  await generationWrittenBySwap(input.args.environment),
                ),
            },
          },
        );
      } catch (err) {
        if (err instanceof CliError && err.code === CLI_ERROR_CODES.HOST_BUSY) {
          // Parked from INSIDE the same lock span the busy decision was made
          // in, so the staged version the park records - and the message
          // quotes - cannot have moved out from under that decision the way a
          // read after the lock released could.
          throw await (writer.phase === "restarting"
            ? parkForActivation(input, writer, err, null)
            : parkForWork(input, writer, err));
        }
        throw err;
      }
    },
  );
  if (outcome.outcome === "no-op") {
    // The stage this attempt was going to commit was gone by the time it held
    // the lock: another actor consumed it - Desktop's launch converge, whose
    // `host apply` commits the bytes. Only on packaged macOS is that
    // `--no-service` (it restarts nothing); on Windows and Linux it is
    // `host apply --respect-hold`, which runs the full service lifecycle
    // (stop, swap, re-register, start).
    return settleDeliveredByAnotherActor(
      input,
      writer,
      `host update: nothing was staged for ${target} when the apply ran`,
    );
  }
  if (outcome.outcome === "stage-version-mismatch") {
    // The one binding's refusal, terminalized here: the installer decided it
    // and consumed nothing, and this is the same "the world this claim was
    // authorized against is not the world in front of it" family as every
    // other stage mismatch, so it takes the same terminal.
    return terminalizeStageMismatch(
      input,
      writer,
      { version: outcome.actualStagedVersion, stageId: null },
      transfer,
      "the apply ran",
    );
  }
  if (outcome.outcome === "stage-fingerprint-mismatch") {
    // A null actual fingerprint is not a REPLACED stage, it is an ABSENT one -
    // the same world the `no-op` arm above describes, reported under a
    // different name only because a pinned fingerprint is checked first
    // (`installer/apply.ts`: the fingerprint test precedes the no-stage
    // answer, so a consumed stage never reaches `no-op` when this attempt
    // pinned one). Route a consumed pinned stage through the same settlement
    // so we check whether another actor committed it.
    if (outcome.actualStageFingerprint === null) {
      return settleDeliveredByAnotherActor(
        input,
        writer,
        `host update: the stage for ${target} was gone when the apply ran`,
      );
    }
    // A DIFFERENT fingerprint is a stage that is present and is not this
    // claim's: bytes someone else promoted, which this attempt was never
    // authorized to commit. That stays the refusal (F1's family).
    throw cliError({
      code: CLI_ERROR_CODES.UNEXPECTED,
      message: "host update: staged handoff changed unexpectedly",
      details: {
        expectedStageFingerprint: outcome.expectedStageFingerprint,
        actualStageFingerprint: outcome.actualStageFingerprint,
      },
      exitCode: 1,
    });
  }
  await verifyUnderClaim(
    input,
    writer,
    postSwapStartFailure(outcome, input.preSwapWarning),
    leftWithoutService(outcome),
  );
  return projectApplied(outcome);
}

/**
 * A consumed stage, a downgrade already installed and an explicit download
 * discarded at its target all need the same checks, in order.
 *
 *  1. **The record is not the request.** Every reading that NAMES a record is
 *     held to an explicit request. A record another actor moved ABOVE it is a
 *     SUPERSEDED request - `E_HOST_UPDATE_NOT_NEWER`, which `writeFailure`
 *     ends `superseded` with the marker withdrawn, because nothing went
 *     wrong. Any other version is `E_UNEXPECTED` and IS stamped. Desktop's
 *     converge commits whatever ITS stage held, so this is the arm that keeps
 *     `host update --version X` from restarting the host onto Y under a
 *     confirmation, and a floor check, made for X.
 *  2. **The request is delivered AND running.** The attempt's target is
 *     installed and serving it: the work is done, by someone else. The
 *     ordinary evidence loop confirms both halves independently and the
 *     ordinary completion write ends the attempt, so the record completes,
 *     the marker clears and the run exits 0 - never a red failure for work
 *     that is finished, and never a success this run did not verify.
 *  3. **Delivered but NOT running.** A restart is owed. This attempt cannot
 *     pay it: re-entering the activation arm mid-attempt is not open to the
 *     executor, because a `waiting-to-activate` park may be BORN only from an
 *     `applying` write (transition core §continuation-phase-order), so a busy
 *     gate there would have no legal park and the record would be corrupted
 *     instead. It ends `superseded` - D-47, and D-46's logic unchanged:
 *     another actor delivered the request, so NOTHING failed, and a record
 *     must not carry an `error` for a state whose only remedy is a restart.
 *     The debt is durable (it is the disagreement between `install.json` and
 *     the live process), so the next plain `host update` meets the terminal
 *     record, sees the debt in its plan, and runs the debt arm - which IS born
 *     with `continuation: "activate"` - while the GUI, following the record to
 *     idle, offers the same restart from its activation-debt leg. Only the
 *     terminal user's exit code is non-zero, and it names the restart.
 *
 * Before disruption, a running target can also be `superseded` if the
 * continuation lacks the `applying` or `restarting` write required for
 * verification. The locked reading still proves delivery, so exit 0.
 * A missing install or an unresolved delivery after the request check
 * fails with `stage-missing`.
 */
async function settleDeliveredByAnotherActor(
  input: RunArmInput,
  writer: AttemptRecordWriter,
  failureMessage: string,
): Promise<LegacyHostUpdateResult> {
  const { args } = input;
  const target = input.claim.record.targetVersion;
  const contenderOptions = mutationContenderOptions(
    args.environment,
    "host-update-settle",
  );
  // Actuators release their mutation lock before returning. Reacquire it
  // to decide settlement and capture the projection from one observation,
  // so a concurrent install cannot answer a request for X with Y.
  const settled = await withCliAttemptMutation(
    input.capability,
    contenderOptions,
    async (): Promise<DeliverySettlement> => {
      const observed = await readHostInstallRecord(args.environment);
      // Nothing installed at all is the genuinely bad world, and it names no
      // record for the request to be held to.
      if (observed === null) {
        await writer.fail({
          code: "stage-missing",
          message: failureMessage,
          phase: writer.phase,
        });
        return { kind: "not-delivered" };
      }
      const reading = await classifyActivationAgainst(
        args.environment,
        observed,
      );
      refuseReadingAgainstRequest(reading, requestedVersion(args));
      if (
        reading.kind === "activated" &&
        reading.installedVersion === target &&
        canReachVerifying(input, writer)
      ) {
        return { kind: "verify-and-complete", observed };
      }
      // The request WAS delivered - the install record names exactly the
      // target - so nothing failed, whatever this segment is still allowed to
      // write. The pre-disruption cut is `writeFailure`'s, for its reason:
      // past the stop a host that is not running the target may be THIS run's
      // doing, and a run that left a host down reports a failure rather than
      // someone else's success.
      if (reading.installedVersion === target && !input.mirror.disturbed) {
        await writer.supersede();
        // Leave a `foreign-runtime` host running and exit 0 without suggesting
        // a restart. Report the non-release version from this same locked
        // reading.
        if (reading.kind === "foreign-runtime") {
          input.selection.foreignRuntimeVersion = reading.runningVersion;
          args.logger.info(
            "Host update left a non-release host running: nothing was activated",
            {
              environment: args.environment,
              installedVersion: reading.installedVersion,
              runningVersion: reading.runningVersion,
            },
          );
          return { kind: "left-foreign-runtime", observed };
        }
        if (reading.kind !== "activated") {
          return { kind: "restart-owed", reading };
        }
        // The locked reading confirms the requested version is running.
        // Only the continuation's phase rules prevent `complete`, so keep
        // `superseded` and report a successful no-op from this same record.
        args.logger.info(
          "Host update was delivered by another actor: the requested version is installed and running",
          {
            environment: args.environment,
            targetVersion: target,
            runningVersion: reading.installedVersion,
          },
        );
        return { kind: "delivered-and-running", observed };
      }
      await writer.fail({
        code: "stage-missing",
        message: failureMessage,
        phase: writer.phase,
      });
      return { kind: "not-delivered" };
    },
  );
  switch (settled.kind) {
    case "verify-and-complete":
      // Verified outside the lock, as every other arm verifies: the evidence
      // loop polls a live host and must not hold the mutation boundary while
      // it waits. The PROJECTION is still the record validated above, never a
      // re-read.
      // No swap and no service start happened on this settlement - the work
      // was already delivered - so there is no start error to report.
      await verifyUnderClaim(input, writer, null, false);
      return projectNoOp(settled.observed);
    case "delivered-and-running":
    case "left-foreign-runtime":
      return projectNoOp(settled.observed);
    case "restart-owed":
      throw deliveredByAnotherActorError(input, settled.reading, target);
    case "not-delivered":
      throw cliError({
        code: CLI_ERROR_CODES.UNEXPECTED,
        message: failureMessage,
        details: { environment: args.environment, targetVersion: target },
        exitCode: 1,
      });
  }
}

/**
 * What the settlement decided under its lock, so the answer can be ACTED on
 * after the lock is released without re-reading anything.
 *
 * `observed` is the install record the decision was made against and the one
 * the caller projects. Carrying it is the whole point: a second
 * `readHostInstallRecord` after the lock is exactly the unbound read C1 was.
 */
type DeliverySettlement =
  | {
      readonly kind: "verify-and-complete";
      readonly observed: HostInstallRecord;
    }
  | {
      readonly kind: "delivered-and-running";
      readonly observed: HostInstallRecord;
    }
  | {
      readonly kind: "left-foreign-runtime";
      readonly observed: HostInstallRecord;
    }
  | {
      readonly kind: "restart-owed";
      readonly reading: Exclude<
        ActivationReading,
        { readonly kind: "no-install" | "activated" | "foreign-runtime" }
      >;
    }
  | { readonly kind: "not-delivered" };

/**
 * What the terminal user is told when another actor delivered the request but
 * the host is NOT running it.
 *
 * Exit nonzero because the caller still needs a restart. The GUI sees
 * `superseded` because the install succeeded elsewhere.
 *
 * `E_HOST_NOT_RUNNING`, chosen because it is what is literally true and
 * because the remedy is a restart: the debt is durable (it is the disagreement
 * between `install.json` and the live process), so `traycer host restart` - or
 * the next plain `host update`, whose debt arm is born with
 * `continuation: "activate"` - pays it. There is no restart-required /
 * activation-owed code in the table to prefer over it.
 *
 * The sibling corner, where the target IS running and only the record's shape
 * forbids the success write, exits 0 from the caller (D-47b) and never reaches
 * this function - which is why `activated` is excluded from the parameter.
 */
function deliveredByAnotherActorError(
  input: RunArmInput,
  reading: Exclude<
    ActivationReading,
    { readonly kind: "no-install" | "activated" | "foreign-runtime" }
  >,
  target: string,
): CliError {
  const { environment } = input.args;
  return cliError({
    code: CLI_ERROR_CODES.HOST_NOT_RUNNING,
    message: `host update: ${target} is installed but the host is not running it - another actor committed it while this update ran. Run \`traycer host restart\` to finish.`,
    details: {
      environment,
      targetVersion: target,
      // `debt` names what is running; `no-live-host` has nothing to name, and
      // that null is honest rather than missing - the remedy is the same
      // restart either way. `foreign-runtime` never reaches here (D-51).
      runningVersion: reading.kind === "debt" ? reading.runningVersion : null,
    },
    exitCode: 1,
  });
}

/**
 * Whether this segment may still write `verifying`.
 *
 * A `resume-apply` continuation may not reach verification before it has
 * itself committed `applying` - that is the durable "these bytes are mine"
 * provenance, and the transition core rejects the write rather than trusting
 * the phase label. A resumed park that reached one of the
 * already-delivered arms without applying therefore takes the terminal, not
 * the success: the record cannot say it verified an apply it never made.
 */
function canReachVerifying(
  input: RunArmInput,
  writer: AttemptRecordWriter,
): boolean {
  // The two continuation rules, and ONLY them. Both say the same thing in
  // their own domain: a segment may claim a verification only for work it
  // actually did.
  //
  //  - `resume-apply` may not verify before it has written the `applying`
  //    that says the committed bytes are its own;
  //  - `activate` may not verify before it has written the `restarting` that
  //    says the restart was its own. That is the case cold review B's C4
  //    reaches: the debt cleared under the arm's own lock, so nothing was
  //    restarted, and this segment must not report a verification for another
  //    actor's activation. It takes the `superseded` answer instead.
  //
  // Settlement starts at `preparing` or later. Resumes and activation
  // start there, and downloads pass through `beforeExtract` first. If an
  // arm can settle from `downloading` or a park, add and test a general
  // phase transition guard before relying on the continuation rules.
  //
  // `input.claim.record.continuation` rather than the writer's for the same
  // reason: the only advances that change a writer's continuation are parks
  // and terminal writes, and this question is never asked after either.
  const continuation = input.claim.record.continuation;
  if (continuation === "resume-apply") {
    return (
      writer.phase === "applying" ||
      writer.phase === "restarting" ||
      writer.phase === "verifying"
    );
  }
  if (continuation === "activate") {
    return writer.phase === "restarting" || writer.phase === "verifying";
  }
  return true;
}

async function downgradeArm(
  input: RunArmInput,
  writer: AttemptRecordWriter,
): Promise<LegacyHostUpdateResult> {
  const { args } = input;
  const target = input.claim.record.targetVersion;
  const contenderOptions = mutationContenderOptions(
    args.environment,
    "host-update-downgrade",
  );
  let outcome: Extract<ApplyHostOutcome, { outcome: "applied" | "no-op" }>;
  try {
    outcome = await installHostDowngradeInSegment(
      {
        environment: args.environment,
        version: target,
        force: args.force,
        ...(input.shutdown === undefined ? {} : { shutdown: input.shutdown }),
        acceptStoreFormatLoss: storeFormatLossAccepted(input),
        onProgress: input.onProgress,
        // The coarse marker is record-driven here as on the apply arm, so
        // there is nothing to take over at this hook. See the field's doc.
        onBeforeCommit: async () => {},
        onWillDisruptHost: () => input.mirror.markDisturbed(),
        beforeExtract: () => writer.phaseWrite("preparing", null),
        hooks: {
          beforeSwapCommit: () => writer.phaseWrite("applying", null),
          // The version hold for this downgrade is written inside
          // `installHostDowngradeInSegment`, at the committed-swap boundary
          // under the same `withCliAttemptMutation` span and keyed on the
          // ACTUAL committed/previous records - not here, where a pre-lock
          // predecessor read would be stale against a cli-lock-only contender.
          afterSwap: async () =>
            writer.phaseWrite(
              "restarting",
              await generationWrittenBySwap(input.args.environment),
            ),
        },
      },
      input.capability,
      contenderOptions,
    );
  } catch (err) {
    if (err instanceof CliError && err.code === CLI_ERROR_CODES.HOST_BUSY) {
      throw await (writer.phase === "restarting"
        ? parkForActivation(input, writer, err, null)
        : parkForWork(input, writer, err));
    }
    throw err;
  }
  if (outcome.outcome === "no-op") {
    // The installer matched the requested version under lock and skipped
    // the busy gate and swap barriers, discarding its source. Check whether
    // the target is running. Activation here could need a park without
    // the required `applying` write. A higher installed version supersedes
    // the explicit request and withdraws the marker.
    return settleDeliveredByAnotherActor(
      input,
      writer,
      `host update: ${target} was already installed by another actor when the downgrade ran`,
    );
  }
  await verifyUnderClaim(
    input,
    writer,
    postSwapStartFailure(outcome, input.preSwapWarning),
    leftWithoutService(outcome),
  );
  return projectApplied(outcome);
}

/**
 * The bytes are committed. Recheck activation under the arm's lock before
 * deciding whether to restart the host.
 */
async function activationArm(
  input: RunArmInput,
  writer: AttemptRecordWriter,
  live: HostInstallRecord | null,
): Promise<LegacyHostUpdateResult> {
  const { args, selection } = input;
  const contenderOptions = mutationContenderOptions(
    args.environment,
    "host-update-activate",
  );
  if (live === null) throw hostNotInstalled(args.environment);
  let installed = live;
  let restarted = false;
  // ONE lock span across the gate, the stop and the relaunch, exactly as the
  // legacy arm holds one: a window between the stop and the relaunch is a
  // window in which another CLI can act on a host this run just took down.
  // The record writes inside it take no CLI lock of their own.
  await withCliAttemptMutation(input.capability, contenderOptions, async () => {
    // The record, re-read under THIS lock and held to the request, FIRST -
    // before the busy gate and before the stop. `live` was read under the
    // claim lock, which this arm does not hold: another actor can commit in
    // the gap, and a changed handoff must disturb nothing and take nothing
    // over. Refusing here rather than after the gate is what makes "nothing
    // was restarted" true in the message.
    const underLock = await readHostInstallRecord(args.environment);
    if (underLock === null) throw hostNotInstalled(args.environment);
    const mismatch = installedVersionMismatch(
      requestedVersion(args),
      underLock.version,
    );
    if (mismatch !== null) throw mismatch;
    assertDesktopActivationGeneration(args, underLock);
    if (args.desktopActivation !== undefined) {
      await refuseDesktopDisruptionOfForegroundRun(
        "host restart",
        args.environment,
        "desktop",
      );
    }
    installed = underLock;
    selection.installedUnderLock = underLock;
    // A service start can finish between selection and this lock without
    // changing the install record. Recheck the live host before gating,
    // parking or restarting a host that may already serve the target.
    const readingUnderLock = await classifyActivationAgainst(
      args.environment,
      underLock,
    );
    if (readingUnderLock.kind === "debt") {
      // The freshest "before" there is: what the host was serving at the
      // moment this arm decided to replace it.
      selection.underLockRunningVersion = readingUnderLock.runningVersion;
    }
    // As in `selectDebtStart`, act only on `debt` or `no-live-host`.
    // Leave `foreign-runtime` hosts alone. Delegate version reporting to
    // `settleDeliveredByAnotherActor`, whose locked reading determines
    // the outcome. The host can switch builds between these locks.
    if (
      readingUnderLock.kind !== "debt" &&
      readingUnderLock.kind !== "no-live-host"
    ) {
      return;
    }
    const controller = createServiceController();
    const label = serviceLabelFor(args.environment);
    // A live host on another version that no registration would start again:
    // stopping it would leave it down. Asked with the relaunch's own question
    // (`relaunchRegistration`), not `status`, which reads the registration
    // file the service manager may still hold loaded without. Refused before
    // the busy gate and before any stop - `--force` waives the gate, not this.
    if (
      readingUnderLock.kind === "debt" &&
      (await controller.relaunchRegistration(label)).kind === "none"
    ) {
      throw cliError({
        code: CLI_ERROR_CODES.HOST_UPDATE_RESTART_REQUIRED,
        message: restartRequiredMessage(underLock.version),
        details: { environment: args.environment, version: underLock.version },
        exitCode: 1,
      });
    }
    const requireCurrentDesktopHost = async (): Promise<void> => {
      if (
        args.desktopActivation !== undefined &&
        !(await args.desktopActivation.hostCurrent())
      ) {
        throw new DesktopActivationHostChangedError();
      }
    };
    try {
      // A missing publication gives the idle check nothing to query. The
      // strict stop adapter still needs proof of the addressed process's exit
      // before it can return a start-only result.
      if (!args.force && readingUnderLock.kind === "debt") {
        await assertHostNotBusy(args.environment);
      }
      const stopped = await stopHostForRestartWithAttempt(
        input.capability,
        contenderOptions,
        controller,
        label,
        { stagedUpdate: false, force: args.force, ...input.shutdown },
        args.desktopActivation === undefined
          ? () => input.mirror.markDisturbed()
          : async () => {
              await requireCurrentDesktopHost();
              input.mirror.markDisturbed();
            },
      );
      noteStopTargetProgress("stop-ran");
      // CARRY, not refresh - this arm places no bytes.
      //
      // The activation arm stops the host and relaunches it onto an install
      // an EARLIER segment already placed, so there is no swap here whose
      // generation could be recorded and `generationWrittenBySwap` would be
      // a lie about where the value came from.
      //
      // `parkForActivation` refreshes the baseline under lock when it can read
      // the install record. `resumedRecord` inherits the claim. Desktop
      // verification passes `claim: null` and relies on the executor's
      // recovery park.
      await writer.phaseWrite("restarting", null);
      await relaunchHostAfterRestartWithAttempt(
        input.capability,
        contenderOptions,
        "maintenance",
        controller,
        label,
        stopped,
      );
      restarted = true;
      // The reading this arm ACTED on, not a re-read: the same lock span
      // decided there was no live host and relaunched one.
      selection.activationStartedStoppedHost =
        stopped.shutdownMode === "require-cooperative"
          ? stopped.cooperativeExit !== true
          : readingUnderLock.kind === "no-live-host";
    } catch (err) {
      if (err instanceof DesktopActivationHostChangedError) {
        await writer.supersede();
        throw err;
      }
      if (err instanceof CliError && err.code === CLI_ERROR_CODES.HOST_BUSY) {
        let parked: CliError;
        try {
          parked = await parkForActivation(
            input,
            writer,
            err,
            args.desktopActivation === undefined
              ? null
              : requireCurrentDesktopHost,
          );
        } catch (changed) {
          if (changed instanceof DesktopActivationHostChangedError) {
            await writer.supersede();
          }
          throw changed;
        }
        throw parked;
      }
      throw err;
    }
  });
  // The debt cleared under this arm's own lock and nothing was touched. That
  // is the already-delivered world by another route, so it settles through
  // the same closure the other three arms do - which takes its own lock, holds
  // the record to the request, and picks between completing and `superseded`
  // by what this segment is allowed to write. Doing it here rather than
  // verifying inline matters: an activation claim that never restarted has
  // written no phase from which `verifying` is legal, and the record would
  // refuse the write.
  if (!restarted) {
    return settleDeliveredByAnotherActor(
      input,
      writer,
      `host update: ${installed.version} was activated by another actor while this update ran`,
    );
  }
  // The activation arm gates on `restarted` above rather than on an
  // installer-reported start error, so it has none to carry.
  await verifyUnderClaim(input, writer, null, false);
  // Projected as an UPDATE, not a no-op: `previousVersion` is what was
  // serving, which is what actually happened from the operator's seat. On the
  // `no-live-host` reading there is nothing running to name, so the plan's
  // last-seen running version is the best available fact about "before".
  const previousVersion =
    selection.underLockRunningVersion ??
    selection.lastSeenRunningVersion ??
    installed.version;
  return {
    ...projectNoOp(installed),
    previousVersion,
    serviceLifecycle: {
      priorServiceState: "running",
      stoppedBeforeSwap: false,
      postSwapAction: "restart",
      postSwapError: null,
    },
  };
}

// ---------------------------------------------------------------------------
// Parks and the evidence loop
// ---------------------------------------------------------------------------

function queuedUpdateMessage(
  target: string,
  staged: string | null,
  action: "Force update…" | "Restart",
): string {
  const stage =
    staged === null || staged === target ? "" : ` Host ${staged} stays staged.`;
  return `The update to ${target} is queued until the host finishes its work.${stage} To view it or choose ${action}, open Settings → this host → Updates in the Traycer app.`;
}

async function parkForWork(
  input: RunArmInput,
  writer: AttemptRecordWriter,
  busy: CliError,
): Promise<CliError> {
  const refresh = await readClaimRefresh(input.args.environment);
  await writer.park("waiting-for-work", refresh.refresh);
  // The staged version comes from the very read the PARK write recorded,
  // under the same lock span the busy decision was made in - never a later
  // re-read that could disagree with the decision it describes. A stage whose
  // evidence cannot be read neither installs nor downloads again on its own,
  // so the refusal promises neither.
  if (refresh.staged?.evidenceReadable === false) return busy;
  const staged = refresh.staged?.record.version ?? null;
  return cliError({
    code: CLI_ERROR_CODES.HOST_BUSY,
    message: queuedUpdateMessage(
      input.claim.record.targetVersion,
      staged,
      "Force update…",
    ),
    details: { stagedVersion: staged },
    exitCode: busy.exitCode,
  });
}

async function parkForActivation(
  input: RunArmInput,
  writer: AttemptRecordWriter,
  busy: CliError,
  confirmHost: (() => Promise<void>) | null,
): Promise<CliError> {
  const refresh = await readClaimRefresh(input.args.environment);
  if (confirmHost !== null) await confirmHost();
  const identity = await writer.park("waiting-to-activate", refresh.refresh);
  input.args.desktopActivation?.onParked(identity);
  // A stage can be waiting BESIDE the debt: the bytes for a later version are
  // staged while this park owes the restart onto the one already installed.
  // Named the way the apply arm's park names its own (D6), and read from the
  // very read the PARK write recorded, under the same lock span the busy
  // decision was made in (#1752 round 14). The activation resumes beside a
  // stage whose evidence cannot be read, so it is still queued, but that
  // stage is not named: it cannot be applied until its evidence can be read.
  const staged =
    refresh.staged?.evidenceReadable === false
      ? null
      : (refresh.staged?.record.version ?? null);
  return cliError({
    code: CLI_ERROR_CODES.HOST_BUSY,
    message: queuedUpdateMessage(
      input.claim.record.targetVersion,
      staged,
      "Restart",
    ),
    details: staged === null ? busy.details : { stagedVersion: staged },
    exitCode: busy.exitCode,
  });
}

/**
 * The generation the SWAP itself wrote (Q12).
 *
 * Called from `afterSwap`, where `readHostInstallRecord` returns the NEW
 * tree's record: `atomicSwap` is two renames and the install record lives
 * INSIDE the install directory (`hostInstallRecordPath` joins
 * `hostInstallDir`), so it moves with the tree rather than being rewritten
 * beside it, and there is no window in which the directory is the target's
 * while the record is still the old one. This assumes `installer/install.ts`
 * keeps the record in the tree. Local tests do not enforce that ordering.
 *
 * Why this advance and not the others: every other `phaseWrite` moves within
 * one installed state and has nothing new to say, so carrying the prior
 * baseline is right. `applying` is written by `beforeSwapCommit`, when the
 * baseline still describes the live install; `verifying` sits on the far side
 * of `restarting` in the same installed state. `applying -> restarting` is
 * the single advance that crosses a change of installed bytes.
 *
 * Precisely: what always goes stale across that edge is the install
 * GENERATION, not necessarily the version. Re-installing the same version
 * mints a new install id, so the baseline's version can still read correctly
 * while its generation no longer names the live install.
 *
 * ## Q12 is BEST-EFFORT, and the gap is invisible at the record
 *
 * This returns `null` when the install record cannot be read - the same
 * fail-open choice `readClaimRefresh` makes for a park, and for the same
 * reason: a baseline minted from a read that saw no install record is worse
 * than a stale one.
 *
 * A `null` refresh at `restarting` carries the pre-swap baseline. The
 * result is indistinguishable from an older writer's record, so retain
 * `installedByThisAttempt` in `revalidateInstallIdentity` even for new
 * records.
 *
 * ## The claimless asymmetry this cannot fix either
 *
 * `refreshedClaimBaseline` IGNORES a refresh on a record that carries no
 * claim at all, deliberately - "a legacy continuation cannot gain an
 * authorization nobody ever granted it". So on a claimless record this writes
 * nothing however specific the refresh is, and any consumer relying on the
 * recorded generation has to gate on the claim being present rather than
 * assume this ran.
 */
async function generationWrittenBySwap(
  environment: Environment,
): Promise<AttemptClaimRefresh | null> {
  return (await readClaimRefresh(environment)).refresh;
}

async function readClaimRefresh(environment: Environment): Promise<{
  readonly refresh: AttemptClaimRefresh | null;
  readonly staged: ObservedHostStage | null;
}> {
  const installed = await readHostInstallRecord(environment);
  // Bookkeeping, also run after a committed swap: it records the stage's
  // identity and must not fail on a stage it takes no decision on.
  const staged = await observeHostStage(environment);
  if (installed === null) {
    // Nothing readable to refresh with. `null` carries the record's prior
    // baseline unchanged, which beats minting one from a read that saw no
    // install record at all.
    return { refresh: null, staged };
  }
  return {
    refresh: {
      installedVersion: installed.version,
      installGeneration: installGenerationOf(installed),
      stageFingerprint: staged?.record.stageId ?? null,
    },
    staged,
  };
}

/**
 * Whether a refusal proves the host's CREDENTIAL PLANE evaluated us (Q21 fixup).
 *
 * A refusal naming a key set says a token was checked against one, which only a
 * coordination subsystem does. Anything else - a refusal at the handshake, a
 * bare `FORBIDDEN` - proves the host said no, not WHO said it, and the
 * difference is the whole reason this predicate exists: an older host may have
 * no coordination subsystem at all, so telling its operator to re-enrol names a
 * plane that does not exist on their machine.
 *
 * Coordination is absent through 1.1.11 (`release-provenance.json` points
 * to build `5b45e06a60`) and present at `host-v1.2.0-rc.1`. There is no
 * 1.1.12 release. Rely on refusal evidence independent of version.
 *
 * Matching host TEXT is not something this file does elsewhere and it is worth
 * saying why it is acceptable here: the string steers one sentence of prose and
 * nothing else. No decision, no record field, no token and no exit code reads
 * it. A miss costs the weaker of two true messages.
 */
function refusalNamesCredentialPlane(refusal: string): boolean {
  const lowered = refusal.toLowerCase();
  return lowered.includes("json web key set") || lowered.includes("jwks");
}

/**
 * What to tell the operator when a host refused this client's authenticated
 * call. A stale `host-id` can survive reinstalls, so retrying can
 * repeat the refusal. Recommend updating forward because older hosts
 * may have no enrollment to redo.
 */
function refusedMessage(target: string, refusal: string): string {
  const plane = refusalNamesCredentialPlane(refusal)
    ? `The host's credential plane answered and rejected this client, so retrying cannot change it.`
    : `The host at this version cannot authenticate this CLI's calls, and retrying cannot change that.`;
  return `host update: applied ${target} and the host is running it, but it REFUSED this client's authenticated call, so the update could not be verified: ${refusal}. The bytes ARE committed at ${target}. ${plane} Run 'traycer host doctor' to inspect the credential plane; updating forward to a newer host is the recovery.`;
}

/**
 * What to tell the operator when the host refused this client and the refresh
 * of this client's own sign-in was rejected as well. The update landed and the
 * host runs it; what failed is the CLI's credential, so the remedy is to sign
 * in again, not to update the host.
 */
function signInRejectedMessage(target: string): string {
  return `host update: applied ${target} and the host is running it, but this CLI's sign-in was rejected, so the update could not be verified. The bytes ARE committed at ${target}. Run 'traycer login' to sign in again, then 'traycer host status' to see the running host.`;
}

function restartRequiredMessage(target: string): string {
  return `host update: ${target} is installed, but the running host was not restarted because no Traycer host service is registered. To run ${target}, stop that host where it was started and start it again, or stop it and run 'traycer host service install'.`;
}

/** Why the swap's service step started no host: see `postSwapStartFailure`. */
interface PostSwapStartFailure {
  readonly reason: string;
  /** What brings the host back, as a clause; `null` when `reason` says it. */
  readonly remedy: string | null;
}

const SERVICE_START_REMEDY =
  "run 'traycer host service install' and then 'traycer host service start'.";

/**
 * Why the swap's service step started no host, or `null` when it asked the
 * service to start one: the verify leg's start error. A failure
 * (`postSwapError`), or a registration that finished without a start - one
 * its owner disabled (on this automatic run, a disable that landed during the
 * swap's own registration: every earlier one parked the run before its
 * claim), or another account's task (the re-registration refused, or the
 * pre-claim refusal's own warning when no host of this account's ran through
 * it). No host is coming either way, and waiting the whole verify budget for
 * one ended as `verify-timeout`, "did not become healthy", for a host that
 * was never started. Another account's task names its own way forward; the
 * others name the service repair.
 */
function postSwapStartFailure(
  outcome: {
    readonly postSwapError: string | null;
    readonly postSwapWarning: ServiceRegistrationWarning | null;
  },
  preSwapWarning: ServiceRegistrationWarning | null,
): PostSwapStartFailure | null {
  if (outcome.postSwapError !== null) {
    return { reason: outcome.postSwapError, remedy: SERVICE_START_REMEDY };
  }
  const warning = outcome.postSwapWarning ?? preSwapWarning;
  if (warning === null) return null;
  return {
    reason: warning.message,
    remedy:
      warning.code === CLI_ERROR_CODES.SERVICE_TASK_NOT_OWNED
        ? null
        : SERVICE_START_REMEDY,
  };
}

/**
 * Whether the swap had no service registration to act on, so it started no
 * host: an update never registers one, and leaves a `not-installed` service
 * alone (`createServiceInstallLifecycle`). A host run some other way keeps
 * serving the version it started with.
 */
function leftWithoutService(
  outcome: Extract<ApplyHostOutcome, { outcome: "applied" }>,
): boolean {
  return (
    outcome.serviceLifecycle?.priorServiceState === "not-installed" &&
    outcome.serviceLifecycle.postSwapAction === "none"
  );
}

/**
 * `verifying`, then the evidence loop, then the executor's terminal write.
 *
 * The loop is the success contract: exit 0 means installed AND running are
 * both VERIFIED at the target with the running host bound to this home. On
 * deadline the record says `failed {verify-timeout}` and the run exits
 * non-zero; there is no rollback (`applyHost`'s documented contract).
 */
async function verifyUnderClaim(
  input: RunArmInput,
  writer: AttemptRecordWriter,
  startFailure: PostSwapStartFailure | null,
  noServiceToRestart: boolean,
): Promise<void> {
  const postSwapError = startFailure === null ? null : startFailure.reason;
  const { args } = input;
  await writer.phaseWrite("verifying", null);
  const home = hostHomeDir(args.environment);
  const target = input.claim.record.targetVersion;
  // Derive the same stamp policy from the target as completion does under
  // lock, or a healthy pre-stamp host can pass polling and fail completion.
  const stampPolicy = decideHostStampPolicy(target, HOST_START_STAMP_FLOOR);
  const budgetMs = verifyBudgetFor(postSwapError, args.verifyBudgetMs ?? null);
  const pollMs = args.verifyPollIntervalMs ?? VERIFY_POLL_INTERVAL_MS;
  const started = Date.now();
  const deadline = started + budgetMs;
  let last: number | null = null;
  let longestGapMs = 0;
  let observations = 0;
  let rpcStep = "none";
  let consecutiveRefusals = 0;
  // Set once this run has seen the target installed and healthy. From then on
  // nothing below may stamp `failed`: every end is a commit or
  // `recordNotConcluded`.
  let seenHealthy = false;
  for (;;) {
    let observation = await observeAttemptRecoveryEvidence(
      args.environment,
      home,
      stampPolicy,
    );
    if (healthyAt(observation, target)) {
      const completion = await completeAfterHealthyCheck(input);
      if (completion.kind === "committed") {
        await input.mirror.record(completion.record);
        return;
      }
      // The completion reads the host again under its lock, and a host that
      // has just started can turn that one call away: a sandbox's host changes
      // its sign-in key a second or two after its start.
      observation = completion.observation;
      seenHealthy = true;
    }
    const { installed, running } = observation.evidence;
    const now = Date.now();
    observations++;
    if (last !== null) longestGapMs = Math.max(longestGapMs, now - last);
    last = now;
    rpcStep = observation.rpcStep ?? rpcStep;
    // Every attempt, at DEBUG: the whole shape the deadline will otherwise
    // summarise into one token, so a support log has the sequence and not just
    // the last frame. No pid and no path - `runningDiagnosis` already names
    // the pid outcome as a fixed string.
    args.logger.debug("Host update verify leg observed an unhealthy host", {
      environment: args.environment,
      targetVersion: target,
      installedKind: installed.kind,
      runningKind: running.kind,
      diagnosis: verifyDiagnosisToken(observation, target),
    });
    if (seenHealthy) {
      // A changed install is another actor's work, so only the running half is
      // worth another reading. Refusals do not end this wait early: the host
      // has already accepted this client once.
      if (
        installed.kind !== "verified" ||
        installed.version !== target ||
        Date.now() >= deadline
      ) {
        throw noLongerConfirmed(
          args.environment,
          target,
          "host-not-verified",
          verifyDiagnosisToken(observation, target),
        );
      }
      await delay(Math.min(pollMs, Math.max(0, deadline - Date.now())));
      continue;
    }
    // Stop early on two consecutive refusals. Even after a bearer retry,
    // one refusal may reflect token rotation. Reset on other readings to
    // give a restarting host its full budget. A missing stamp can mean
    // an older build or stale pid.json during restart. Leave that
    // distinction to version policy.
    const signInRejected = observation.runningDiagnosis === "sign-in-rejected";
    consecutiveRefusals =
      observation.runningDiagnosis === "host-refuses-authenticated-rpc" ||
      signInRejected
        ? consecutiveRefusals + 1
        : 0;
    const refused = consecutiveRefusals >= VERIFY_REFUSAL_STREAK_TO_STOP;
    if (refused || Date.now() >= deadline) {
      // Use one diagnostic message for the shell and the record's existing
      // error field so the two reports stay in sync.
      const diagnosis = verifyDiagnosisToken(observation, target);
      // A live host on another version, with nothing registered to restart
      // it. The leg still ran its whole budget, since whatever runs that host
      // may restart it, but this is no health failure: only that restart is
      // missing.
      const restartRequired =
        noServiceToRestart &&
        postSwapError === null &&
        diagnosis === "running-version-mismatch";
      // An absent host can mean service start failed or health timed out.
      // Distinguish service repair from host investigation. For a refusal,
      // suggest sign-in or updating forward. Point to host doctor for
      // inspection because host ensure can modify the installation.
      const message = refused
        ? signInRejected
          ? signInRejectedMessage(target)
          : refusedMessage(target, observation.runningRefusal ?? diagnosis)
        : restartRequired
          ? restartRequiredMessage(target)
          : postSwapError === null
            ? verificationMessage(target, diagnosis, observation)
            : `host update: applied ${target} but the service start failed, so the host never came up: ${postSwapError}. The bytes ARE committed at ${target}${startFailure === null || startFailure.remedy === null ? "." : `; ${startFailure.remedy}`} (probe: ${diagnosis})`;
      await writer.fail({
        code: refused
          ? HOST_UPDATE_REFUSES_RPC_CODE
          : postSwapError === null
            ? "verify-timeout"
            : "service-start-failed",
        message,
        phase: "verifying",
      });
      const elapsedMs = Math.max(0, now - started);
      throw cliError({
        verification: { rpcStep, longestGapMs, observations, elapsedMs },
        // A dead sign-in is the person's own state, which the CLI reports as
        // such: `E_AUTH_REJECTED` is an expected code, so it is not captured.
        code:
          refused && signInRejected
            ? CLI_ERROR_CODES.AUTH_REJECTED
            : restartRequired
              ? CLI_ERROR_CODES.HOST_UPDATE_RESTART_REQUIRED
              : CLI_ERROR_CODES.HOST_UPDATE_HEALTH_CHECK_FAILED,
        message,
        details: {
          environment: args.environment,
          version: target,
          diagnosis,
          postSwapError,
          // The host's OWN words, which is the only fact here the operator
          // cannot reconstruct from the token. Null on every other path.
          refusal: observation.runningRefusal,
        },
        exitCode: 1,
      });
    }
    await delay(Math.min(pollMs, Math.max(0, deadline - Date.now())));
  }
}

function verificationMessage(
  target: string,
  diagnosis: string,
  { evidence: { installed, running } }: AttemptRecoveryEvidenceObservation,
): string {
  const check = "Run 'traycer host status' to check again.";
  if (installed.kind !== "verified" || installed.version !== target)
    return `Could not confirm the installation of host ${target}. ${check}`;
  const reasons: Record<string, string> = {
    "host-process-dead": "the host we checked has stopped",
    "pid-metadata-absent": "we could not find a running host in time",
    "host-rpc-unreachable": "we could not get its status in time",
    "host-restarted-during-probe": "its status changed during the check",
    "host-not-ready": "it was not ready when checked",
  };
  const reason =
    running.kind === "verified" && running.version !== target
      ? `version ${running.version} answered instead`
      : (reasons[diagnosis] ?? "we could not identify the running host");
  return `Host ${target} is installed, but ${reason}. ${check}`;
}

/** Installed and running both verified at `target`, the host bound to this home. */
function healthyAt(
  observation: AttemptRecoveryEvidenceObservation,
  target: string,
): boolean {
  const { installed, running } = observation.evidence;
  return (
    installed.kind === "verified" &&
    installed.version === target &&
    running.kind === "verified" &&
    running.owner === "host-home-bound" &&
    running.version === target
  );
}

/**
 * The executor's terminal write, for a host `verifyUnderClaim` has just seen
 * healthy at the target. Returns the commit, or the observation that did not
 * confirm the host under the lock; every refused write throws.
 *
 * An error thrown on the way, such as a CLI lock another command holds too
 * long, ends the run as unconcluded, never as failed: the update has worked.
 */
async function completeAfterHealthyCheck(
  input: RunArmInput,
): Promise<
  Extract<
    ExecutorCompletionOutcome,
    { readonly kind: "committed" | "host-not-verified" }
  >
> {
  const { environment, logger } = input.args;
  const target = input.claim.record.targetVersion;
  let outcome: ExecutorCompletionOutcome;
  try {
    // No argument: the completion derives its own policy from the canonical
    // record under its lock, so the terminal write's strictness is never a
    // caller's to choose. Both decisions read the same target, so they agree.
    outcome = await input.complete();
  } catch (err) {
    // The error this run ends with names only a code, so the log keeps the rest.
    logger.warn("Host update could not complete its attempt record", {
      environment,
      targetVersion: target,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    throw noLongerConfirmed(
      environment,
      target,
      "completion-error",
      err instanceof CliError ? err.code : "unexpected-error",
    );
  }
  if (outcome.kind === "committed" || outcome.kind === "host-not-verified") {
    return outcome;
  }
  // The poll verified both installed and running versions at the target
  // and bound the host to this home. Neither `rejected` nor
  // `durability-unverified` warrants a health failure. Leave the marker
  // and record untouched here to preserve the client's finalizing signal.
  // A fallback write could hit the same storage fault.
  //
  // See "Q11: the NEXT run concludes the record it could not".
  // Once the holder exits, the next run can recover an active verifying
  // record under lock. Evidence of the target installed and running in
  // this home can yield terminalize-complete before activate is considered.
  // With no further work the run can release recovered-complete at exit 0
  // even if conditional marker cleanup fails.
  // This run exits nonzero so scripts cannot assume durable completion.
  //
  // `durability-unverified` carries free text from the file system, so only the
  // closed set of a rejection is named.
  const reason = outcome.kind === "rejected" ? outcome.reason : null;
  throw recordNotConcluded(
    environment,
    target,
    `host update: ${target} is installed and the host is running it. The update itself is done - only the completion write for the attempt record was refused${reason === null ? "" : ` (${reason})`}, and the next run will conclude the record.`,
    outcome.kind,
    reason,
  );
}

/** The end of a run that saw the host healthy and then could not conclude it. */
function noLongerConfirmed(
  environment: Environment,
  target: string,
  outcome: "host-not-verified" | "completion-error",
  reason: string,
): CliError {
  const missed =
    outcome === "completion-error"
      ? "its result could not be recorded"
      : "this could not be confirmed again";
  return recordNotConcluded(
    environment,
    target,
    `host update: ${target} was installed and the host was running it, but ${missed} (${reason}). The update is not marked as failed, and the next run will conclude the record. Run 'traycer host status' to see the host.`,
    outcome,
    reason,
  );
}

/** `reason` is always from a closed set: no path, no account, no host text. */
function recordNotConcluded(
  environment: Environment,
  target: string,
  message: string,
  outcome:
    | Exclude<ExecutorCompletionOutcome["kind"], "committed">
    | "completion-error",
  reason: string | null,
): CliError {
  return cliError({
    code: CLI_ERROR_CODES.HOST_UPDATE_RECORD_NOT_CONCLUDED,
    message,
    details: { environment, version: target, outcome, reason },
    exitCode: 1,
  });
}

/**
 * The one token the verify leg's failure carries, chosen from a CLOSED set.
 *
 * The INSTALLED leg is tested first because it is the running leg's premise: a
 * host cannot be serving what the record does not say is placed, and reporting
 * the running symptom over an installed cause would send the reader after the
 * wrong thing. Only when the bytes are demonstrably the target does the
 * running leg's own diagnosis answer.
 *
 * Every arm returns a fixed string. Nothing read from disk and nothing the
 * host reported about itself is interpolated, so the token is always safe to
 * print, to persist in the record, and for the matrix to assert on.
 */
function verifyDiagnosisToken(
  observation: AttemptRecoveryEvidenceObservation,
  target: string,
): string {
  const { installed, running } = observation.evidence;
  if (installed.kind === "absent") return "install-record-absent";
  if (installed.kind === "unreadable") return "install-record-unreadable";
  if (installed.kind === "missing") return "install-bytes-missing";
  if (installed.version !== target) return "installed-version-mismatch";
  // The bytes are placed and they are the right ones, so everything left is
  // about the process.
  if (running.kind === "verified") {
    return running.version === target
      ? "running-not-host-home-bound"
      : "running-version-mismatch";
  }
  if (running.kind === "unbound") return "running-unbound";
  if (running.kind === "foreign") return "running-foreign";
  // `absent` and `unreadable` each collapse several causes that no DECISION
  // may branch on. The observation kept them apart for exactly this line.
  return observation.runningDiagnosis;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Projection
// ---------------------------------------------------------------------------

interface ProjectSegmentInput {
  readonly args: HostUpdateRunArgs;
  readonly settlement: DispatchSettlement;
  readonly selection: SelectionFacts;
  readonly segment: ExecutorSegmentOutcome<LegacyHostUpdateResult>;
}

async function projectSegment(
  input: ProjectSegmentInput,
): Promise<HostUpdateRunOutcome> {
  const { args, segment, selection } = input;
  if (segment.kind === "executed") {
    return {
      legacy: segment.result,
      releasedReason: null,
      foreignRuntimeVersion: selection.foreignRuntimeVersion,
      // An executed arm reports through its own result; the running state is
      // the release path's question.
      runningVersion: null,
      startedStoppedHost: selection.activationStartedStoppedHost,
    };
  }
  // `terminalized` is `update-verify`'s exit and never this command's: under
  // `afterRecovery: "reselect"` a terminalizing recovery re-selects and
  // returns `released` or `rejected`. Named anyway so the reason it reports
  // is the recovery's own rather than an invented one.
  const reason =
    segment.kind === "terminalized"
      ? segment.outcome === "complete"
        ? "recovered-complete"
        : "recovered-failed"
      : segment.reason;
  await input.settlement.refused(reason);
  if (segment.kind === "rejected") {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
      message: `host update: the attempt claim was refused (${reason})`,
      details: { environment: args.environment, reason },
      exitCode: 1,
    });
  }
  // A release changed nothing to the HOST. The one aftercare it owes is the
  // stale-`failed` reconciliation: a marker outlives the failure it reported,
  // and only a no-work run that has OBSERVED the running host at the installed
  // version may clear it. Run outside the attempt lock, as the legacy's is -
  // it is a compare-and-delete, so nothing depends on the lock.
  //
  // Use the base decision. A closure suffix describes a record and cannot
  // change whether this run owed work or another run's failure is stale.
  if (
    baseDispatchAckReason(reason) === "nothing-to-do" &&
    selection.planActivationReading !== null &&
    selection.planActivationReading.kind === "activated"
  ) {
    await clearStaleFailedMarker(
      args.logger,
      args.environment,
      selection.planActivationReading.installedVersion,
    );
  }
  const installed =
    selection.installedUnderLock ??
    (await readHostInstallRecord(args.environment));
  if (installed === null) throw hostNotInstalled(args.environment);
  // The RUNNING state, read here and nowhere earlier: this is the one exit
  // that reports on a host it did not touch, and every fact it has so far is
  // about bytes (Q5 defect 3).
  const reading = await classifyActivationAgainst(args.environment, installed);
  const runningVersion = runningVersionOf(reading);
  // Recovery can release before `runArm`, bypassing the mirror that
  // clears `updating`. Unlike the no-work decision above, clearing here
  // requires a completed record. The same `-stale-attempt-closed` suffix
  // can follow any base reason for either success or failure. Check the
  // terminal record in `released.outcome` (null for a plain release) or
  // `terminalized.record` before clearing the running version's marker.
  const concludedRecordComplete =
    concludedRecordOf(segment)?.phase === "complete";
  if (concludedRecordComplete && runningVersion !== null) {
    await clearConcludedUpdatingMarker(
      args.logger,
      args.environment,
      runningVersion,
    );
  }
  // A BOUND verb that declined its work over a host that is not running has
  // not left things "as they are" - it has left an outage, and exit 0 makes
  // that reading authoritative to the dispatching host, the reconciler and
  // the GUI alike. The plain `install` verb is deliberately not held to this:
  // its own no-op arms are the up-to-date path every healthy machine takes,
  // and a stopped host is not this command's to report on when nobody asked
  // it to change one.
  if (args.intent !== null && runningVersion === null) {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_NOT_RUNNING,
      message: `host update: the attempt was not claimed (${reason}) and no host is running; ${installed.version} is installed but nothing is serving it`,
      details: {
        environment: args.environment,
        reason,
        installedVersion: installed.version,
        intent: args.intent,
      },
      exitCode: 1,
    });
  }
  return {
    legacy: projectNoOp(installed),
    releasedReason: reason,
    foreignRuntimeVersion: selection.foreignRuntimeVersion,
    runningVersion,
    // A release started nothing.
    startedStoppedHost: false,
  };
}

/** The version a LIVE host is serving, or `null` when none is. */
function runningVersionOf(reading: ActivationReading): string | null {
  switch (reading.kind) {
    case "activated":
      return reading.installedVersion;
    case "debt":
      return reading.runningVersion;
    case "foreign-runtime":
      // A live host, but not one this command reasons about by version. It is
      // running, which is the question this answers.
      return reading.runningVersion;
    case "no-live-host":
    case "no-install":
      return null;
  }
}

export function projectNoOp(
  installed: HostInstallRecord,
): LegacyHostUpdateResult {
  return {
    version: installed.version,
    installedAt: installed.installedAt,
    executablePath: installed.executablePath,
    source: installed.source,
    archiveSha256: installed.archiveSha256,
    signatureKeyId: installed.signatureKeyId,
    sizeBytes: installed.sizeBytes,
    previousVersion: installed.version,
    serviceLifecycle: NO_SERVICE_ACTION_LIFECYCLE,
  };
}

function projectApplied(
  outcome: Extract<ApplyHostOutcome, { outcome: "applied" }>,
): LegacyHostUpdateResult {
  return {
    version: outcome.record.version,
    installedAt: outcome.record.installedAt,
    executablePath: outcome.record.executablePath,
    source: outcome.record.source,
    archiveSha256: outcome.record.archiveSha256,
    signatureKeyId: outcome.record.signatureKeyId,
    sizeBytes: outcome.record.sizeBytes,
    previousVersion: outcome.previous?.version ?? null,
    serviceLifecycle:
      outcome.serviceLifecycle === null
        ? NO_SERVICE_ACTION_LIFECYCLE
        : {
            ...outcome.serviceLifecycle,
            priorServiceState: toLegacyPriorServiceState(
              outcome.serviceLifecycle.priorServiceState,
            ),
            postSwapError: outcome.postSwapError,
          },
  };
}

// `LegacyHostUpdateServiceLifecycle` is a pinned, frozen wire shape - it must
// not silently grow to track new `ServiceState` variants. `externally-managed`
// has no legacy equivalent and degrades exactly as Desktop's own reader
// already degrades any value outside its three-way union.
function toLegacyPriorServiceState(
  state: "running" | "stopped" | "not-installed" | "externally-managed",
): "running" | "stopped" | "not-installed" {
  return state === "externally-managed" ? "not-installed" : state;
}

function executorContenderOptions(
  environment: Environment,
): WithCliAttemptExecutorOptions {
  return {
    environment,
    reason: "host-update",
    waitMs: CONTENDER_WAIT_MS,
    pollIntervalMs: CONTENDER_POLL_INTERVAL_MS,
  };
}

function mutationContenderOptions(
  environment: Environment,
  reason: string,
): WithCliUpdateContenderOptions {
  return {
    environment,
    reason,
    waitMs: CONTENDER_WAIT_MS,
    pollIntervalMs: CONTENDER_POLL_INTERVAL_MS,
    admission: "attempt-executor",
  };
}

// ---------------------------------------------------------------------------
// The activation reading (moved verbatim from `commands/host-update.ts`)
// ---------------------------------------------------------------------------

/** The install record and the live process disagree about the version. */
interface ActivationDebt {
  readonly kind: "debt";
  readonly installedVersion: string;
  readonly runningVersion: string;
}

/**
 * What the install record and the live process say about each other. Every
 * reading is named rather than collapsed to "debt or not", because the places
 * that consult it need different things from the non-debt cases: OUT of the
 * contender lock only `debt` is a reason to act; UNDER it, `debt` and
 * `no-live-host` both are, while `activated` is the reason NOT to.
 *
 * - `no-install`: nothing to activate;
 * - `no-live-host`: no pid metadata, or a pid that is not alive. Before the
 *   lock this is left alone - a host that is DOWN is the service manager's
 *   problem. Under the lock, after a debt was seen, it means the host this run
 *   was about to replace is gone, which is not the same as replaced;
 * - `foreign-runtime`: a running version that is not a release version,
 *   against a record with no runtime stamp. A record WITH a runtime stamp
 *   never reads this way: the stamp is whatever the archive reported about
 *   itself (a staging host's is `staging.<epoch>.<sha>`), and equality with it
 *   is the whole test. It carries `installedVersion` because it NAMES a
 *   record: an explicit request is held to its version on every reading that
 *   names one (`installedVersionMismatch`), and this is one of them - the
 *   record another actor committed does not become this run's to accept just
 *   because the process on top of it is a dev build;
 * - `activated`: the committed archive is what is running, carrying the
 *   record's catalog `version` so a caller can ask WHICH archive;
 * - `debt`: the record and the process disagree.
 */
type ActivationReading =
  | { readonly kind: "no-install" }
  | { readonly kind: "no-live-host"; readonly installedVersion: string }
  | {
      readonly kind: "foreign-runtime";
      readonly installedVersion: string;
      /**
       * Report the non-release version left running so the operator can
       * identify it. A null version would imply no live host.
       */
      readonly runningVersion: string;
    }
  | { readonly kind: "activated"; readonly installedVersion: string }
  | ActivationDebt;

/**
 * Read the activation state of the committed install.
 *
 * "Match" is decided in the RUNTIME identity domain when the record has one.
 * `pid.json` publishes the version the host binary reports about itself, and
 * the install record keeps that same stamp as `runtimeVersion` precisely
 * because it can differ from the catalog `version` the caller asked for.
 * Ordering those two domains by SemVer would skip a needed restart when they
 * happen to read equal, or restart a correctly activated host on every run
 * when they do not; equality of runtime stamps is the test.
 *
 * The comparison is on VERSION rather than on install generation because
 * `pid.json` publishes the version and nothing finer; a swap to the same
 * version is invisible here, and restarting for it would be gratuitous.
 *
 * Either direction of inequality is debt. A downgrade that was committed but
 * never activated leaves the running host AHEAD of the record, and the record
 * is what the operator asked for.
 */
async function readActivationState(
  environment: Environment,
): Promise<ActivationReading> {
  const installed = await readHostInstallRecord(environment);
  if (installed === null) return { kind: "no-install" };
  return classifyActivationAgainst(environment, installed);
}

/**
 * The same reading, taken against an install record the CALLER already holds.
 *
 * Settlement and activation must classify the record they validated
 * under the mutation lock. Reopening it for the decision could report
 * a different version from the one projected. The caller already ruled
 * out `no-install`.
 */
async function classifyActivationAgainst(
  environment: Environment,
  installed: HostInstallRecord,
): Promise<Exclude<ActivationReading, { readonly kind: "no-install" }>> {
  const running = await readHostPidMetadata(environment);
  if (running === null) {
    return { kind: "no-live-host", installedVersion: installed.version };
  }
  // The published identity verdict, not bare pid liveness: a `pid.json` that
  // survived a crash names a pid the OS may since have handed to an unrelated
  // process. `indeterminate` keeps the host, the same fail-open reading every
  // other consumer of the verdict takes.
  const identity = await getPublishedProcessIdentityVerdict(
    running.pid,
    running.processStartIdentity,
  );
  if (identity === "dead" || identity === "mismatch") {
    return { kind: "no-live-host", installedVersion: installed.version };
  }
  if (installed.runtimeVersion !== null) {
    // Runtime-stamp domain: equality decides, and the STAMPS are not required
    // to be SemVer. A SemVer guard applied before this comparison would
    // classify every staging host as foreign.
    return running.version === installed.runtimeVersion
      ? { kind: "activated", installedVersion: installed.version }
      : {
          kind: "debt",
          installedVersion: installed.version,
          runningVersion: running.version,
        };
  }
  // Catalog-version domain (a record with no runtime stamp yet): the
  // release-version policy applies. A running version that is not a release
  // version is not a host this command reasons about.
  if (!isValidHostVersion(running.version)) {
    return {
      kind: "foreign-runtime",
      installedVersion: installed.version,
      runningVersion: running.version,
    };
  }
  // A release host publishes exactly its catalog version (the build stamps
  // `src/config.ts`'s version into the binary and into the archive's
  // `version.json` alike), so a registry record's string IS what an activated
  // host of that record publishes (an own-build record from `host ensure`
  // names the CLI's version and relies on its runtime stamp, which its
  // archive always carries): identity is the STRING here as in the
  // runtime-stamp domain, and another build of the same release (`2.0.0+bar`
  // running under a `2.0.0+foo` record) is DEBT - the committed artifact is
  // not the one serving. The comparator's build-metadata-blind "equal" would
  // read it as activated, and every consumer keyed on `activated` - the debt
  // gate, `targetObservedRunning`'s withdrawal, the stale-failed clear -
  // would then treat an artifact that never ran as delivered. The comparator
  // is kept for what it is for: a record it cannot ORDER (`local-*`; the
  // running version passed the SemVer guard above) is not this command's debt
  // to collect and stays activated by policy.
  if (running.version === installed.version) {
    return { kind: "activated", installedVersion: installed.version };
  }
  const comparison = compareHostVersions(running.version, installed.version);
  if (!comparison.comparable) {
    return { kind: "activated", installedVersion: installed.version };
  }
  return {
    kind: "debt",
    installedVersion: installed.version,
    runningVersion: running.version,
  };
}

/**
 * The record error codes whose marker stamp is UNCONDITIONAL.
 *
 * A verification timeout, service start failure or authenticated RPC
 * refusal must bypass suppression. Even a refusing host can publish
 * the target in pid.json. This cannot establish health, and suppression
 * would hide the only failure signal a 1.2.x host shows. Include new
 * codes with this property. Inconclusive completion after verified health
 * produces no failure stamp.
 */
const UNCONDITIONALLY_STAMPED_FAILURE_CODES: ReadonlySet<string> = new Set([
  "verify-timeout",
  "service-start-failed",
  // Share the protocol wire value with the record writer and GUI so
  // refusal reporting and marker suppression cannot drift.
  HOST_UPDATE_REFUSES_RPC_CODE,
]);

function isUnconditionallyStampedFailure(
  error: HostUpdateAttemptRecord["error"],
): boolean {
  return (
    error !== null && UNCONDITIONALLY_STAMPED_FAILURE_CODES.has(error.code)
  );
}

/**
 * A live activation at the target can suppress a failure marker.
 * A failed read leaves the failure reportable.
 */
async function targetObservedRunning(
  environment: Environment,
  targetVersion: string,
): Promise<boolean> {
  try {
    const reading = await readActivationState(environment);
    // Match the installed artifact exactly, including build metadata.
    // Version ordering ignores metadata, and `isStaleUpdateProgress` can
    // hide failures on newer hosts. Neither proves this target ran.
    return (
      reading.kind === "activated" && reading.installedVersion === targetVersion
    );
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// The coarse marker mirror (Plan D10)
// ---------------------------------------------------------------------------

interface MarkerMirror {
  /** Mirror one record write. Best-effort: never fails the update. */
  record(record: HostUpdateAttemptRecord): Promise<void>;
  markDisturbed(): void;
  /**
   * Whether a FOREIGN marker has appeared since this run's own write landed
   * (ticket 07's detective half).
   *
   * The fence's evidence is a TRANSITION, and a transition cannot be read
   * from one sample. `decideLegacyMarkerConcurrency`'s own contract says so -
   * a marker "appearing WHILE a schema-v2 attempt is live" - and appearing is
   * the load-bearing word. A boundary that only ever sees a STATE cannot tell
   * a stale marker (common, benign, and exactly what the entry takeover
   * exists to absorb) from a live lock-blind updater, which is why wiring
   * this at the claim boundary aborted good updates and was withdrawn.
   *
   * The mirror is the only thing that can see both halves, because it is the
   * only thing that knows whether ITS OWN write landed. Latched rather than
   * sampled: a foreign writer that takes the marker and is then taken back
   * still happened, and the fence's question is whether anything else has
   * been driving this host during the segment.
   */
  readonly foreignTakeoverObserved: boolean;
  /**
   * Whether this run has begun to disturb the host - the actuator-reported
   * boundary, never inferred from a phase label. Read by `writeFailure` to
   * choose the terminal: only a PRE-disruption refusal can be a superseded
   * request. The mirror owns the flag because it is the same fact its own
   * restore/withdraw rules turn on, and one owner beats two that can drift.
   */
  readonly disturbed: boolean;
}

/**
 * Exhausting the entry takeover budget arms the concurrency detector.
 * Even under lock a 1.3.0+ contender may publish before waiting for the
 * lock (`claimUpdateProgressMarkerBeforeLock`). A single well-behaved
 * peer can cost at most one attempt.
 *
 *  - the pre-lock claim DEFERS rather than overwrites when the marker it
 *    finds has a live writer (`update-progress-marker.ts`), so once any live
 *    record is on disk - ours, or the first peer's - every further peer stops
 *    writing entirely and cannot produce a second loss;
 *  - so the one loss it can produce is the `exists` on an EMPTY path, after
 *    which we read its record and take it over on the next iteration.
 *
 * Three is therefore a real margin over one, not a round number. Lowering it
 * to one would arm the fence on a single well-behaved contender - a spurious
 * abort on healthy traffic - so this budget is load-bearing and a "why retry
 * three times" simplification is a correctness change.
 *
 * NAMED RESIDUAL: three DISTINCT peers racing to replace a marker whose
 * writer is dead can each cost a loss, since the deferral above only protects
 * a LIVE record. That exhausts the budget with nobody misbehaving. It needs a
 * dead writer plus a three-way race, and it costs a park rather than a
 * corrupted install, so it is accepted rather than closed.
 */
const MARKER_TAKEOVER_ATTEMPTS = 3;

/**
 * Mirror record writes. The lock holder can take over a live marker at
 * entry. Create, replace and clear conditionally on what was read. Recheck
 * a displaced writer's liveness before restoring its marker.
 */
function createMarkerMirror(
  environment: Environment,
  logger: ILogger,
): MarkerMirror {
  // The marker THIS run wrote or took over, kept so every later write is
  // conditional on it. Null while the entry mirror's primitive could not land.
  let own: HostUpdateProgress | null = null;
  // A LIVE writer's record the entry mirror displaced, kept for one purpose:
  // an exit that follows the takeover WITHOUT this run having disturbed the
  // host puts it back. A record no writer is acting on is replaced and GONE.
  let displaced: HostUpdateProgress | null = null;
  // Whether this run has begun to disturb the host. Before it, the host is as
  // the displaced writer left it; past it, the host's state is this run's
  // doing and its `failed` is the truth the next updater takes over in turn.
  let disturbed = false;
  // The version this run announced. Kept apart from `own` because a run whose
  // entry mirror could not land holds no record and still has a target to name.
  let announcedTarget: string | null = null;
  let entered = false;
  // Latched, never cleared. See `MarkerMirror.foreignTakeoverObserved`.
  let foreignTakeoverObserved = false;

  /**
   * The transition read: did somebody else take the marker after ours landed?
   *
   * An empty path shows no takeover. After an I/O failure, a foreign
   * marker cannot prove displacement because our write may never have
   * landed. Exhausting takeover retries also leaves `own` null, but the
   * lost races already armed the detector in `takeOver`.
   *
   * The discriminator is identity, not equality with `own`: a `null`
   * `writerId` is NOT ours, and is precisely the pre-1.3.0 lock-blind CLI the
   * fence exists to detect.
   */
  async function observeForeignTakeover(): Promise<void> {
    if (foreignTakeoverObserved) return;
    if (own === null) return;
    const onDisk = await readUpdateProgressMarker(environment);
    if (onDisk === null) return;
    if (updateProgressRecordWrittenByThisProcess(onDisk)) return;
    foreignTakeoverObserved = true;
    logger.warn(
      "Host update observed the progress marker taken over by another writer after its own write landed",
      { environment, targetVersion: announcedTarget },
    );
  }

  const liveDisplacedRecord = (): HostUpdateProgress | null =>
    displaced !== null && updateProgressRecordHasProvenLiveWriter(displaced)
      ? displaced
      : null;

  async function takeOver(targetVersion: string): Promise<void> {
    announcedTarget = targetVersion;
    // Bounded: each iteration either settles or observed a concurrent write.
    // Only `changed` is re-read; a `failed` write is never retried - the
    // update must not fail, or spin, on its progress signal.
    for (let attempt = 0; attempt < MARKER_TAKEOVER_ATTEMPTS; attempt += 1) {
      const onDisk = await readUpdateProgressMarker(environment);
      const fresh = progressRecord({
        state: "updating",
        error: null,
        targetVersion,
      });
      if (onDisk !== null) {
        const isOwn = own !== null && sameProgress(onDisk, own);
        if (isOwn && onDisk.targetVersion === targetVersion) return;
        const replaced = await replaceUpdateProgressMarkerIfUnchanged(
          environment,
          onDisk,
          fresh,
        );
        if (replaced === "replaced") {
          own = fresh;
          if (!isOwn) {
            // PROVEN live, not the fail-open reading (#1752 rounds 12-14).
            // Retention is what authorises RE-PLANTING this record over an
            // empty path later, and the fail-open answer is wrong for that: a
            // record with no writer id is one the host daemon renders
            // FOREVER (its dead-writer suppression needs a pid to check), and
            // one whose liveness probe merely failed belongs to a writer who
            // re-asserts its own marker under the lock anyway.
            const writerLive = updateProgressRecordHasProvenLiveWriter(onDisk);
            displaced = writerLive ? onDisk : null;
            logger.info(
              writerLive
                ? "Host update took over the progress marker under the lock - its writer is not doing disruptive work"
                : "Host update replaced the progress marker under the lock - no writer is acting on it",
              {
                environment,
                targetVersion,
                previousState: onDisk.state,
                previousTarget: onDisk.targetVersion,
              },
            );
          }
          return;
        }
        if (replaced === "failed") {
          logger.warn(
            "Host update could not write the progress marker under the lock; proceeding without re-asserting it",
            { environment, targetVersion },
          );
          return;
        }
        continue;
      }
      const created = await createUpdateProgressMarkerIfAbsent(
        environment,
        fresh,
      );
      if (created === "created") {
        own = fresh;
        return;
      }
      if (created === "failed") {
        logger.warn(
          "Host update could not write the progress marker under the lock; proceeding without re-asserting it",
          { environment, targetVersion },
        );
        return;
      }
      // "exists": a marker landed between the read and the create; the next
      // iteration reads it and takes it over.
    }
    // Only lost races reach exhaustion. `changed` beats a conditional
    // replacement and `exists` beats creation. I/O failures return above.
    // The host only reads the marker. Three losses exceed a single
    // lock-aware peer's pre-lock contention, so arm the detector even
    // without `own`. See `MARKER_TAKEOVER_ATTEMPTS` for the accepted
    // race between several peers replacing a dead writer.
    foreignTakeoverObserved = true;
    logger.warn(
      "Host update could not establish ownership of the progress marker under the lock; proceeding without re-asserting it",
      { environment, targetVersion },
    );
  }

  async function park(): Promise<void> {
    if (own === null) return;
    // Liveness is re-read HERE, not trusted from the takeover: the displaced
    // writer had the whole stop attempt to die in between, and a park that
    // restored its now-dead `updating` would re-plant exactly the record the
    // retain rule exists to drop.
    const restoreTo = liveDisplacedRecord();
    if (restoreTo === null) {
      const withdrawn = await deleteUpdateProgressMarkerIfUnchanged(
        environment,
        own,
      );
      logConditionalMarkerOutcome(logger, environment, {
        outcome: withdrawn,
        done: "Host update parked - the host has work in progress; the progress marker was withdrawn",
        moved:
          "Host update parked - the host has work in progress; the progress marker was left in place - another updater owns it now",
        gone: "Host update parked - the host has work in progress; found no progress marker to withdraw",
        failed:
          "Host update parked - the host has work in progress; its progress marker could not be withdrawn and stays until the next update supersedes it",
      });
      return;
    }
    const restored = await replaceUpdateProgressMarkerIfUnchanged(
      environment,
      own,
      restoreTo,
    );
    logConditionalMarkerOutcome(logger, environment, {
      outcome: restored,
      done: "Host update parked - the host has work in progress; the progress marker it took over was restored to its previous writer",
      moved:
        "Host update parked - the host has work in progress; the progress marker it took over was not restored - another updater owns it now",
      gone: "Host update parked - the host has work in progress; the progress marker it took over was not restored - the path is empty",
      failed:
        "Host update parked - the host has work in progress; the progress marker it took over could not be restored and stays until the next update supersedes it",
    });
  }

  /**
   * The attempt's target was outgrown by another actor's newer install
   * (D-46). The marker follows main's round-14 rule verbatim: this run's own
   * record is WITHDRAWN by conditional delete and nothing is created. Not a
   * `failed`: nothing failed, and this file's `clearStaleFailedMarker` clears
   * only a `failed` naming the running version. The host's
   * `isStaleUpdateProgress` also stops reporting one once it runs a newer
   * version, but an older host would render "Update to X failed" in red over a
   * host serving Y until some later update happened to do work.
   *
   * A LIVE writer's record this run took over is put BACK instead, exactly as
   * a park does and for the same reason: this run did no disruptive work, so
   * that writer's `updating` is what the path should hold. `disturbed` is not
   * consulted - `writeFailure` already refused to route a post-disruption
   * error here.
   */
  async function supersededByAnotherActor(): Promise<void> {
    if (own === null) return;
    const restoreTo = liveDisplacedRecord();
    if (restoreTo !== null) {
      const restored = await replaceUpdateProgressMarkerIfUnchanged(
        environment,
        own,
        restoreTo,
      );
      logConditionalMarkerOutcome(logger, environment, {
        outcome: restored,
        done: "Host update was superseded - a newer host than the target it announced is installed; the progress marker it took over was restored to its previous writer",
        moved:
          "Host update was superseded - a newer host than the target it announced is installed; the progress marker it took over was not restored - another updater owns it now",
        gone: "Host update was superseded - a newer host than the target it announced is installed; the progress marker it took over was not restored - the path is empty",
        failed:
          "Host update was superseded - a newer host than the target it announced is installed; the progress marker it took over could not be restored and stays until the next update supersedes it",
      });
      return;
    }
    const withdrawn = await deleteUpdateProgressMarkerIfUnchanged(
      environment,
      own,
    );
    logConditionalMarkerOutcome(logger, environment, {
      outcome: withdrawn,
      done: "Host update was superseded - a newer host than the target it announced is installed; nothing was wrong and the progress marker was withdrawn",
      moved:
        "Host update was superseded - a newer host than the target it announced is installed; the progress marker was left in place - another updater owns it now",
      gone: "Host update was superseded - a newer host than the target it announced is installed; found no progress marker to withdraw",
      failed:
        "Host update was superseded - a newer host than the target it announced is installed; its progress marker could not be withdrawn and stays until the next update supersedes it",
    });
  }

  async function complete(): Promise<void> {
    if (own === null) return;
    // Cleared CONDITIONALLY: a third updater writes its `updating` before it
    // waits for the lock, so a marker that is no longer this run's belongs to
    // someone whose update is still to come.
    const cleared = await deleteUpdateProgressMarkerIfUnchanged(
      environment,
      own,
    );
    if (cleared === "changed") {
      logger.info(
        "Host update left the progress marker in place - another updater owns it now",
        { environment },
      );
    } else if (cleared === "absent") {
      logger.info("Host update found no progress marker to clear", {
        environment,
      });
    } else if (cleared === "failed") {
      logger.info(
        "Host update could not clear its progress marker; it stays until the next update supersedes it",
        { environment },
      );
    }
  }

  async function failed(record: HostUpdateAttemptRecord): Promise<void> {
    // A refused completion after verified health writes no failed record
    // to mirror. The marker cannot express a bookkeeping failure.
    const cause =
      record.error?.message ?? record.error?.code ?? "update failed";
    // A host can publish the target in `pid.json` despite failed health
    // checks. Never suppress those failures on that evidence alone.
    //
    // Ownership protection is NOT relaxed: the stamp is still a CAS over this
    // run's own record, or a create into a path that reads EMPTY.
    const unconditional = isUnconditionallyStampedFailure(record.error);
    if (own === null) {
      // No record of this run's on disk (the entry mirror's primitive
      // answered `failed`). The failure is still this run's to report whenever
      // it announced a target: create-if-absent lands it into an EMPTY path
      // only - against another writer's live marker that is the no-op it
      // should be. Unless the host is already RUNNING that target: "update to
      // X failed" over a host serving X reports a failure that did not happen.
      // Disturbance is NOT consulted in this arm.
      if (announcedTarget === null) return;
      if (
        !unconditional &&
        (await targetObservedRunning(environment, announcedTarget))
      ) {
        logger.info(
          "Host update did not stamp its failure - the running host has been observed at the target it announced",
          { environment, targetVersion: announcedTarget },
        );
        return;
      }
      await markUpdateFailed(logger, environment, announcedTarget, cause, null);
      return;
    }
    // Liveness re-read here for the same reason as in the park arm.
    const restoreTo = liveDisplacedRecord();
    if (restoreTo !== null && !disturbed && !unconditional) {
      const restored = await replaceUpdateProgressMarkerIfUnchanged(
        environment,
        own,
        restoreTo,
      );
      logConditionalMarkerOutcome(logger, environment, {
        outcome: restored,
        done: "Host update failed before disturbing the host; the progress marker it took over was restored to its previous writer",
        moved:
          "Host update failed before disturbing the host; the progress marker it took over was not restored - another updater owns it now",
        gone: "Host update failed before disturbing the host; the progress marker it took over was not restored - the path is empty",
        failed:
          "Host update failed before disturbing the host; the progress marker it took over could not be restored and stays until the next update supersedes it",
      });
      return;
    }
    if (
      !unconditional &&
      !disturbed &&
      (await targetObservedRunning(environment, own.targetVersion))
    ) {
      // An actor that writes no marker at all - `host apply --no-service`,
      // Desktop's launch converge, an out-of-band relaunch between the claim
      // and the stop - delivered the very target this run announced. The
      // record describes an update another actor completed, so it is
      // WITHDRAWN, not stamped. Pre-disruption only: past the stop the host's
      // state is this run's doing and its failure is reported whatever the
      // host now serves.
      const withdrawn = await deleteUpdateProgressMarkerIfUnchanged(
        environment,
        own,
      );
      logConditionalMarkerOutcome(logger, environment, {
        outcome: withdrawn,
        done: "Host update failed before disturbing the host, and the running host has been observed at the target it announced; the progress marker was withdrawn",
        moved:
          "Host update failed before disturbing the host, and the running host has been observed at the target it announced; the progress marker was left in place - another updater owns it now",
        gone: "Host update failed before disturbing the host, and the running host has been observed at the target it announced; found no progress marker to withdraw",
        failed:
          "Host update failed before disturbing the host, and the running host has been observed at the target it announced; its progress marker could not be withdrawn and stays until the next update supersedes it",
      });
      return;
    }
    await markUpdateFailed(logger, environment, own.targetVersion, cause, own);
  }

  return {
    get disturbed(): boolean {
      return disturbed;
    },
    get foreignTakeoverObserved(): boolean {
      return foreignTakeoverObserved;
    },
    markDisturbed: (): void => {
      disturbed = true;
    },
    record: async (record: HostUpdateAttemptRecord): Promise<void> => {
      try {
        switch (record.phase) {
          case "downloading":
          case "preparing":
          case "applying":
          case "restarting":
          case "verifying": {
            // The ENTRY mirror takes the marker over once. Every later active
            // phase already has this run's own `updating` naming the record's
            // target - the target is fixed at the claim and no arm re-points -
            // and a run whose entry mirror could not land stays marker-less,
            // which is what the failure arm's create-if-absent is for.
            if (entered) {
              // Detect displacement by sampling again after entry.
              await observeForeignTakeover();
              return;
            }
            entered = true;
            await takeOver(record.targetVersion);
            return;
          }
          case "waiting-for-work":
          case "waiting-to-activate":
            await park();
            return;
          case "complete":
            await complete();
            return;
          case "failed":
            await failed(record);
            return;
          case "superseded":
            await supersededByAnotherActor();
            return;
        }
      } catch (err) {
        // Marker I/O is deliberately never allowed to fail the update: a
        // missing marker degrades the remote progress readout, it must not
        // break the local update.
        logger.warn("Host update could not mirror the progress marker", {
          environment,
          phase: record.phase,
          errorMessage: err instanceof Error ? err.message : String(err),
        });
      }
    },
  };
}

/**
 * One log line per conditional-marker outcome, so a withdrawal or restore that
 * did NOT happen is never reported as if it had. All INFO: none of these fails
 * the update, and the marker layer owns the WARN.
 */
function logConditionalMarkerOutcome(
  logger: ILogger,
  environment: Environment,
  lines: {
    readonly outcome: ConditionalMarkerDelete | ConditionalMarkerReplace;
    readonly done: string;
    readonly moved: string;
    readonly gone: string;
    readonly failed: string;
  },
): void {
  const { outcome } = lines;
  const message =
    outcome === "cleared" || outcome === "replaced"
      ? lines.done
      : outcome === "failed"
        ? lines.failed
        : outcome === "absent"
          ? lines.gone
          : lines.moved;
  logger.info(message, { environment, outcome });
}

/**
 * Stamp this run's failure - but only over ITS OWN marker, or into a path that
 * reads EMPTY. Stamping over another updater's live marker would hide its
 * progress for the whole update and report a failure that is not about it.
 */
async function markUpdateFailed(
  logger: ILogger,
  environment: Environment,
  targetVersion: string,
  error: string,
  ours: HostUpdateProgress | null,
): Promise<void> {
  const failed = progressRecord({ state: "failed", error, targetVersion });
  if (ours === null) {
    const created = await createUpdateProgressMarkerIfAbsent(
      environment,
      failed,
    );
    if (created !== "created") {
      logger.info(
        created === "exists"
          ? "Host update did not stamp its failure - the progress marker holds another record"
          : "Host update did not stamp its failure - the progress marker could not be written",
        { environment, targetVersion, outcome: created },
      );
    }
    return;
  }
  // One atomic compare-and-swap, not a read followed by a write.
  const outcome = await replaceUpdateProgressMarkerIfUnchanged(
    environment,
    ours,
    failed,
  );
  if (outcome !== "replaced") {
    logger.info(
      outcome === "failed"
        ? "Host update did not stamp its failure - the progress marker could not be written"
        : "Host update did not stamp its failure - another updater owns the progress marker now",
      { environment, outcome },
    );
  }
}

/**
 * Remove a `failed` progress marker that the observed state contradicts.
 *
 * The delete is CONDITIONAL on the marker still being the `failed` record that
 * was read: another updater racing this no-op can replace it with a live
 * `updating` in between, and deleting that would erase the only progress
 * signal for the whole download → swap → restart.
 *
 * "Contradicts" is narrower here than in the host's `isStaleUpdateProgress`:
 * the CLI clears a `failed` only when the version it NAMES is the one now
 * running - STRING identity, the artifact grain (see `targetObservedRunning`).
 * The host also stops reporting one once it runs a strictly newer version, and
 * leaves the file alone. A `failed` for another target is not contradicted by
 * this reading and is left alone here; it may still be exactly true.
 * `observedInstalledVersion` is the
 * INSTALL RECORD the `activated` reading named, never the runtime stamp: the
 * host compares against the runtime version it publishes, and a staging host's
 * `staging.<epoch>.<sha>` would never match a catalog target here.
 */
async function clearStaleFailedMarker(
  logger: ILogger,
  environment: Environment,
  observedInstalledVersion: string,
): Promise<void> {
  const marker = await readUpdateProgressMarker(environment);
  if (marker === null || marker.state !== "failed") return;
  if (marker.targetVersion !== observedInstalledVersion) {
    logger.info(
      "Host update left the failed progress marker alone - it names a target the running host has not been observed at",
      {
        environment,
        failedTargetVersion: marker.targetVersion,
        observedInstalledVersion,
      },
    );
    return;
  }
  const outcome = await deleteUpdateProgressMarkerIfUnchanged(
    environment,
    marker,
  );
  if (outcome === "cleared") {
    logger.info(
      "Host update cleared a stale failed progress marker - the running host is at the installed version",
      { environment, staleTargetVersion: marker.targetVersion },
    );
  } else if (outcome === "failed") {
    logger.info(
      "Host update left the progress marker alone - the stale-failure clear could not be written",
      { environment, outcome },
    );
  } else {
    logger.info(
      "Host update left the progress marker alone - it changed under the stale-failure check",
      { environment, outcome },
    );
  }
}

/**
 * Remove an `updating` progress marker for work that has demonstrably
 * CONCLUDED (Q16).
 *
 * The executed path clears its own marker through the mirror's `complete()`.
 * The recovery path has no mirror to run: it terminalizes the interrupted
 * record and releases before `runArm` is ever entered, so the marker the
 * INTERRUPTED run published outlives the record it described. Left alone it is
 * rendered forever - the coarse marker carries no liveness, and the host
 * daemon's dead-writer suppression needs a pid a marker may not carry - which
 * is a Desktop card reading "updating" beside a record that says `complete`.
 *
 * Three conditions, each of which is a way of being wrong if dropped:
 *
 *  - the marker is `updating`. A `failed` is the sibling function's business
 *    and answers to a different rule;
 *  - it names the version now RUNNING. That is what makes it concluded rather
 *    than in flight, and it is the same string-identity test at the same
 *    artifact grain the stale-`failed` clear uses;
 *  - no writer is PROVEN live on it. The CAS below proves only that the bytes
 *    did not change between the read and the delete, never whose live work
 *    they are, so a third updater that republished this exact target still
 *    owns its marker and the version test alone would erase it.
 *
 * As in `liveDisplacedRecord`, only proven liveness protects a writer.
 * A missing or malformed id or failed probe yields `unknown` and permits
 * conditional deletion. The stricter `!updateProgressRecordHasLiveWriter`
 * would block deletion on `unknown`.
 *
 * What makes the weaker reading safe here is the VERSION test above it, not a
 * risk appetite. The only marker this can delete is one naming the version the
 * host is observed RUNNING, so a live third updater holding it is by
 * construction working toward a version already being served: it takes the
 * lock next and finds nothing to do. The "blind update" the strict predicate
 * would protect is one that was going to conclude as redundant anyway.
 */
async function clearConcludedUpdatingMarker(
  logger: ILogger,
  environment: Environment,
  observedRunningVersion: string,
): Promise<void> {
  const marker = await readUpdateProgressMarker(environment);
  if (marker === null || marker.state !== "updating") return;
  if (marker.targetVersion !== observedRunningVersion) {
    logger.info(
      "Host update left the updating progress marker alone - it names a target the running host has not been observed at",
      {
        environment,
        markerTargetVersion: marker.targetVersion,
        observedRunningVersion,
      },
    );
    return;
  }
  if (updateProgressRecordHasProvenLiveWriter(marker)) {
    logger.info(
      "Host update left the updating progress marker alone - another updater is proven to be acting on it",
      { environment, markerTargetVersion: marker.targetVersion },
    );
    return;
  }
  const outcome = await deleteUpdateProgressMarkerIfUnchanged(
    environment,
    marker,
  );
  if (outcome === "cleared") {
    logger.info(
      "Host update cleared the progress marker for an update it concluded on the recovery path",
      { environment, targetVersion: marker.targetVersion },
    );
  } else if (outcome === "failed") {
    logger.info(
      "Host update left the progress marker alone - the concluded-update clear could not be written",
      { environment, outcome },
    );
  } else {
    logger.info(
      "Host update left the progress marker alone - it changed under the concluded-update check",
      { environment, outcome },
    );
  }
}
