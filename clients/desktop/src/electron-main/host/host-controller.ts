import { isRemovalAdvice } from "@traycer-clients/shared/host-lifecycle/removal-messages";
import {
  classifyLocalHostIdentity,
  readLastKnownLocalHostId,
} from "./local-host-identity";
import type { AutomaticUpdatePermission } from "./automatic-update-policy";
import {
  HOST_LOGIN_ITEM_APPROVAL_REQUIRED,
  type HostStartStatus,
  WINDOWS_HOST_REOPEN_REQUIRED,
} from "@traycer-clients/shared/platform/runner-host";
import { randomUUID } from "node:crypto";
import { app } from "electron";
import { constants } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { encodeStageFingerprint } from "@traycer-clients/shared/host-version/stage-fingerprint";
import { DESKTOP_HOST_REMOVAL_STATE_PATH_ENV } from "@traycer-clients/shared/host-lifecycle";
import { DESKTOP_RELEASE_CHANNEL } from "../../config";
import { log } from "../app/logger";
import { scrubSupportText } from "@traycer/protocol/utils/text/support-scrub";
import { prereleaseUpdatesEnabled } from "../app/update-preferences";
import {
  hasUnappliedPendingLoginItemRevision,
  hostLoginItemRemoved,
  hostManagesHostLoginItem,
  probeHostLoginItemRefresh,
  readHostLaunchdJobs,
  readHostLaunchdJobTarget,
  readHostLoginItemStatus,
  readHostStartLoginItemStatus,
  readParkedRegistrationTakeover,
  type HostLoginItemStatus,
  type ParkedRegistrationTakeover,
  type RegisterHostLoginItemResult,
} from "../app/host-login-item";
import {
  BUNDLED_CLI_LOCAL_VERSION,
  readBundledCliVersion,
  readCliManifest,
  resolveBundledCliPath,
} from "../cli/cli-discovery";
import {
  resolveBundledTraycerCliInvocation,
  type TraycerCliInvocation,
  runBundledTraycerCliJson,
  spawnDetachedBundledTraycerCliJson,
  streamBundledTraycerCliJson,
  TraycerCliError,
  type NdjsonEvent,
} from "../cli/traycer-cli";
import { withDesktopLifecycleOrigin } from "./lifecycle-origin-args";
import {
  withDesktopUpdateContender,
  withDesktopLifecycleTeardownContender,
  withDesktopAttemptMutation,
  withDesktopSupervisorRelaunchContender,
  DesktopCliLockBusyError,
  type DesktopUpdateContenderOutcome,
} from "./update-contender";
import {
  registerHostLoginItemWithAttempt,
  registerHostLoginItemWithStartGrant,
  unregisterHostLoginItemWithAttempt,
  publishRestartTombstoneWithAttempt,
  clearRestartTombstoneWithAttempt,
  withMintedAdoption,
  type LoginItemTeardownOutcome,
} from "./update-mutation";
import {
  readUpdateAttemptRecord,
  readUpdateAttemptRecordProvingAbsence,
  commitAttemptMutationWithCapability,
  deriveAttemptLiveness,
  isTerminalRetentionExpired,
  probeAttemptHolder,
  RECOMMENDED_ATTEMPT_STALENESS_MS,
  TERMINAL_ATTEMPT_RETENTION_MS,
  updateAttemptLockPath,
  updateAttemptRecordPath,
  verifyUpdateMutationCapability,
  readHostUpdateLastAttempt,
  writeHostUpdateLastAttempt,
  type HostUpdateAttemptIdentity,
  type HostUpdateAttemptRecord,
  type UpdateMutationCapability,
  type HostUpdateLastAttempt,
} from "@traycer-clients/shared/host-update";
import type { HostActivationDeferTarget } from "@traycer-clients/shared/platform/runner-host";
import { HOST_UPDATE_NOTICES } from "@traycer-clients/shared/platform/host-service-notices";
import {
  IDLE_ACTIVATION_ARMED,
  type BoundIdlePark,
  type BoundIdleTarget,
  type IdleHandoffOutcome,
} from "./pending-activation-idle-monitor";
import { WindowsHandoffRetry } from "./windows-handoff-retry";
import { OlderHostUpdateRetry } from "./older-host-update-retry";
import { currentBootId } from "@traycer/protocol/config/boot-id";
import type { HostUpdateAttemptPhase } from "@traycer/protocol/config/host-update-attempt";
import { hostUpdateFailureMessage } from "@traycer-clients/shared/host-update/store-format-refusal-copy";
import { HOST_UPDATE_SERVICE_UNSTARTABLE_EXIT_CODE } from "@traycer/protocol/host/lifecycle-constants";
import {
  isHostVersionBelow,
  MINIMUM_HOST_VERSION,
} from "@traycer/protocol/host/minimum-host-version";
import { HostFallbackReports } from "./host-fallback-reports";
import { readHostServiceOwner } from "./host-owner";
import {
  runDesktopActivationSegment,
  NO_DESKTOP_EXECUTOR_FAULTS,
  type DesktopActivationCycleOutcome,
  type DesktopActuatorSpan,
  type DesktopVerificationOutcome,
} from "./update-executor";
import {
  requiresPreReleaseListing,
  resolveHostChannelMode,
  resolveHostStageTarget,
} from "./host-stage-policy";
import {
  getHostFsLayout,
  cliLockPath,
  labelForEnvironment,
  smAppServiceAgentLabelId,
  type Environment,
  type HostFsLayout,
} from "./host-paths";
import {
  HOST_READY_POLL_MS,
  HOST_READY_TIMEOUT_MS,
  waitForHostReady,
  type HostReadinessResult,
} from "./host-readiness";
import type { SupervisorRunRead } from "./host-lifecycle-policy";
import {
  clearHostRemovedByUser,
  hostRemovalStatePath,
  isHostRemovedByUser,
  markHostRemovedByUser,
  markRemovalIncomplete,
  readHostRemovalState,
  onHostRemovalStateChanged,
} from "./host-removal-state";
import {
  attestedInstallGenerationFromDisk,
  compareHostVersions,
  deriveActivationState,
  deriveUpdateReady,
  isStrictlyNewerHostVersion,
  probeHostBusyVerdict,
  publishedHostProcessIsGone,
  readHostActivationTarget,
  readDesktopHostInstallRecord,
  readDesktopHostStagedRecord,
  readReachableHostIdentity,
  readRunningHostEvidence,
  readRunningHostIdentity,
  readRunningRuntimeVersion,
  type DesktopHostInstallRecord,
  type HostEndpointReachabilityProbe,
} from "./host-state";
import { readOlderHostActivity } from "./older-host-activity";
import { appliedLocalHostCapability } from "./local-host-capability";
import { readPublishedHostProcessLiveness } from "./host-process-liveness";
import { readPidMetadataState } from "./host-lifecycle";
import { getPublishedProcessIdentityVerdict } from "./process-identity";
import {
  restartTargetStillCurrent,
  type RestartTargetHost,
} from "@traycer-clients/shared/host-lock/restart-target";
import {
  AUTOMATIC_INTENTS_HELD_MESSAGE,
  AUTOMATIC_INTENTS_QUIESCED_MESSAGE,
  HOST_NOT_SERVICE_RUN_MESSAGE,
  HOST_REMOVED_BY_USER_MESSAGE,
  HOST_RUN_UNCONFIRMED_DETAIL,
  HOST_RUN_UNCONFIRMED_MESSAGE,
  HOST_RESTART_TARGET_CHANGED_MESSAGE,
  HOST_STARTUP_TURNED_OFF_NOTE,
  HOST_UNINSTALL_HOST_BUSY_MESSAGE,
  HOST_UNINSTALL_HOST_RUNNING_MESSAGE,
  HOST_UPDATE_SERVICE_DISABLED_MESSAGE,
  SERVICE_REGISTRATION_DISABLED_CODE,
  SERVICE_TASK_NOT_OWNED_CODE,
  SERVICE_TASK_NOT_OWNED_MESSAGE,
  SERVICE_TASK_OWNER_UNCONFIRMED_MESSAGE,
  HOST_UPDATED_SERVICE_DISABLED_MESSAGE,
  LAUNCH_APPLY_RECOVERY_BLOCKED,
  serviceTaskLeftInPlaceMessage,
  serviceTaskNotOwnedMessage,
  serviceTaskNotOwnedReason,
  type AbandonedByGuard,
  type ActivateInstalledOk,
  type ApplyStagedOk,
  type ApplyStagedOutcome,
  type ApplyStagedTrigger,
  type BusyContinuation,
  type ConvergeReadyOk,
  type ConvergeReadyVersionPolicy,
  type DownloadLaneStatus,
  type GuardedMutationOutcome,
  type HostControllerIntent,
  type HostRespawnMode,
  type HostStartMutationKind,
  type HostControllerStatus,
  type HostEnsureFailure,
  type HostUpdateDeferral,
  type LocalAttemptFacts,
  type TimedHostControllerStatus,
  type LocalAttemptLiveness,
  type InstallVersionOk,
  type LifecycleAdmissionBlock,
  type MutationKind,
  type MutationLaneStatus,
  type MutationOutcome,
  type MutationProgress,
  type PendingRevisionCaller,
  type RemoveTraycerOk,
  type LocalHostMutationIntent,
  type ServiceDefinitionRefreshOk,
  type ServiceDefinitionRefreshSpawn,
  type ServiceRegistrationOk,
  type StopHostOutcome,
  type StopHostRequest,
  type UninstallOk,
} from "./host-controller-types";
import {
  clearHostUpdateParkLatch,
  HOST_UPDATE_PARK_LATCH_TTL_MS,
  hostUpdateParkLatchPath,
  readHostUpdateParkLatch,
  standingHostUpdateParkLatch,
  writeHostUpdateParkLatch,
  type HostUpdateParkReason,
} from "./host-update-park-latch";

// HostController owns host lifecycle mutations in the main process.

// How long a streaming CLI child may stay SILENT before it is treated as
// wedged and killed. Not a ceiling on how long the work may take: the timer
// re-arms on every NDJSON event (`streamTraycerCliJson`), and the CLI emits
// progress per downloaded chunk plus watchdog/backoff heartbeats while a
// transfer is stalled.
//
// An absolute cap would kill slow downloads and lose partial data. The
// 10-minute idle budget leaves room for the CLI's 30s transfer watchdog.
//
// Deliberately shared by `host service install` too, not a tighter
// per-command bound: that command's legitimately SILENT windows stack -
// a 30s cli-lock wait, a 32s cooperative host stop (SHUTDOWN_FORCE_EXIT_MS
// + margin), and on win32 an install/replace sequence whose schtasks and
// PowerShell scan-and-kill subprocess timeouts alone sum past 100s with no NDJSON between
// them - so any bound tight enough to feel responsive risks SIGKILLing a
// slow-but-live registration mid-critical-section, the torn-record class
// the A8 comment above exists to prevent. Slow detection of a rare wedge
// beats a false kill of a real one.
const CLI_STREAM_IDLE_TIMEOUT_MS = 10 * 60_000;
// Fixup A9: the production desktop-held cli-lock wait/poll - matches the
// CLI's own `waitMs: 30_000` at every `withCliLock` call site (fixup A8).
// Exported (not just a local default) so `HostControllerOptions.desktopLockWaitMs`/
// `desktopLockPollIntervalMs` has one source of truth for its production
// value at the one real construction site (`desktop-startup.ts`), while
// still being an explicit, required, per-instance field - not a default
// parameter - so a test can inject a small override and prove the
// exhausted-lock -> `deferred` terminal contract in a unit suite instead of
// a real 30s wait.
export const DESKTOP_LOCK_WAIT_MS = 30_000;
export const DESKTOP_LOCK_POLL_INTERVAL_MS = 100;
const CLI_LOCK_BUSY_CODE = "E_CLI_LOCK_BUSY";
const HOST_BUSY_CODE = "E_HOST_BUSY";
const HOST_UPDATE_SHUTDOWN_DEFERRED = {
  kind: "deferred",
  message: "The host isn't ready to restart. The update is still waiting.",
} as const;
const HOST_UPDATE_ATTEMPT_ACTIVE_CODE = "E_HOST_UPDATE_ATTEMPT_ACTIVE";
const HOST_NOT_SERVICE_RUN_CODE = "E_HOST_NOT_SERVICE_RUN";
const HOST_RUN_UNCONFIRMED_CODE = "E_HOST_RUN_UNCONFIRMED";
const HOST_UNINSTALL_HOST_RUNNING_CODE = "E_HOST_UNINSTALL_HOST_RUNNING";
const HOST_RESTART_TARGET_CHANGED_CODE = "E_HOST_RESTART_TARGET_CHANGED";

/**
 * The CLI flags that hold a command to the host process a force restart was
 * confirmed for (`host/restart-target-guard.ts` in the CLI): none when the
 * restart was not confirmed for one.
 */
function restartTargetArgs(target: RestartTargetHost | null): string[] {
  return target === null
    ? []
    : [
        "--expect-host-pid",
        String(target.pid),
        "--expect-host-start-identity",
        target.startIdentity,
      ];
}
// `host service start` could not start the service: on a packaged Mac whose
// job launchd no longer has loaded, the start that is left is a register.
const SERVICE_CONTROL_FAILED_CODE = "E_SERVICE_CONTROL_FAILED";
const WINDOWS_HANDOFF_RETRY =
  "Choose File → Exit, then open Traycer from the Start menu and try again.";
function isWindowsHandoffRefusal(err: unknown): boolean {
  return (
    err instanceof TraycerCliError &&
    err.code === SERVICE_CONTROL_FAILED_CODE &&
    ((isPlainObject(err.details) &&
      err.details.reason === "windows-host-ancestry") ||
      // Before the typed reason, only this exact message identified the gate.
      (err.details === null &&
        err.message ===
          "Traycer could not continue this command outside the terminal. Run the command from a terminal outside Traycer."))
  );
}
const LOCK_BUSY_MESSAGE = "Another Traycer process is managing the host.";
const START_REFUSED = {
  kind: "deferred",
  message: "The host or its background settings changed. Check again.",
} as const;
// Another holder started the host, or launchd is admitting it. This outcome
// stays inside the start-first flow so it can observe and publish that host.
const HOST_NO_LONGER_DOWN = {
  kind: "deferred",
  message: "The host was started while this start waited for the lock.",
} as const;

/**
 * Why the CLI refused an apply because this account cannot start the service
 * it would stop, or `null` for any other failure. By code: the task disabled
 * by its owner (`E_SERVICE_REGISTRATION_DISABLED`), or a task that is not
 * this account's (`E_SERVICE_TASK_NOT_OWNED`, whose `details.reason` says
 * whether another Windows user owns it or its owner could not be confirmed) -
 * the launch apply's park, exit `HOST_UPDATE_SERVICE_UNSTARTABLE_EXIT_CODE`,
 * and an explicit apply's refusal, exit 1, alike. The bundled CLI sends the
 * code with the exit; the exit alone reads as the disabled park, the only one
 * a CLI sent before the code could say otherwise. None stopped, swapped or
 * wrote anything: the update is WAITING, not failed.
 */
function unstartableServiceRefusal(err: unknown): HostUpdateParkReason | null {
  if (!(err instanceof TraycerCliError)) return null;
  if (err.code === SERVICE_TASK_NOT_OWNED_CODE) {
    return serviceTaskNotOwnedReason(err.details) === "other-owner"
      ? "not-owned"
      : "owner-unconfirmed";
  }
  if (
    err.code === SERVICE_REGISTRATION_DISABLED_CODE ||
    err.exitCode === HOST_UPDATE_SERVICE_UNSTARTABLE_EXIT_CODE
  ) {
    return "disabled";
  }
  return null;
}

/** What the update-ready row and the apply outcome say for a parked update. */
function parkedUpdateNotice(reason: HostUpdateParkReason): HostUpdateDeferral {
  switch (reason) {
    case "disabled":
      return {
        message: HOST_UPDATE_SERVICE_DISABLED_MESSAGE,
        code: SERVICE_REGISTRATION_DISABLED_CODE,
      };
    case "not-owned":
      return {
        message: SERVICE_TASK_NOT_OWNED_MESSAGE,
        code: SERVICE_TASK_NOT_OWNED_CODE,
      };
    case "owner-unconfirmed":
      return {
        message: SERVICE_TASK_OWNER_UNCONFIRMED_MESSAGE,
        code: SERVICE_TASK_NOT_OWNED_CODE,
      };
  }
}

/** Where a detached CLI child's stdout/stderr files go, under the host home. */
const DETACHED_CLI_OUTPUT_DIRNAME = "desktop-cli";

/** A reversible suspension of the host starts; see `holdAutomaticIntents`. */
export interface AutomaticIntentHold {
  release(): void;
}

/**
 * Why a teardown left the login item alone on packaged macOS: the running
 * host is a terminal run (Uninstall and Remove), or the supervisor record was
 * in a writer's hand, so it could not be told (all three, Disable included).
 */
type LoginItemTeardownOverRun = "terminal-run" | "run-unconfirmed";

/** What a host start resolves while host starts are suspended. */
interface HostStartSuspended {
  readonly kind: "deferred";
  readonly message: string;
}

/**
 * How long `readLocalAttemptFacts` may reuse a holder verdict for an UNCHANGED
 * lock file (D13: "the probe cache TTL is bounded").
 *
 * Bounded on BOTH sides, and both bounds matter:
 *
 *   - above the broadcaster's 750 ms live cadence, so a status read during an
 *     update does not spawn a liveness probe per tick (`tasklist` on Windows);
 *   - well under the renderer's 5 s proof window, so a cached POSITIVE cannot
 *     outlive the proof it feeds — a stale `live` served from here would extend
 *     the gate the proof deadline exists to bound.
 *
 * Only a crashed holder can be served stale at all: the cache is fingerprinted
 * on the holder's identity and dropped outright when the lock file is gone, so
 * a normal release (executor finishes, unlinks) is observed on the next read
 * however warm the entry is.
 */
const LOCAL_ATTEMPT_HOLDER_CACHE_TTL_MS = 2_000;

/** The published shape, built in one place so its three call sites cannot drift. */
function localAttemptFacts(
  record: HostUpdateAttemptRecord,
  liveness: LocalAttemptLiveness,
  livenessObservedAtMs: number | null,
  installedGeneration: string | null,
): LocalAttemptFacts {
  return {
    attemptId: record.attemptId,
    generation: record.generation,
    sequence: record.sequence,
    targetVersion: record.targetVersion,
    phase: record.phase,
    continuation: record.continuation,
    updatedAt: record.updatedAt,
    error: record.error,
    liveness,
    livenessObservedAtMs,
    ...(process.platform === "darwin" &&
    record.phase === "waiting-to-activate" &&
    installedGeneration !== null &&
    record.claim?.installGeneration === installedGeneration
      ? { activationInstallGeneration: installedGeneration }
      : {}),
  };
}

/**
 * When the clock alone next changes what `readLocalAttemptFacts` answers for
 * this record, if that instant is still ahead of `nowMs`: a terminal record
 * stops showing once its retention runs out, and an active record with no
 * holder turns `interrupted` once its staleness grace ends. `null` otherwise.
 */
function attemptFactsExpiryMs(
  record: HostUpdateAttemptRecord,
  holderAbsent: boolean,
  nowMs: number,
): number | null {
  let expiresAtMs: number;
  if (record.execution === "terminal") {
    // `isTerminalRetentionExpired` is strict, so the record still shows at
    // exactly the retention bound.
    expiresAtMs =
      Date.parse(record.completedAt ?? record.updatedAt) +
      TERMINAL_ATTEMPT_RETENTION_MS +
      1;
  } else if (record.execution === "active" && holderAbsent) {
    expiresAtMs =
      Date.parse(record.updatedAt) + RECOMMENDED_ATTEMPT_STALENESS_MS;
  } else {
    return null;
  }
  return expiresAtMs > nowMs ? expiresAtMs : null;
}

/** A read of one status input, with the instant the clock alone changes it. */
interface TimedRead<T> {
  readonly value: T;
  readonly expiresAtMs: number | null;
}

function earliestExpiry(
  ...expiries: readonly (number | null)[]
): number | null {
  let earliest: number | null = null;
  for (const expiresAtMs of expiries) {
    if (expiresAtMs !== null && (earliest === null || expiresAtMs < earliest)) {
      earliest = expiresAtMs;
    }
  }
  return earliest;
}

/**
 * `host stop`'s own `forced` field when its result carries one, else what was
 * asked for. The CLI reports whether the stop actually had to force.
 */
function stopForcedFrom(raw: unknown, requestedForce: boolean): boolean {
  if (
    raw !== null &&
    typeof raw === "object" &&
    "forced" in raw &&
    typeof raw.forced === "boolean"
  ) {
    return raw.forced;
  }
  return requestedForce;
}

class HostReadinessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostReadinessError";
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Single user-visible message for the one park `traycer host doctor` cannot
 * clear: a Background Task Management record still registered under the legacy
 * CLI label (`legacy-registered`). Sibling of {@link HOST_LOGIN_ITEM_APPROVAL_REQUIRED},
 * here for the same reason - the actionable copy stays canonical.
 *
 * Routing a person to `doctor` here is worse than saying nothing, because
 * doctor re-runs the very register cycle that parks: the entry guard refuses to
 * boot out a legacy registration it cannot restore exactly, so every retry
 * parks again on the same evidence and the machine stays hostless while the
 * message implies progress is one command away.
 *
 * Only removing the stale row hands the label back, and only a person can do
 * it - macOS exposes no API to delete another build's BTM record, and
 * `sfltool resetbtm` resets EVERY app's login items on the machine, so it is
 * never the instruction.
 */
function staleLoginItemMessage(): string {
  return (
    "Traycer's background host cannot be registered: an older Traycer login " +
    "item is still registered with macOS under the same name, and it has to " +
    "be removed by hand. Open System Settings → General → Login Items & " +
    'Extensions, remove every Traycer entry under "Allow in the Background", ' +
    "then click Retry."
  );
}

/**
 * Why `readParkedRegistrationTakeover` refused the CLI takeover. Derived from
 * the exported union rather than re-declared, so a new refusal cannot appear
 * there without every reader here having to account for it.
 */
type ParkedNoTakeoverReason = Extract<
  ParkedRegistrationTakeover,
  { kind: "no-takeover" }
>["reason"];

/**
 * Keep the refusal reason separate from host-running so we do not recommend
 * doctor for legacy BTM records it cannot clear.
 */
type ParkedTakeoverDecision =
  | ParkedRegistrationTakeover
  | { readonly kind: "host-running" };

/**
 * `takeOverParkedRegistrationIfDown`'s answer. `attempted` carries the
 * takeover's outcome; `not-attempted` carries why, so the caller can name a
 * remedy instead of a generic recovery command. `refusal: null` means a host
 * was running.
 */
type ParkedTakeoverAttempt =
  | {
      readonly kind: "attempted";
      readonly outcome: MutationOutcome<{ readonly activated: boolean }>;
    }
  | {
      readonly kind: "not-attempted";
      readonly refusal: ParkedNoTakeoverReason | null;
    };

/**
 * The message for a park that left the machine with no host and no takeover,
 * given the login-item status read at the decision and the takeover's own
 * refusal.
 *
 * `legacy-registered` is the one refusal a person can act on, and the only one
 * `doctor` cannot clear (see {@link staleLoginItemMessage}). The rest -
 * `manifest-unreadable`, `job-running`, `job-indeterminate`,
 * `primary-manageable` - are transient or genuinely doctor's, so they keep the
 * doctor routing. A `null` reason means a host WAS running, which is not this
 * message's case at all; it keeps the doctor text rather than inventing one.
 */
function parkedWithNoHostMessage(args: {
  readonly loginItemStatus: HostLoginItemStatus;
  readonly refusal: ParkedNoTakeoverReason | null;
  readonly doctorMessage: string;
}): string {
  if (args.loginItemStatus === "requires-approval") {
    return HOST_LOGIN_ITEM_APPROVAL_REQUIRED.message;
  }
  return args.refusal === "legacy-registered"
    ? staleLoginItemMessage()
    : args.doctorMessage;
}

function progressFromNdjson(
  event: Extract<NdjsonEvent, { type: "progress" }>,
): MutationProgress {
  return {
    stage: event.stage,
    percent: event.percent,
    bytes: event.bytes,
    totalBytes: event.totalBytes,
    message: event.message,
    workUnits: event.workUnits,
  };
}

// The CLI names its network liveness ticks `registry-<resource>-<phase>`
// (registry/client.ts, commands/cli-upgrade.ts). They report that a fetch is
// still alive, not that the work moved to a new stage - see
// `setMutationProgress`.
const REGISTRY_LIVENESS_STAGE_PREFIX = "registry-";

function isRegistryLivenessStage(stage: string | null): boolean {
  return stage !== null && stage.startsWith(REGISTRY_LIVENESS_STAGE_PREFIX);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// ---- Tolerant local parsers for the CLI's NDJSON `result.data` payloads --
//
// Mirror commands/host-*.ts locally to avoid depending on CLI internals.

interface ApplyResultShape {
  readonly outcome: "no-op" | "applied" | "stage-fingerprint-mismatch";
  readonly installedVersion: string | null;
  readonly version: string | null;
  // The newly-COMMITTED record's runtime stamp (`record.runtimeVersion` on
  // the CLI's real `applied` outcome - `installer/apply.ts`'s
  // `ApplyHostOutcome`), not the pre-apply record's. Fixup B9: stamping
  // must decide off what this apply just wrote, never the record it
  // replaced - see the call site in `applyStagedCliOwned`.
  readonly runtimeVersion: string | null;
  readonly runningActivated: boolean;
  readonly installGeneration: string | null;
  readonly postSwapError: string | null;
  // The CLI's typed notice about a service registration an applied swap left
  // as it found it (`postSwapWarning {code, message, details}` on `host
  // apply`'s `applied` payload): a task its owner disabled, kept disabled, or
  // one that is not this account's, left alone - `details.reason` says
  // whether another Windows user owns it or its owner could not be confirmed.
  // `null` from a CLI built before it.
  readonly postSwapWarningCode: string | null;
  readonly postSwapWarningDetails: unknown;
  readonly stoppedBeforeSwap: boolean;
  readonly postSwapAction: string | null;
}

interface PurgeStageResultShape {
  readonly outcome: "purged" | "stage-fingerprint-mismatch" | null;
}

function parsePurgeStageResult(raw: unknown): PurgeStageResultShape {
  if (!isPlainObject(raw)) return { outcome: null };
  return {
    outcome:
      raw.outcome === "purged" || raw.outcome === "stage-fingerprint-mismatch"
        ? raw.outcome
        : null,
  };
}

function parseApplyResult(raw: unknown): ApplyResultShape {
  if (
    !isPlainObject(raw) ||
    raw.outcome === "no-op" ||
    raw.outcome === "stage-fingerprint-mismatch" ||
    raw.outcome === "stage-version-mismatch"
  ) {
    const installedVersion =
      isPlainObject(raw) && typeof raw.installedVersion === "string"
        ? raw.installedVersion
        : null;
    return {
      outcome:
        isPlainObject(raw) &&
        (raw.outcome === "stage-fingerprint-mismatch" ||
          raw.outcome === "stage-version-mismatch")
          ? "stage-fingerprint-mismatch"
          : "no-op",
      installedVersion,
      version: null,
      runtimeVersion: null,
      runningActivated: false,
      installGeneration: null,
      postSwapError: null,
      postSwapWarningCode: null,
      postSwapWarningDetails: null,
      stoppedBeforeSwap: false,
      postSwapAction: null,
    };
  }
  const record = isPlainObject(raw.record) ? raw.record : null;
  const lifecycle = isPlainObject(raw.serviceLifecycle)
    ? raw.serviceLifecycle
    : null;
  return {
    outcome: "applied",
    installedVersion: null,
    version:
      record !== null && typeof record.version === "string"
        ? record.version
        : null,
    runtimeVersion:
      record !== null && typeof record.runtimeVersion === "string"
        ? record.runtimeVersion
        : null,
    runningActivated: raw.runningActivated === true,
    installGeneration:
      typeof raw.installGeneration === "string" ? raw.installGeneration : null,
    postSwapError:
      typeof raw.postSwapError === "string" ? raw.postSwapError : null,
    postSwapWarningCode:
      isPlainObject(raw.postSwapWarning) &&
      typeof raw.postSwapWarning.code === "string"
        ? raw.postSwapWarning.code
        : null,
    postSwapWarningDetails: isPlainObject(raw.postSwapWarning)
      ? raw.postSwapWarning.details
      : null,
    stoppedBeforeSwap:
      lifecycle !== null && lifecycle.stoppedBeforeSwap === true,
    postSwapAction:
      lifecycle !== null && typeof lifecycle.postSwapAction === "string"
        ? lifecycle.postSwapAction
        : null,
  };
}

interface InstallResultShape {
  readonly version: string | null;
  readonly runtimeVersion: string | null;
  readonly installGeneration: string | null;
  readonly postSwapError: string | null;
  readonly postSwapAction: string | null;
  readonly stoppedBeforeSwap: boolean;
}

function parseInstallResult(raw: unknown): InstallResultShape {
  if (!isPlainObject(raw)) {
    return {
      version: null,
      runtimeVersion: null,
      installGeneration: null,
      postSwapError: null,
      postSwapAction: null,
      stoppedBeforeSwap: false,
    };
  }
  const lifecycle = isPlainObject(raw.serviceLifecycle)
    ? raw.serviceLifecycle
    : null;
  return {
    version: typeof raw.version === "string" ? raw.version : null,
    runtimeVersion:
      typeof raw.runtimeVersion === "string" ? raw.runtimeVersion : null,
    installGeneration:
      typeof raw.installGeneration === "string" ? raw.installGeneration : null,
    postSwapError:
      lifecycle !== null && typeof lifecycle.postSwapError === "string"
        ? lifecycle.postSwapError
        : null,
    postSwapAction:
      lifecycle !== null && typeof lifecycle.postSwapAction === "string"
        ? lifecycle.postSwapAction
        : null,
    stoppedBeforeSwap: lifecycle?.stoppedBeforeSwap === true,
  };
}

interface EnsureResultShape {
  readonly installed: boolean;
  readonly registered: boolean;
  readonly running: boolean;
  readonly version: string | null;
  readonly runtimeVersion: string | null;
  readonly action:
    | "noop"
    | "installed"
    | "service-registered"
    | "started"
    | null;
  readonly installGeneration: string | null;
  readonly postSwapError: string | null;
  readonly stoppedBeforeSwap: boolean;
}

// A Retry click keeps the background version policy but is a fresh request
// to repair missing files, even after a failed automatic transfer.
type EnsurePolicy = ConvergeReadyVersionPolicy | "background" | "retry";

function parseEnsureResult(raw: unknown): EnsureResultShape {
  if (!isPlainObject(raw)) {
    return {
      installed: false,
      registered: false,
      running: false,
      version: null,
      runtimeVersion: null,
      action: null,
      installGeneration: null,
      postSwapError: null,
      stoppedBeforeSwap: false,
    };
  }
  const action =
    raw.action === "noop" ||
    raw.action === "installed" ||
    raw.action === "service-registered" ||
    raw.action === "started"
      ? raw.action
      : null;
  return {
    installed: raw.installed === true,
    registered: raw.registered === true,
    running: raw.running === true,
    version: typeof raw.version === "string" ? raw.version : null,
    runtimeVersion:
      typeof raw.runtimeVersion === "string" ? raw.runtimeVersion : null,
    action,
    installGeneration:
      typeof raw.installGeneration === "string" ? raw.installGeneration : null,
    postSwapError:
      typeof raw.postSwapError === "string" ? raw.postSwapError : null,
    stoppedBeforeSwap:
      isPlainObject(raw.serviceLifecycle) &&
      raw.serviceLifecycle.stoppedBeforeSwap === true,
  };
}

interface StampRuntimeResultShape {
  readonly outcome: "stamped" | "superseded" | null;
  readonly reason:
    | "no-install-record"
    | "runtime-already-stamped"
    | "runtime-version-mismatch"
    | "generation-mismatch"
    | "no-live-host"
    | "pid-evidence-mismatch"
    | "pid-not-live"
    | null;
}

function parseStampRuntimeResult(raw: unknown): StampRuntimeResultShape {
  if (!isPlainObject(raw)) return { outcome: null, reason: null };
  return {
    outcome:
      raw.outcome === "stamped" || raw.outcome === "superseded"
        ? raw.outcome
        : null,
    reason:
      raw.reason === "no-install-record" ||
      raw.reason === "runtime-already-stamped" ||
      raw.reason === "runtime-version-mismatch" ||
      raw.reason === "generation-mismatch" ||
      raw.reason === "no-live-host" ||
      raw.reason === "pid-evidence-mismatch" ||
      raw.reason === "pid-not-live"
        ? raw.reason
        : null,
  };
}

interface ServiceStartResultShape {
  readonly installGeneration: string | null;
  readonly runtimeVersion: string | null;
  readonly runtimeWasNull: boolean;
  /** A parked activation continuation was safely stopped, not relaunched. */
  readonly restarted: boolean;
  /**
   * The command REFUSED under its own lock and left the service untouched,
   * because a parked packaged activation made a generic restart unsafe.
   *
   * Distinct from `restarted:false`, which stopped the service. Collapsing the
   * two would report a still-running host as `{activated:false}` - the shape
   * that reads as "your restart did nothing and your host is down".
   */
  readonly deferredForParkedActivation: boolean;
}

function parseServiceStartResult(raw: unknown): ServiceStartResultShape {
  if (!isPlainObject(raw)) {
    return {
      installGeneration: null,
      runtimeVersion: null,
      runtimeWasNull: false,
      restarted: true,
      deferredForParkedActivation: false,
    };
  }
  // `streamBundled` returns CLI `data` directly. Keep this tolerant of the
  // full command envelope as well: recovery is a safety boundary and must
  // never treat a parked safe-stop as a successful relaunch solely because a
  // caller preserved that envelope for diagnostics.
  const data = isPlainObject(raw.data) ? raw.data : raw;
  return {
    installGeneration:
      typeof data.installGeneration === "string"
        ? data.installGeneration
        : null,
    runtimeVersion:
      typeof data.runtimeVersion === "string" ? data.runtimeVersion : null,
    runtimeWasNull: data.runtimeWasNull === true,
    // `host restart` reports this field directly; the free-port recovery
    // command names the same fact by the restarted label. Older commands did
    // neither, so retain their historic successful-start interpretation.
    restarted:
      data.restarted === false || data.restartedLabel === null ? false : true,
    // Must be an explicit `=== true`: a command that predates the flag omits
    // the field, and treating "absent" as a deferral would turn every legacy
    // safe-stop into a silent no-op report.
    deferredForParkedActivation: data.deferredForParkedActivation === true,
  };
}

/**
 * `host service refresh`'s `data.result`. The verb ships in this same bundle,
 * so a shape outside its three arms is a contract break, and it throws (the
 * lane reports it as the refresh failing) rather than reading as "current".
 */
function parseServiceDefinitionRefresh(
  raw: unknown,
): ServiceDefinitionRefreshOk {
  const data = isPlainObject(raw) && isPlainObject(raw.data) ? raw.data : raw;
  const result =
    isPlainObject(data) && isPlainObject(data.result) ? data.result : null;
  const kind = result === null ? null : result.kind;
  if (kind === "not-registered" || kind === "current") {
    return { result: kind, appliesAt: null };
  }
  if (
    kind === "refreshed" &&
    result !== null &&
    (result.appliesAt === "next-start" || result.appliesAt === "next-login")
  ) {
    return { result: "refreshed", appliesAt: result.appliesAt };
  }
  throw new Error("host service refresh returned an unrecognized result");
}

interface UninstallResultShape {
  readonly removedInstallDir: boolean;
  readonly removedStagedDir: boolean;
  readonly serviceUninstalled: boolean;
  readonly serviceRegistrationRetained: boolean | null;
  readonly serviceWarning: string | null;
}

// `all` mirrors the legacy IPC-layer `projectUninstallResult` leniency: an
// `--all` uninstall always requests service deregistration, so a CLI
// response that omits `serviceUninstalled` (rather than explicitly reporting
// `false`) is read as deregistered. `removedRecord` is an older CLI field
// name for `removedInstallDir` - accepted for backward compatibility with a
// CLI build that predates the rename.
//
// `loginItemGone`: this app removed its macOS login item, and macOS says so.
function parseUninstallResult(
  raw: unknown,
  all: boolean,
  loginItemGone: boolean,
): UninstallResultShape {
  if (!isPlainObject(raw)) {
    return {
      removedInstallDir: false,
      removedStagedDir: false,
      serviceUninstalled: false,
      serviceRegistrationRetained: null,
      serviceWarning: null,
    };
  }
  // The CLI's `serviceWarning {code, message, details}`: the registration
  // under the host's name is not this account's - another Windows user's, or
  // one whose owner could not be confirmed (`details.reason`) - and the
  // removal left it in place. Nothing of this account's was deregistered, so
  // it is not reported as if it had been. Rendered in this app's words, not
  // the CLI's.
  const leftInPlace =
    isPlainObject(raw.serviceWarning) &&
    raw.serviceWarning.code === SERVICE_TASK_NOT_OWNED_CODE
      ? raw.serviceWarning
      : null;
  return {
    removedInstallDir:
      raw.removedStagedDir !== false &&
      (raw.removedInstallDir === true ||
        (raw.removedInstallDir === undefined && raw.removedRecord === true)),
    removedStagedDir: raw.removedStagedDir === true,
    serviceUninstalled:
      leftInPlace === null &&
      (raw.serviceUninstalled === true ||
        (all && raw.serviceUninstalled !== false)),
    // The CLI's tri-state, carried through: `null` means it could not tell.
    // On macOS it cannot see a login item that is registered but not loaded,
    // so its `serviceManagerClear` counts together with `loginItemGone`.
    serviceRegistrationRetained:
      raw.serviceRegistrationRetained === true
        ? true
        : raw.serviceRegistrationRetained === false ||
            (raw.serviceManagerClear === true && loginItemGone)
          ? false
          : null,
    serviceWarning:
      leftInPlace === null
        ? null
        : serviceTaskLeftInPlaceMessage(
            serviceTaskNotOwnedReason(leftInPlace.details),
          ),
  };
}

interface AvailableSnapshotShape {
  readonly valid: boolean;
  readonly latest: string;
  readonly versions: ReadonlyArray<{
    readonly version: string;
    readonly available: boolean;
  }>;
}

/**
 * Why `applyPendingLoginItemRevisionIfIdle` owes the running service a
 * refresh: the installer's marker, or a supervisor from a replaced bundle.
 */
type LaunchAgentRefreshCause =
  | "pending-revision-marker"
  | "supervisor-predates-bundle";

// One attempt of the locked macOS activation cycle. The extra arm marks
// the one failure class the wrapper may repair by re-running the cycle:
// "register completed, host did not come up in time". Deliberately NOT a
// MutationOutcome kind - it must never escape to a caller, and carrying
// the message (not the built failure) defers `failedAfterServiceCycle`'s
// reload side effect until the retry is truly exhausted.
type MacActivationCycleAttempt =
  | MutationOutcome<{ readonly activated: boolean }>
  | {
      readonly kind: "retryable-readiness-timeout";
      readonly message: string;
      // Carried so the retry decision can tell "the host came up late" from
      // "a host is reachable": `prePid` is who was serving BEFORE this cycle
      // tore it down, and `expectedRuntimeVersion` is what the cycle had to
      // produce. Without both, a reachable outgoing host reads as success.
      readonly prePid: number | null;
      readonly expectedRuntimeVersion: string | null;
    };

interface ManualMacStart {
  readonly kind: "manual-start";
  readonly expectedInstallGeneration: string;
}

// Automatic starts need an empty slot. A manual Start also names the
// installation the person saw before the registration lock was acquired.
type MacActivationTarget = RestartTargetHost | "down" | ManualMacStart | null;

type DownOnlyMacStart =
  | { readonly kind: "after-swap"; readonly installGeneration: string }
  | ManualMacStart
  // Once the registration step returns, the bytes check overlaps readiness.
  | {
      readonly kind: "start-installed";
      readonly afterRegister: (() => void) | null;
    }
  | { readonly kind: "recover-down" };

interface EligibleStage {
  readonly version: string;
  readonly fingerprint: string;
}

// Mirrors the real wire shape `traycer host available --json` emits
// (`traycer-cli/src/commands/host-available.ts`'s `data` envelope):
// `{ manifest: { latest, versions[].platforms[platformKey] }, manifestUrl,
// platformKey }` - NOT a flat `{latest, versions[].platformAsset}` shape.
// Pinned against the CLI's real command output by the contract test in
// `traycer-cli/src/commands/__tests__/host-available.test.ts`.
function parseAvailableSnapshot(raw: unknown): AvailableSnapshotShape {
  if (!isPlainObject(raw) || typeof raw.platformKey !== "string") {
    return { valid: false, latest: "", versions: [] };
  }
  const platformKey = raw.platformKey;
  const manifest = isPlainObject(raw.manifest) ? raw.manifest : null;
  if (
    manifest === null ||
    typeof manifest.latest !== "string" ||
    !Array.isArray(manifest.versions)
  ) {
    return { valid: false, latest: "", versions: [] };
  }
  const versions = manifest.versions.flatMap((entry) => {
    if (!isPlainObject(entry) || typeof entry.version !== "string") return [];
    const platforms = isPlainObject(entry.platforms) ? entry.platforms : null;
    const asset = platforms !== null ? platforms[platformKey] : null;
    return [
      {
        version: entry.version,
        // A platform asset can remain physically present while a release is
        // withdrawn. `host available` is the curation authority for staged
        // bytes, so a yanked entry is ineligible even if its asset says it
        // can be downloaded.
        available:
          entry.yanked !== true &&
          isPlainObject(asset) &&
          asset.available === true,
      },
    ];
  });
  return { valid: true, latest: manifest.latest, versions };
}

// Resolve the host-runtime archive bundled beside the desktop's CLI binary
// (`resources/cli/win32-<arch>/host-runtime-win32-<arch>.tar.gz`, or `.zip`
// when that is the signed asset). Windows-only. Host ensure spawns the
// in-bundle CLI (`resolveBundledCliPath`), so on POSIX `process.execPath`
// already sits in that directory and the CLI's `resolveBundledHostArchive`
// finds the archive. The per-user slot (`~/.traycer/cli/.../bin/traycer`)
// is a copy on every platform, including POSIX, and is not the process
// ensure runs. On Windows that copy is also what a terminal would run, and
// the in-bundle path is still passed here as `--bundled` because a Windows
// slot copy does not sit beside the archive. A pinned CLI then verifies the
// sibling descriptor and records registry provenance. An unpinned CLI treats
// the same path as a local file. `--from` would record every install as
// unsigned. Returns null when there is no packaged archive (dev builds,
// CLI-only installs). `host ensure` then uses its normal resolution.
async function resolveWindowsBundledHostArchive(): Promise<string | null> {
  if (process.platform !== "win32") return null;
  const bundledCli = await resolveBundledCliPath();
  if (bundledCli === null) return null;
  // No native Windows arm64 host - arm64 runs the x64 runtime (mirrors
  // resolveBundledHostArchive in the CLI). tar.gz first, then zip, same
  // order as the CLI's candidate names.
  const arch = process.arch === "arm64" ? "x64" : process.arch;
  const dir = dirname(bundledCli);
  for (const name of [
    `host-runtime-win32-${arch}.tar.gz`,
    `host-runtime-win32-${arch}.zip`,
  ]) {
    const archive = join(dir, name);
    try {
      await access(archive, constants.R_OK);
      return archive;
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

// Selection hint only. `host ensure` verifies both the descriptor and archive
// before installing; Desktop never grants trust based on this read.
async function carriedHostVersion(): Promise<string | null> {
  const cli = await resolveBundledCliPath();
  if (cli === null) return null;
  const arch =
    process.platform === "win32" && process.arch === "arm64"
      ? "x64"
      : process.arch;
  try {
    const descriptor: unknown = JSON.parse(
      await readFile(
        join(
          dirname(cli),
          `host-runtime-${process.platform}-${arch}.descriptor.json`,
        ),
        "utf8",
      ),
    );
    return isPlainObject(descriptor) && typeof descriptor.version === "string"
      ? descriptor.version
      : null;
  } catch {
    return null;
  }
}

function latestVersionFromSnapshot(
  snapshot: AvailableSnapshotShape,
): string | null {
  if (snapshot.latest.length === 0) return null;
  const entry = snapshot.versions.find(
    (candidate) => candidate.version === snapshot.latest,
  );
  return entry !== undefined && entry.available ? entry.version : null;
}

// The listing rows background staging may actually choose between: installable
// on this platform and not yanked. Every policy question in
// `host-stage-policy.ts` is asked against this set, so a broken or withdrawn
// release is gone before any of them run.
function installableVersions(snapshot: AvailableSnapshotShape): string[] {
  return snapshot.versions
    .filter((entry) => entry.available)
    .map((entry) => entry.version);
}

/**
 * Narrow structural slice of `HostLifecycle` that `HostController` actually
 * calls - the same "narrow interface for testability" pattern as
 * `IpcHostLifecycle` / `IpcHostController`: tests supply a lightweight fake
 * instead of constructing the real, heavier `HostLifecycle` class. The real
 * class satisfies this structurally; no explicit `implements` needed.
 */
export interface HostControllerHostLifecycle {
  notifyRespawning(): void;
  ensureWatcherInstalled(): void;
  reloadSnapshotFromDisk(): Promise<unknown>;
}

/**
 * The live supervisor record, read fresh and identity-checked - the host
 * lifecycle policy store's `readSupervisorRun`, which never throws. The
 * teardown routes ask it whether the running host is a person's `traycer
 * host start` in a terminal before they touch anything.
 */
export interface HostControllerSupervisorRun {
  supervisorProvenGone(): Promise<boolean>;
  readSupervisorRun(): Promise<SupervisorRunRead>;
  readSupervisorRunProvingAbsence(): Promise<SupervisorRunRead | "in-motion">;
}

export interface HostControllerOptions {
  readonly mayUpdateAutomatically?: AutomaticUpdatePermission;
  readonly environment: Environment;
  readonly hostLifecycle: HostControllerHostLifecycle;
  readonly supervisorRun: HostControllerSupervisorRun;
  /**
   * Real-endpoint-reachability probe for `readRunningRuntimeVersion`
   * (fixup A3). Production passes `canReachHostWebsocketUrl` from
   * `./host-lifecycle`; tests substitute a deterministic stub instead of
   * depending on a real TCP listener bound to a fixture's `websocketUrl`.
   */
  readonly reachabilityProbe: HostEndpointReachabilityProbe;
  /**
   * Fixup A9: injectable override for the desktop-held cli-lock's own
   * wait/poll timing at every `withDesktopCliLock` call site. Production
   * passes `DESKTOP_LOCK_WAIT_MS`/`DESKTOP_LOCK_POLL_INTERVAL_MS`
   * (30_000ms/100ms, matching the CLI's own 30s `waitMs` - fixup A8);
   * tests substitute a much smaller wait so the exhausted-lock ->
   * `deferred` terminal contract is provable in a unit suite instead of a
   * real 30s wait.
   */
  readonly desktopLockWaitMs: number;
  readonly desktopLockPollIntervalMs: number;
}

type FailedRegistration =
  | "enabled-without-job"
  | "not-registered"
  | "not-found"
  | "not-supported";
/**
 * `runLockedMacActivationCycle`'s desktop-locked closure result (fixup A7).
 * `"terminal"` short-circuits with a final outcome decided under the lock
 * (no host installed, busy). `"registered"` carries just enough state for
 * the CALLER to finish the choreography (stamp-runtime CAS + readiness
 * wait) AFTER the lock has released - those steps must never run while
 * still holding it, see the comment at the return site.
 * `"register-failed"` is the SMAppService refusal
 * or a confirmed missing job, also resolved after the
 * lock releases, because its recovery spawns the CLI, which re-acquires
 * this same lock (lock rule 3).
 */
type LockedMacActivationStep =
  | {
      readonly phase: "terminal";
      readonly outcome: MutationOutcome<{ readonly activated: boolean }>;
    }
  | {
      readonly phase: "register-failed";
      readonly status: FailedRegistration;
      readonly prePid: number | null;
      readonly expectedRuntimeVersion: string | null;
    }
  | {
      readonly phase: "registered";
      readonly registerResult: RegisterHostLoginItemResult;
      readonly prePid: number | null;
      readonly expectedGeneration: string | null;
      readonly expectedRuntimeVersion: string | null;
    }
  /**
   * `registerHostLoginItem` parked before its first bootout: no process was
   * torn down and none was asked for, so a readiness wait here can only time
   * out. Resolved after the lock releases by asking the RUNNING host to
   * restart itself through the CLI (`host restart`, cooperative claim →
   * commit → kickstart); the supervisor it relaunches re-resolves the install
   * record on spawn, which is the activation this cycle set out to perform.
   * With NO host running and a park SMAppService can never resolve, the
   * CLI-owned LaunchAgent takes the registration over instead
   * (`takeOverParkedRegistrationIfDown`).
   */
  | {
      readonly phase: "parked";
      readonly prePid: number | null;
      readonly expectedGeneration: string | null;
      readonly expectedRuntimeVersion: string | null;
    };

// Phases where a pending packaged-macOS activation could still be continued.
// Deliberately a pre-filter and NOT policy: `waiting-for-work` is excluded
// because its bytes are not placed (a plain restart is already correct there),
// and the three terminals because there is nothing left to continue. Whether a
// claim on any remaining phase is legal stays `decideAttemptClaim`'s call.
const FORCE_RESTART_CONTINUATION_PHASES: ReadonlySet<HostUpdateAttemptPhase> =
  new Set<HostUpdateAttemptPhase>([
    "downloading",
    "preparing",
    "applying",
    "waiting-to-activate",
    "restarting",
    "verifying",
  ]);

/** Non-`ok` takeover outcomes all carry a user-facing message. */
function describeTakeoverRefusal(outcome: MutationOutcome<never>): string {
  return "message" in outcome ? outcome.message : LOCK_BUSY_MESSAGE;
}

const HOST_UPDATE_ACTIVATING_MESSAGE =
  "An update is activating - the host will restart on its own.";

function isUpdateContention(err: unknown): err is TraycerCliError & {
  readonly code:
    | typeof HOST_UPDATE_ATTEMPT_ACTIVE_CODE
    | typeof CLI_LOCK_BUSY_CODE;
} {
  return (
    err instanceof TraycerCliError &&
    (err.code === HOST_UPDATE_ATTEMPT_ACTIVE_CODE ||
      err.code === CLI_LOCK_BUSY_CODE)
  );
}

function handoffDeferralNotice(raw: Record<string, unknown>): string | null {
  switch (raw.desktopActivationHandoffCode) {
    case HOST_UPDATE_ATTEMPT_ACTIVE_CODE:
      return updateAttemptNotice(raw.desktopActivationHandoffDetails);
    case CLI_LOCK_BUSY_CODE:
      return HOST_UPDATE_NOTICES.lockBusy;
    case HOST_NOT_SERVICE_RUN_CODE:
      return HOST_NOT_SERVICE_RUN_MESSAGE;
    case HOST_RUN_UNCONFIRMED_CODE:
      return HOST_RUN_UNCONFIRMED_DETAIL;
    case HOST_BUSY_CODE:
      return HOST_UPDATE_NOTICES.waitingToActivate;
    default:
      return null;
  }
}

function updateAttemptNotice(details: unknown): string {
  const phase = isPlainObject(details) ? details.phase : null;
  log.debug("[host-controller] host operation deferred to pending update", {
    phase,
    attemptId: isPlainObject(details) ? details.attemptId : null,
  });
  switch (phase) {
    case "waiting-for-work":
      return HOST_UPDATE_NOTICES.waitingForWork;
    case "waiting-to-activate":
      return HOST_UPDATE_NOTICES.waitingToActivate;
    default:
      return HOST_UPDATE_NOTICES.inProgress;
  }
}

/**
 * The parked identity a `resumed` report may name, or `null`.
 *
 * All three fields or none: a partially decoded identity is not a weaker
 * identity, it is a different attempt with two fields borrowed. Generation and
 * sequence must be real integers - `Number.isInteger` rather than `typeof
 * number`, because `NaN` and `1.5` are both `number` and neither can name a
 * record.
 *
 * `null` is a supported answer, not a failure: an older CLI predates this field
 * entirely, and the caller treats "could not name it" as a reason to stop
 * rather than a reason to guess.
 */
function decodeParkedIdentity(
  raw: Record<string, unknown>,
): HostUpdateAttemptIdentity | null {
  const attemptId = raw.attemptId;
  const generation = raw.generation;
  const sequence = raw.sequence;
  // Check typeof first to narrow unknown. Number.isInteger alone cannot narrow
  // it.
  if (
    typeof attemptId !== "string" ||
    attemptId.length === 0 ||
    typeof generation !== "number" ||
    !Number.isInteger(generation) ||
    typeof sequence !== "number" ||
    !Number.isInteger(sequence)
  ) {
    return null;
  }
  return { attemptId, generation, sequence };
}

/**
 * Decode the bundled CLI's verification report into Desktop's outcome type.
 *
 * ## Why this is a decoder and not a cast
 *
 * The CLI reports `outcome` and Desktop reads `kind`. We bundle a separately
 * versioned binary whose JSON can have an unfamiliar shape. A cast cannot
 * validate it.
 *
 * Total by construction: anything unrecognized becomes `indeterminate`, never
 * a terminal verdict. An unreadable answer is the absence of evidence, and
 * turning it into `complete` is exactly how a `verifying` record would acquire
 * a success it never earned.
 */
function decodeVerificationReport(value: unknown): DesktopVerificationOutcome {
  if (value === null || typeof value !== "object") {
    return {
      kind: "indeterminate",
      reason: "verification report was not an object",
    };
  }
  const raw: Record<string, unknown> = { ...value };
  const outcome = raw.outcome;
  const reason = typeof raw.reason === "string" ? raw.reason : "unspecified";
  switch (outcome) {
    case "complete":
      return { kind: "complete" };
    case "failed":
      return { kind: "failed", reason };
    case "resumed":
      return {
        kind: "resumed",
        continuation: "activate",
        parked: decodeParkedIdentity(raw),
      };
    case "indeterminate":
      return { kind: "indeterminate", reason };
    default:
      return {
        kind: "indeterminate",
        reason: `unrecognized verification outcome ${JSON.stringify(outcome)}`,
      };
  }
}

type LaunchApply = {
  readonly installed: DesktopHostInstallRecord | null;
  readonly stage: EligibleStage;
};

// The CLI may already have written the apply or activation diagnostic.
type StagedApplyCommandOutcome =
  | ApplyStagedOutcome
  | {
      readonly kind: "activation-unconfirmed";
      readonly outcome: MutationOutcome<ApplyStagedOk>;
    };

export class HostController {
  private readonly mayUpdateAutomatically: AutomaticUpdatePermission;
  private readonly environment: Environment;
  private readonly layout: HostFsLayout;
  private readonly lockPath: string;
  private readonly hostLifecycle: HostControllerHostLifecycle;
  private readonly supervisorRun: HostControllerSupervisorRun;
  private readonly reachabilityProbe: HostEndpointReachabilityProbe;
  private readonly desktopLockWaitMs: number;
  private readonly desktopLockPollIntervalMs: number;

  private mutationTail: Promise<void> = Promise.resolve();
  private mutationStatus: MutationLaneStatus | null = null;
  // Keep exclusive ownership while checking a launch, without telling
  // subscribers or a status poll that an update is being applied.
  private checkingLaunchPermission = false;
  // Bumped on every mutation start AND end. `streamBundled` captures it at
  // spawn so a CLI child's progress events publish only while the mutation
  // that spawned it is still the active one - `mutationStatus` itself is
  // replaced on every progress merge, so object identity cannot serve as
  // the ownership token.
  private mutationEpoch = 0;

  // Fixup B15: `applyPendingLoginItemRevisionIfIdle`'s disruptive
  // SMAppService cycle is reachable both outside the FIFO mutation lane
  // (the pending-login-item-revision monitor's poll loop) and reentrantly
  // from within an already-running lane job (`convergeReadyPackagedMac`),
  // where routing it through `enqueueMutation` would deadlock - see that
  // method's own comment. Tracked on this independent tail instead, so
  // `awaitMutationLaneIdle` (the quit-time drain) can still see it without
  // giving it FIFO exclusivity it neither needs nor can safely have (the
  // desktop cli-lock already provides real exclusivity for the disruptive
  // section itself).
  private pendingRevisionTail: Promise<void> = Promise.resolve();

  // Coalesce pending revision calls per HostController.
  private pendingRevisionCycleInFlight: Promise<MutationOutcome<ConvergeReadyOk> | null> | null =
    null;

  // The EFFECTIVE owner policy of the cycle in the slot above, which is not
  // necessarily the policy of the caller that opened it: a within-lane joiner
  // UPGRADES it (see `applyPendingLoginItemRevisionIfIdle`). The reverse
  // admission check reads this rather than its own parameter, because a
  // coalesced call runs once for every caller attached to it - deciding on
  // the first caller's policy alone would refuse on behalf of a joiner whose
  // own lane job is the very thing being refused for.
  private pendingRevisionCycleCaller: PendingRevisionCaller | null = null;

  // Whether the cycle in the slot ended by refusing on OUTSIDE-lane policy.
  // Distinguishes that refusal from every other `null` (nothing to do, not
  // reachable, quarantined, host busy), which is what lets a within-lane
  // joiner tell "there was nothing to apply" from "it was refused for MY
  // lane" - only the second is worth re-attempting.
  private pendingRevisionCycleDeferredByLane = false;

  // True only while a pending-login-item revision cycle is COMMITTED - past
  // every precheck and either waiting on the desktop lock or running its
  // bootout/re-register. Deliberately narrower than the D1 in-flight slot
  // above, which is occupied during the prechecks of every monitor tick;
  // admission must not refuse a user's install because a poll happened to be
  // reading files at that moment.
  private pendingRevisionCycleDisruptive = false;

  private downloadTail: Promise<void> = Promise.resolve();
  private downloadStatus: DownloadLaneStatus | null = null;
  private downloadAbortController: AbortController | null = null;
  private stageLatestInFlight: Promise<void> | null = null;
  private stageLatestPending = false;
  private eligibleStage: EligibleStage | null = null;

  private latestVersionCache: string | null = null;
  // Whether the last look at the release list got no usable answer.
  private updateCheckFailed = false;

  private readonly olderHostUpdate = new OlderHostUpdateRetry({
    apply: (trigger) => this.runApplyStaged(trigger, false),
    runsOlderHost: () => this.hasPublishedBelowFloorHost(),
    probeHostBusy: () => probeHostBusyVerdict(this.layout),
    updateCheckFailed: (installedVersion) =>
      this.updateCheckFailed ||
      (this.latestVersionCache !== null &&
        (isStrictlyNewerHostVersion(
          this.latestVersionCache,
          installedVersion,
        ) ||
          !compareHostVersions(this.latestVersionCache, installedVersion)
            .comparable)),
    onChange: () => this.notifyStatusInputsChanged(),
  });

  // Consent is specific to a failed takeover of this installation. Never
  // infer a disabled label from a bootstrap exit code or an absent job.
  private failedTakeover: {
    readonly status: FailedRegistration;
    readonly generation: string;
    readonly disabled: boolean;
  } | null = null;
  private readonly fallbackReports = new HostFallbackReports();

  // The last ensure that ended `failed` (or `installed-not-converged`), for
  // `HostControllerStatus.lastEnsureFailure`: set by `convergeReady`, cleared
  // by the next one that ends `ok` and by any status read that finds the host
  // reachable. `ensureFailureCode` carries the CLI's error code from
  // `classifyEnsureLikeError` to that record within ONE lane job - the lane
  // runs a job at a time, and `convergeReady` resets it before its body runs.
  // A successful keep-installed ensure can confirm a live host without
  // completing a refused manual update, even on the same release line.
  private windowsReopenTarget: string | null = null;
  private lastEnsureFailure: HostEnsureFailure | null = null;
  private ensureFailureCode: string | null = null;

  // Direct `getStatus` callers (IPC priming, menu refresh) never see the
  // broadcaster's retained fields. `directRepairs` counts the direct reads
  // that asked for a repair - a partial answer, or a reachability the previous
  // read of either kind (`lastReadReachable`) did not see - so the broadcaster
  // delivers its own answer once per batch even when it equals what it last
  // published. The change check compares only against the last publication,
  // so neither reason can be left to it.
  private directRepairs = 0;
  private lastReadReachable: boolean | null = null;

  // Session quarantine for the pending-LaunchAgent-revision fast-path
  // refresh. The controller lives for the process lifetime.
  private pendingRevisionRefreshQuarantined = false;

  // Host-start suspension (host lifecycle modes, "Automatic producers during
  // quit and in `none`", now widened to every host start). `quiesced` is
  // permanent; `holds` counts the reversible suspensions still open. See
  // `quiesce` / `holdAutomaticIntents`.
  private automaticIntentsQuiesced = false;
  private automaticIntentHolds = 0;

  constructor(opts: HostControllerOptions) {
    this.mayUpdateAutomatically =
      opts.mayUpdateAutomatically ?? (async () => false);
    this.environment = opts.environment;
    this.layout = getHostFsLayout(opts.environment);
    this.lockPath = cliLockPath(opts.environment);
    this.hostLifecycle = opts.hostLifecycle;
    this.supervisorRun = opts.supervisorRun;
    this.reachabilityProbe = opts.reachabilityProbe;
    this.desktopLockWaitMs = opts.desktopLockWaitMs;
    this.desktopLockPollIntervalMs = opts.desktopLockPollIntervalMs;
  }

  // ---- Canonical status --------------------------------------------------

  /**
   * What would stop an accepted lifecycle write from running ALONE right now,
   * sampled synchronously — or `null` when nothing would.
   *
   * `getStatus()` reads the lane too, but only after three filesystem reads,
   * so its answer is already history by the time a caller sees it. A caller
   * that must not ENQUEUE beside running lifecycle work needs the test and the
   * submission in one synchronous stretch — the lane is exclusive but it does
   * not refuse a distinct intent, it queues it, so a stale "idle" verdict
   * becomes a write that lands after whatever was running. Pair this with the
   * submission and put no `await` between them.
   *
   * TWO sources, because the FIFO lane is not the only lifecycle work: the
   * pending-login-item revision cycle runs on its own tail (see
   * `pendingRevisionTail` above) and its bootout/re-register restarts the host
   * exactly like a lane job would. An admission check that read only the lane
   * would accept an install or restart during that cycle, serialize it behind
   * the refresh on the desktop lock, and deliver a second lifecycle change
   * after a refusal was promised. This getter is the ONLY admission surface —
   * the lane is deliberately not exposed on its own, so a future `*IfIdle`
   * handler cannot reach for the narrower fact.
   *
   * The lane arm reports the RUNNING intent, and `mutationStatus` is set when
   * a job begins rather than when it is enqueued — which is nevertheless
   * sufficient for every caller here, because the gap is not observable from
   * one. A job queued behind another is queued behind a job that has already
   * set the field; the only window where something is enqueued and this reads
   * `null` is between one job's `finally` and the next job's first line, and
   * those are adjacent microtasks in a single drain. No macrotask — no IPC
   * handler, no timer — can be scheduled inside it.
   */
  get lifecycleAdmissionBlock(): LifecycleAdmissionBlock | null {
    if (this.mutationStatus !== null) {
      return { kind: "mutation", lane: this.mutationStatus };
    }
    if (this.pendingRevisionCycleDisruptive) {
      return { kind: "login-item-refresh" };
    }
    return null;
  }

  /**
   * The durable attempt's facts, for the host-DOWN window (Ticket 07 §5.2.7).
   *
   * Reading this needs no host, which is the entire point: with the host down
   * there is no `host.status` to answer, and without these facts the renderer
   * has no observation at all — so a mid-flight update renders as a blank
   * "state unknown" and the user cannot tell it from an idle machine.
   *
   * Facts only, plus ONE probed observation. This method deliberately does NOT
   * decide whether the attempt is stale or progressing: that judgement belongs
   * to the renderer's existing qualified-stale projector, and a second copy of
   * it here would drift from the one the live path uses. `liveness` is the one
   * thing the projector cannot derive from the record — a file saying
   * `restarting` proves an executor once wrote that, never that one is still
   * carrying it — so it is gathered here, where the lock is, and gathered as
   * EVIDENCE (D13).
   *
   * An unreadable or absent record both answer `null`, and the field's contract
   * says `null` means "cannot say" rather than "nothing running" — the caller
   * must not turn a failed read into a claim of idleness.
   */
  private async readLocalAttemptFacts(
    installedGeneration: string | null,
    onUnreadable: () => void,
  ): Promise<TimedRead<LocalAttemptFacts | null>> {
    // ONE clock for the whole read: the retention bound, the probe and the
    // published `livenessObservedAtMs` must describe the same instant, or the
    // renderer ages a proof against a deadline computed from a different one.
    const nowMs = Date.now();
    const read = await readUpdateAttemptRecord(this.layout.rootDir);
    if (read.kind === "unreadable") onUnreadable();
    if (read.kind !== "valid") return { value: null, expiresAtMs: null };
    const record = read.value;
    // The renderer's host-down memorial promises "a failure stays
    // discoverable until it is superseded or ages out", and the store-open
    // prune alone cannot keep the second half: pruning is handle-bound, a
    // handle exists only at a lock acquisition, and a stable host may not
    // acquire one for months. Retention is therefore also enforced at this
    // read seam — an aged-out terminal record answers `null` ("cannot say",
    // same as absent) rather than resurfacing a week-old failure as the
    // freshest available fact. The record file itself is left for the next
    // contender's prune; a facts read must not grow a write path.
    if (isTerminalRetentionExpired(record, nowMs)) {
      return { value: null, expiresAtMs: null };
    }

    // Parked and terminal records are not probed at all. `deriveAttemptLiveness`
    // resolves both without consulting a holder — a park is DEFINED by the
    // absence of one — so a probe cannot change the answer, and neither maps to
    // `live` under any evidence. Skipping it keeps the steady state (no
    // attempt, or a terminal one) at zero probes per poll.
    if (record.execution !== "active") {
      return {
        value: localAttemptFacts(record, "unknown", null, installedGeneration),
        expiresAtMs: attemptFactsExpiryMs(record, false, nowMs),
      };
    }

    const holder = await probeAttemptHolder({
      hostHomeDir: this.layout.rootDir,
      nowMs,
      cacheTtlMs: LOCAL_ATTEMPT_HOLDER_CACHE_TTL_MS,
    });

    // ---- Join the record to the lock -------------------------------------
    //
    // The record and the lock are two files read at two different instants,
    // and the window between them is exactly when a finishing executor is
    // busiest: it writes its terminal record and THEN releases the lock, and a
    // continuing one advances the record while holding it. Pair the pre-probe
    // record with the post-probe lock state and the evidence describes two
    // different worlds.
    //
    // This is the host observer's own rule, re-implemented rather than
    // imported (`traycer-host` is not reachable from this package): re-read,
    // and require the record to have held STILL across the probe. Ordering is
    // by identity (`attemptId + generation + sequence`), never by timestamp — a
    // reader must not be able to win, or lose, a race on a clock.
    const confirmed = await readUpdateAttemptRecord(this.layout.rootDir);
    if (confirmed.kind === "unreadable") onUnreadable();
    if (confirmed.kind !== "valid") return { value: null, expiresAtMs: null };
    const fresh = confirmed.value;
    if (
      fresh.attemptId !== record.attemptId ||
      fresh.generation !== record.generation ||
      fresh.sequence !== record.sequence
    ) {
      // It moved. The re-read is the newer record, but the holder evidence was
      // gathered against the older one, so this pairing establishes nothing:
      // publish the FRESHER facts with an explicitly unknown liveness rather
      // than pairing mismatched evidence or looping. The next poll is
      // milliseconds away, and `unknown` can never hold the lifecycle gate.
      if (isTerminalRetentionExpired(fresh, nowMs)) {
        return { value: null, expiresAtMs: null };
      }
      return {
        value: localAttemptFacts(fresh, "unknown", nowMs, installedGeneration),
        expiresAtMs: attemptFactsExpiryMs(fresh, false, nowMs),
      };
    }

    const derived = deriveAttemptLiveness({
      current: read,
      holder,
      nowMs,
      stalenessMs: RECOMMENDED_ATTEMPT_STALENESS_MS,
      bootId: await currentBootId(),
    });
    // `live` is minted from the PROBE, never from the derivation's `active`
    // arm. That arm is also reached for a recent — or future-dated — record
    // whose holder is dead or absent, which is a grace period that keeps a
    // young attempt from reading as interrupted, not proof that anything is
    // running. Promoting it here would put an indeterminate bar and a
    // lifecycle gate behind a record nobody is carrying.
    const liveness: LocalAttemptLiveness =
      holder.kind === "holder-live"
        ? "live"
        : derived.kind === "interrupted"
          ? "interrupted"
          : "unknown";
    return {
      value: localAttemptFacts(record, liveness, nowMs, installedGeneration),
      expiresAtMs: attemptFactsExpiryMs(
        record,
        holder.kind === "no-holder",
        nowMs,
      ),
    };
  }

  async getStatus(): Promise<HostControllerStatus> {
    const { read, reachabilityChanged } = await this.readTimedStatusTracked();
    // Direct reads (IPC priming, menu refresh) do not update the broadcaster's
    // retry counters. Signal the coalesced broadcaster so indeterminate inputs
    // retry on the change-check schedule without waiting for a stat edge. The
    // broadcast path calls `readTimedStatus` directly, never `getStatus`, so
    // signalling here cannot recurse.
    const partial =
      read.retryStatusFilesOnChangeCheck === true ||
      read.retryAttemptFactsOnChangeCheck === true;
    if (partial || reachabilityChanged) {
      this.directRepairs += 1;
      this.notifyStatusInputsChanged();
    }
    return read.status;
  }

  /**
   * `getStatus`, plus the instant the clock alone would change it, so the
   * status broadcast can re-read at that instant instead of polling for it.
   */
  async readTimedStatus(): Promise<TimedHostControllerStatus> {
    return (await this.readTimedStatusTracked()).read;
  }

  private async readTimedStatusTracked(): Promise<{
    readonly read: TimedHostControllerStatus;
    readonly reachabilityChanged: boolean;
  }> {
    const directRepairs = this.directRepairs;
    // A missing input is normal. An I/O failure can give the same null
    // projection, but a later stat need not show that the file is readable
    // again. Keep that distinction local to this read, outside the IPC status.
    let installIndeterminate = false;
    let stagedIndeterminate = false;
    let deferralIndeterminate = false;
    let reachabilityIndeterminate = false;
    let retryAttemptFactsOnChangeCheck = false;
    const isMissingFileError = (error: unknown): boolean =>
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT";
    const noteInstallError = (error: unknown): void => {
      if (!isMissingFileError(error)) installIndeterminate = true;
    };
    const noteStagedError = (error: unknown): void => {
      if (!isMissingFileError(error)) stagedIndeterminate = true;
    };
    const noteDeferralError = (error: unknown): void => {
      if (!isMissingFileError(error)) deferralIndeterminate = true;
    };
    const noteReachabilityIndeterminate = (): void => {
      reachabilityIndeterminate = true;
    };
    const noteAttemptUnreadable = (): void => {
      retryAttemptFactsOnChangeCheck = true;
    };

    // The reads are independent and awaited together. At launch this status
    // decides the first host start while main is busy loading the window, so
    // every separate await there costs a turn behind that work.
    const installedWithGenerationRead = readDesktopHostInstallRecord(
      this.layout,
      noteInstallError,
    ).then((record) => ({
      record,
      generation:
        record === null ? null : attestedInstallGenerationFromDisk(record),
    }));
    const [
      { record: installed, generation: installedGeneration },
      staged,
      { runningRuntimeVersion, hostEndpoint },
      localAttempt,
      removed,
    ] = await Promise.all([
      installedWithGenerationRead,
      readDesktopHostStagedRecord(this.layout, noteStagedError),
      // A reachable host answers whatever the last ensure failed on: cleared
      // when the probe answers, so a failure recorded after it stays.
      readRunningHostEvidence(
        this.layout,
        this.reachabilityProbe,
        noteReachabilityIndeterminate,
        // With no lifecycle tracking a host (the `none` policy) this read is
        // the only evidence of where one is, so a silent endpoint's identity
        // is read too, for the status broadcast to ask that endpoint again.
        appliedLocalHostCapability() === "none",
      ).then(({ reachable, endpoint }) => {
        const version = reachable?.version ?? null;
        if (version !== null) this.observeRunningHostVersion(version);
        return { runningRuntimeVersion: version, hostEndpoint: endpoint };
      }),
      installedWithGenerationRead.then(({ generation }) =>
        this.readLocalAttemptFacts(generation, noteAttemptUnreadable),
      ),
      isHostRemovedByUser(),
    ]);
    const installedVersion = installed?.version ?? null;
    const installedRuntimeVersion = installed?.runtimeVersion ?? null;
    const updateReady = deriveUpdateReady(
      installedVersion,
      staged?.version ?? null,
    );
    // An unreadable install record makes `updateReady` false for this read
    // only; the latch still belongs to the stage on disk, so read it anyway
    // and let the broadcaster decide whether the retained readiness holds.
    const updateDeferral: TimedRead<HostUpdateDeferral | null> =
      (updateReady || installIndeterminate) && staged !== null
        ? await this.readUpdateDeferral(staged.stageId, noteDeferralError)
        : { value: null, expiresAtMs: null };
    // A new host can take over before the next update retry. Its normal
    // host.status RPC owns the dialog as soon as it is compatible again.
    let olderHostUpdate = this.olderHostUpdate.current;
    if (
      olderHostUpdate?.kind === "host-busy" &&
      runningRuntimeVersion !== null
    ) {
      if (!isHostVersionBelow(runningRuntimeVersion, MINIMUM_HOST_VERSION)) {
        olderHostUpdate = null;
      } else if (hostEndpoint !== null) {
        // This read is for display only. An update can finish while we wait.
        const activity = await readOlderHostActivity(hostEndpoint);
        const current = this.olderHostUpdate.current;
        olderHostUpdate =
          current === olderHostUpdate && activity !== null
            ? { ...olderHostUpdate, activity }
            : current;
      }
    }
    const status: HostControllerStatus = {
      localAttempt: localAttempt.value,
      download: this.downloadStatus,
      mutation: this.checkingLaunchPermission ? null : this.mutationStatus,
      installedVersion,
      latestVersion: this.latestVersionCache,
      stagedVersion: staged?.version ?? null,
      installedRuntimeVersion,
      runningRuntimeVersion,
      updateReady,
      activation: deriveActivationState(
        installedRuntimeVersion,
        runningRuntimeVersion,
      ),
      reachable: runningRuntimeVersion !== null,
      removedByUser: removed,
      checkedAt: new Date().toISOString(),
      lastEnsureFailure:
        this.lastEnsureFailure ??
        (this.windowsReopenTarget === null
          ? null
          : WINDOWS_HOST_REOPEN_REQUIRED),
      updateDeferral: updateDeferral.value,
      olderHostUpdate,
    };
    const retryStatusFilesOnChangeCheck =
      installIndeterminate ||
      stagedIndeterminate ||
      deferralIndeterminate ||
      reachabilityIndeterminate;
    const previousReachable = this.lastReadReachable;
    this.lastReadReachable = status.reachable;
    const stagedStageId = staged?.stageId ?? null;
    const read: TimedHostControllerStatus = {
      status,
      ...(retryStatusFilesOnChangeCheck
        ? {
            indeterminateStatusFiles: {
              install: installIndeterminate,
              staged: stagedIndeterminate,
              updateDeferral: deferralIndeterminate,
              reachability: reachabilityIndeterminate,
            },
          }
        : {}),
      retryStatusFilesOnChangeCheck,
      retryAttemptFactsOnChangeCheck,
      localAttemptExpiresAtMs: localAttempt.expiresAtMs,
      installedGeneration,
      stagedStageId,
      updateDeferralBasis:
        updateDeferral.value !== null &&
        stagedStageId !== null &&
        updateDeferral.expiresAtMs !== null
          ? {
              stageId: stagedStageId,
              expiresAtMs: updateDeferral.expiresAtMs,
            }
          : null,
      directRepairs,
      hostEndpoint,
      expiresAtMs: earliestExpiry(
        // Refresh all open windows together, including after a failed read.
        olderHostUpdate?.kind === "host-busy" ? Date.now() + 5_000 : null,
        localAttempt.expiresAtMs,
        updateDeferral.expiresAtMs,
      ),
    };
    return {
      read,
      reachabilityChanged:
        previousReachable !== null && previousReachable !== status.reachable,
    };
  }

  /**
   * The files `getStatus` reads, plus the attempt lock its holder probe
   * reads. A change to any of them can change the status; nothing else on
   * disk can. `pid.json` stands for the running host the reachability read
   * names.
   */
  statusInputFiles(): readonly string[] {
    return [
      this.layout.installRecordFile,
      this.layout.stagedRecordFile,
      updateAttemptRecordPath(this.layout.rootDir),
      updateAttemptLockPath(this.layout.rootDir),
      hostUpdateParkLatchPath(this.layout),
      this.layout.pidMetadataFile,
    ];
  }

  /**
   * `HostControllerStatus.updateDeferral` for the stage on disk: the notice
   * for why the launch apply parked while its latch stands for exactly this
   * stage (see `host-update-park-latch.ts`), else `null`. A read, never a
   * spawn - the row renders from what the last refused launch apply recorded.
   */
  private async readUpdateDeferral(
    stageId: string | null,
    onReadError: (error: unknown) => void,
  ): Promise<TimedRead<HostUpdateDeferral | null>> {
    const record = await readHostUpdateParkLatch(this.layout, onReadError);
    const fingerprint =
      stageId === null ? null : encodeStageFingerprint(stageId);
    const nowMs = Date.now();
    // A clock correction may put this stage's latch ahead of us. It has
    // no effect yet, but the clock alone can make it stand again.
    if (
      record !== null &&
      record.stageFingerprint === fingerprint &&
      record.latchedAtMs > nowMs
    ) {
      return { value: null, expiresAtMs: record.latchedAtMs };
    }
    const latch = standingHostUpdateParkLatch(record, fingerprint, nowMs);
    return latch === null
      ? { value: null, expiresAtMs: null }
      : {
          value: parkedUpdateNotice(latch.reason),
          expiresAtMs: latch.latchedAtMs + HOST_UPDATE_PARK_LATCH_TTL_MS,
        };
  }

  // ---- Mutation lane primitives -------------------------------------------
  //
  // Exclusive FIFO, wait-never-reject: `mutationTail` is a promise chain
  // that is NEVER allowed to carry a rejection forward (every job's errors
  // are caught and turned into a `MutationOutcome` before the tail
  // advances), so a submission behind a failed one is never starved. This
  // is also what makes `convergeReady` mid-mutation "drain then re-check"
  // - it's just another item submitted to the same queue.
  //
  // Coalescing (fixup A5, Tech Plan D3 "explicit coalescing keys, per-intent
  // results"): `inFlightMutations` maps a coalescing key to the still-
  // unsettled job's promise. A submission whose key already has an entry
  // JOINS that job instead of enqueueing a duplicate - the entry is removed
  // the instant the job settles (in `finally`, synchronously within that
  // job's own continuation, so there is no window for a third submission to
  // race the deletion), so a LATER, non-overlapping call with the same key
  // still runs fresh rather than replaying a stale result. Every call site
  // below derives its key from the intent's OWN distinguishing parameters
  // (e.g. `force`, `pin`) - two background `respawn()`s always coalesce; two
  // `installVersion` calls only coalesce when the pin AND force both match;
  // guarded intents additionally key on the intent kind and target host
  // (`reprovisionCoalesceKeySuffix`), so a user repair never joins a
  // background job and inherits its skipped guard.

  private readonly inFlightMutations = new Map<
    string,
    Promise<MutationOutcome<unknown> | AbandonedByGuard | StopHostOutcome>
  >();

  // Apply and activation both run asynchronous eligibility/download-lane
  // preflight before they enter `enqueueMutation`. Coalesce that whole
  // intent too, so identical callers cannot duplicate registry probes or
  // automatic download submissions and only join at the mutation body.
  private readonly inFlightIntentPreflights = new Map<
    string,
    Promise<MutationOutcome<unknown>>
  >();

  private coalesceIntent<T>(
    coalesceKey: string,
    fn: () => Promise<MutationOutcome<T>>,
  ): Promise<MutationOutcome<T>> {
    const existing = this.inFlightIntentPreflights.get(coalesceKey);
    if (existing !== undefined) {
      return existing as Promise<MutationOutcome<T>>;
    }
    const job = fn().finally(() => {
      this.inFlightIntentPreflights.delete(coalesceKey);
    });
    this.inFlightIntentPreflights.set(
      coalesceKey,
      job as Promise<MutationOutcome<unknown>>,
    );
    return job;
  }

  /**
   * A lane job that cannot start a host. Every start goes through
   * `enqueueHostStart` instead, which the kind's type enforces.
   */
  private enqueueMutation<
    R extends MutationOutcome<unknown> | AbandonedByGuard | StopHostOutcome,
  >(
    kind: Exclude<MutationKind, HostStartMutationKind>,
    coalesceKey: string,
    fn: () => Promise<R>,
  ): Promise<
    | R
    | {
        readonly kind: "failed";
        readonly message: string;
        readonly errorCode: string | null;
      }
  > {
    return this.enqueueLaneJob(kind, coalesceKey, false, fn);
  }

  /**
   * The one way a host start reaches the lane. Refused while the host
   * lifecycle suspends host starts (`quiesce` / `holdAutomaticIntents`) - at
   * submission, and again at the head of the lane, so a start queued before
   * the suspension began does not run after it. Every start, a person's
   * included: a Restart clicked after an in-session `→ none`, or while
   * its stop runs, would otherwise bring back a host this machine no longer
   * manages.
   *
   * Refused too, at the head of the lane, while the live supervisor is a
   * person's `traycer host start` (`overTerminalRun: "defer"`): this app
   * never starts, restarts, replaces or kills that host. The record is
   * identity-checked and needs no answer from the host's endpoint, which a
   * saturated terminal host does not give - the CLI's own refusal waits for
   * one, so without this a start went ahead over it and the lane waited for
   * a replacement that could never come. `"body-decides"` is the ensure's:
   * it adopts that host when it answers (`ensureOverTerminalRun`).
   */
  private enqueueHostStart<
    R extends MutationOutcome<unknown> | AbandonedByGuard,
  >(
    intent: HostStartMutationKind | "launch-apply",
    coalesceKey: string,
    overTerminalRun: "defer" | "body-decides",
    fn: () => Promise<R>,
  ): Promise<
    | R
    | HostStartSuspended
    | {
        readonly kind: "failed";
        readonly message: string;
        readonly errorCode: string | null;
      }
  > {
    const kind = intent === "launch-apply" ? "apply" : intent;
    if (this.automaticIntentsSuspended) {
      return Promise.resolve(this.hostStartSuspendedOutcome(kind));
    }
    return this.enqueueLaneJob<R | HostStartSuspended>(
      kind,
      coalesceKey,
      intent === "launch-apply",
      async () => {
        if (this.automaticIntentsSuspended) {
          return this.hostStartSuspendedOutcome(kind);
        }
        if (overTerminalRun === "defer" && (await this.isTerminalHostRun())) {
          return this.hostStartOverTerminalRunOutcome(kind);
        }
        if (intent === "apply" && (await isHostRemovedByUser()))
          await this.clearRemoval();
        return fn();
      },
    );
  }

  // Generic over the RESULT union, not the ok-value: an intent-taking
  // mutation resolves `GuardedMutationOutcome` (its lane head can abandon),
  // everything else plain `MutationOutcome`, and both flow through this one
  // lane. Whatever the job settles with is what EVERY coalesced waiter
  // receives - which is why a guard refusal must be an outcome arm rather
  // than per-caller state (see `AbandonedByGuard`).
  private enqueueLaneJob<
    R extends MutationOutcome<unknown> | AbandonedByGuard | StopHostOutcome,
  >(
    kind: MutationKind,
    coalesceKey: string,
    checkLaunchPermission: boolean,
    fn: () => Promise<R>,
  ): Promise<
    | R
    | {
        readonly kind: "failed";
        readonly message: string;
        readonly errorCode: string | null;
      }
  > {
    const existing = this.inFlightMutations.get(coalesceKey);
    if (existing !== undefined) {
      return existing as Promise<
        | R
        | {
            readonly kind: "failed";
            readonly message: string;
            readonly errorCode: string | null;
          }
      >;
    }
    const job = this.mutationTail.then(
      async (): Promise<
        | R
        | {
            readonly kind: "failed";
            readonly message: string;
            readonly errorCode: string | null;
          }
      > => {
        this.mutationEpoch += 1;
        this.mutationStatus = {
          kind,
          progress: null,
          startedAt: new Date().toISOString(),
        };
        this.checkingLaunchPermission = checkLaunchPermission;
        if (!checkLaunchPermission) this.publishMutationStatus();
        const jobStartedMs = performance.now();
        log.info("[host-controller] job started", {
          kind,
          msSinceStart: Math.round(jobStartedMs),
        });
        try {
          return await fn();
        } catch (err) {
          log.warn("[host-controller] mutation intent threw", { kind, err });
          const errorCode = err instanceof TraycerCliError ? err.code : null;
          return {
            kind: "failed",
            message: hostUpdateFailureMessage(errorCode, describeError(err)),
            errorCode,
          };
        } finally {
          log.info("[host-controller] job ended", {
            kind,
            ms: Math.round(performance.now() - jobStartedMs),
          });
          this.mutationEpoch += 1;
          this.mutationStatus = null;
          if (!this.checkingLaunchPermission) this.publishMutationStatus();
          this.checkingLaunchPermission = false;
          this.inFlightMutations.delete(coalesceKey);
          if (this.stageLatestPending) {
            this.stageLatestPending = false;
            void this.stageLatest();
          }
        }
      },
    );
    this.inFlightMutations.set(coalesceKey, job);
    this.mutationTail = job.then(
      () => undefined,
      () => undefined,
    );
    return job;
  }

  private setMutationProgress(progress: MutationProgress): void {
    if (this.mutationStatus === null) return;
    // Registry heartbeats retain a prior heading and show the retry message.
    // Carry omitted counts within a stage to avoid flicker. Reset them on stage
    // changes so extraction never inherits a full download bar. Revisit if
    // NDJSON progress can ever omit the stage.
    const prior = this.mutationStatus.progress;
    const isLiveness = isRegistryLivenessStage(progress.stage);
    const withinStage =
      prior !== null && (isLiveness || progress.stage === prior.stage);
    const merged: MutationProgress = !withinStage
      ? progress
      : {
          stage: isLiveness ? prior.stage : progress.stage,
          percent: progress.percent ?? prior.percent,
          bytes: progress.bytes ?? prior.bytes,
          totalBytes: progress.totalBytes ?? prior.totalBytes,
          message: progress.message,
          workUnits: progress.workUnits ?? prior.workUnits,
        };
    this.mutationStatus = { ...this.mutationStatus, progress: merged };
    this.publishMutationStatus();
    for (const listener of this.progressListeners) {
      try {
        listener(merged);
      } catch (err) {
        log.warn("[host-controller] mutation progress listener threw", {
          err: describeError(err),
        });
      }
    }
  }

  private progressListeners = new Set<(progress: MutationProgress) => void>();
  private mutationStatusListeners = new Set<
    (status: MutationLaneStatus | null) => void
  >();

  private publishMutationStatus(): void {
    for (const listener of this.mutationStatusListeners) {
      try {
        listener(this.mutationStatus);
      } catch (err) {
        log.warn("[host-controller] mutation status listener threw", {
          err: describeError(err),
        });
      }
    }
  }

  onMutationProgress(
    listener: (progress: MutationProgress) => void,
  ): () => void {
    this.progressListeners.add(listener);
    return () => {
      this.progressListeners.delete(listener);
    };
  }

  onMutationStatus(
    listener: (status: MutationLaneStatus | null) => void,
  ): () => void {
    this.mutationStatusListeners.add(listener);
    return () => {
      this.mutationStatusListeners.delete(listener);
    };
  }

  // Status inputs that change in this process outside the mutation lane,
  // where no mutation push follows them: the registry's latest version, a
  // download starting or settling, the ensure failure a reachable host
  // clears, and the removed-by-user sentinel (process-wide, so subscribed
  // from its own module rather than from each writer).
  private statusInputListeners = new Set<() => void>();

  private notifyStatusInputsChanged(): void {
    for (const listener of this.statusInputListeners) {
      try {
        listener();
      } catch (err) {
        log.warn("[host-controller] status input listener threw", {
          err: describeError(err),
        });
      }
    }
  }

  onStatusInputsChanged(listener: () => void): () => void {
    this.statusInputListeners.add(listener);
    const offRemoval = onHostRemovalStateChanged(listener);
    return () => {
      this.statusInputListeners.delete(listener);
      offRemoval();
    };
  }

  // ---- Shared CLI invocation helpers --------------------------------------

  private streamBundled<T>(args: readonly string[]): Promise<T> {
    return this.streamResolved<T>(args, null);
  }

  private async streamResolved<T>(
    args: readonly string[],
    invocation: TraycerCliInvocation | null,
  ): Promise<T> {
    // Progress ownership is captured at spawn. Not every caller is inside
    // the mutation lane: `applyPendingLoginItemRevisionIfIdle` (driven by
    // the pending-revision monitor, deliberately not enqueued) reaches the
    // `host service install --takeover` call, and a mutation that starts
    // while that child is still emitting must not inherit its progress -
    // the renderer would show a foreign operation's stage/message under the
    // active mutation's heading. The epoch also stops a lane call's late
    // events once its own mutation has ended.
    const spawnEpoch = this.mutationEpoch;
    const spawnedInLane = this.mutationStatus !== null;
    const result = await streamBundledTraycerCliJson<T>({
      // The ONE place `--lifecycle-origin desktop` is added, and only to the
      // start-capable commands the CLI registers it on (see
      // `withDesktopLifecycleOrigin`): every lane call reaches the CLI here or
      // through `runBundled` below.
      args: withDesktopLifecycleOrigin(args),
      invocation,
      env:
        args[1] === "activation-handoff" ||
        (args[1] === "service" &&
          args[2] === "install" &&
          args.includes("--only-if-host-down")) ||
        (args[1] === "apply" &&
          (args.includes("--no-service") || process.platform === "darwin") &&
          args.includes("--desktop-staged-target"))
          ? { [DESKTOP_HOST_REMOVAL_STATE_PATH_ENV]: hostRemovalStatePath() }
          : null,
      idleTimeoutMs: CLI_STREAM_IDLE_TIMEOUT_MS,
      // Every mutation-lane call goes through here - none of them are
      // cancellable (only the download lane's `runDownloadLane`, below, has
      // an `AbortController`).
      signal: null,
      onEvent: (event) => {
        if (
          event.type === "progress" &&
          spawnedInLane &&
          this.mutationEpoch === spawnEpoch
        ) {
          if (
            event.stage === "removal-started" &&
            (this.mutationStatus?.kind === "removeTraycer" ||
              this.mutationStatus?.kind === "uninstallHost")
          )
            this.removalStarted = true;
          this.setMutationProgress(progressFromNdjson(event));
        }
      },
    });
    return result.data;
  }

  private async runBundled<T>(args: readonly string[]): Promise<T> {
    return runBundledTraycerCliJson<T>(withDesktopLifecycleOrigin(args));
  }

  private async streamBundledWithPrivateOption(
    args: readonly string[],
    option: readonly [flag: string, ...values: string[]] | null,
    launch: LaunchApply | null,
  ): Promise<unknown> {
    const dispatch = async (command: readonly string[]) => {
      if (launch === null) return this.streamBundled<unknown>(command);
      // Discovery may wait on disk. Sample permission afterwards, including
      // on a compatibility retry. No further discovery before spawn.
      const invocation = await resolveBundledTraycerCliInvocation();
      const generation =
        launch.installed === null
          ? null
          : attestedInstallGenerationFromDisk(launch.installed);
      let applyCommand = command;
      if (!(await this.mayUpdateAutomatically(generation))) {
        // No automatic authority. Only the matching parked request may run,
        // and the CLI must still see it under both locks before applying.
        const read =
          generation !== null &&
          command.includes("--no-service") &&
          command.includes("--desktop-staged-target")
            ? await readUpdateAttemptRecord(this.layout.rootDir)
            : null;
        if (
          read?.kind === "valid" &&
          read.value.phase === "waiting-for-work" &&
          read.value.trigger === "manual" &&
          read.value.continuation === "resume-apply" &&
          read.value.targetVersion === launch.stage.version &&
          read.value.claim?.stageFingerprint === launch.stage.fingerprint &&
          read.value.claim.installGeneration === generation
        ) {
          applyCommand = [
            ...command,
            "--resume-manual-attempt",
            read.value.attemptId,
          ];
        } else
          return {
            outcome: "no-op",
            installedVersion: launch.installed?.version ?? null,
          };
      }
      if (this.checkingLaunchPermission) {
        this.checkingLaunchPermission = false;
        this.publishMutationStatus();
      }
      return this.streamResolved<unknown>(applyCommand, invocation);
    };
    if (option === null) return dispatch(args);
    try {
      return await dispatch([...args, ...option]);
    } catch (err) {
      if (
        err instanceof TraycerCliError &&
        isPlainObject(err.details) &&
        err.details.commanderCode === "commander.unknownOption" &&
        err.message.includes(option[0])
      ) {
        return dispatch(args);
      }
      throw err;
    }
  }

  // ---- Lock-contention terminal contract ----------------------------------
  //
  // Both `withCliLock` (CLI-side, thrown as `E_CLI_LOCK_BUSY` after its own
  // internal 30s poll) and `withDesktopCliLock` (desktop-side, resolving
  // `busy` after its own `DESKTOP_LOCK_WAIT_MS` poll) already perform the
  // Tech Plan's "bounded retry" internally - the poll loop inside a single
  // acquisition IS the bound. The controller does not re-wrap that in a
  // second retry loop; it just classifies the terminal signal once.

  private lockBusyOutcome<T>(): MutationOutcome<T> {
    // A held lock means another actor is mid-lifecycle-work; NOTHING ran, so
    // nothing was learned about the host. `deferred` for every mutation,
    // including convergeReady. The authority paces deferred requests. Treating
    // contention as failure would trigger a 30s dead-lease cooldown even when
    // launch reconcile holds the lock on a healthy machine.
    return { kind: "deferred", message: LOCK_BUSY_MESSAGE };
  }

  /**
   * Preserve contender evidence at the desktop boundary. Only an actual
   * attempt/CLI holder is ordinary bounded contention; durable-record faults
   * and a lost capability are actionable, and a live attempt is a distinct
   * refusal rather than an anonymous desktop-lock wait.
   */
  private desktopContenderRefusal<T>(
    outcome: Exclude<
      DesktopUpdateContenderOutcome<unknown>,
      { kind: "acquired" }
    >,
  ): MutationOutcome<T> {
    switch (outcome.kind) {
      case "busy":
        return this.lockBusyOutcome();
      case "nonterminal-attempt":
        return this.activeUpdateAttemptOutcome<T>(outcome.record);
      case "record-fail-closed":
        return {
          kind: "failed",
          message: `Host update state (${outcome.record.kind}) cannot be verified. Run host doctor before retrying.`,
          errorCode: null,
        };
      case "capability-not-live":
        return {
          kind: "failed",
          message: `Host update coordination was lost (${outcome.verdict}); retry the operation.`,
          errorCode: null,
        };
    }
  }

  private hostBusyOutcome<T>(
    continuation: BusyContinuation,
  ): MutationOutcome<T> {
    return {
      kind: "busy",
      continuation,
      message:
        continuation === "retry-with-force"
          ? "The host has work in progress; refusing to restart it and lose that work."
          : "The update was installed, but the host has work in progress; restart it to finish.",
    };
  }

  // Force cannot override another update. Its phase is enough for the UI.
  private activeUpdateAttemptOutcome<T>(details: unknown): MutationOutcome<T> {
    return { kind: "deferred", message: updateAttemptNotice(details) };
  }

  // ---- Platform helpers ----------------------------------------------------

  private async isPackagedMacOwned(): Promise<boolean> {
    return hostManagesHostLoginItem();
  }

  // Dev environment needs the staged wrapper / self-invocation flag so
  // service (re)register resolves without a per-run dev manifest (Ticket
  // f0ae4530) - `make dev-desktop` stages a CLI wrapper the packaged CLI
  // can't self-resolve otherwise. Production returns `[]`; this never
  // widens prod's `host service install` argv.
  private devServiceInstallExtras(): readonly string[] {
    return this.environment === "dev" ? ["--allow-self-invocation"] : [];
  }

  /**
   * Consulted by the pending-login-item-revision monitor to stop ticking
   * once a refresh cycle has run and terminally failed to land `enabled`,
   * or the login item pre-flighted as `requires-approval` - see
   * `applyPendingLoginItemRevisionIfIdle`'s doc comment for why retrying
   * either case is pointless churn rather than eventual progress.
   */
  isPendingRevisionRefreshQuarantined(): boolean {
    return this.pendingRevisionRefreshQuarantined;
  }

  // ---- stamp-runtime CAS backfill -----------------------------------------
  //
  // Stamping immediacy (Tech Plan, "Unknown runtime identity"): any
  // controller-driven mutation that itself starts/cycles the service
  // stamps immediately after ITS OWN readiness observation. `prePid` is the
  // pid observed running before this cycle (or null) so `waitForHostReady`
  // skips a stale snapshot from the process being replaced.

  private async confirmActivationReadiness(
    prePid: number | null,
    expectedRuntimeVersion: string | null,
  ): Promise<Extract<HostReadinessResult, { readonly ready: true }>> {
    const readiness = await waitForHostReady(
      HOST_READY_TIMEOUT_MS,
      this.layout.pidMetadataFile,
      HOST_READY_POLL_MS,
      prePid,
    );
    if (!readiness.ready) {
      throw new HostReadinessError(
        `Traycer Host did not become reachable after activation (${readiness.reason}) - run \`traycer host doctor\` to recover.`,
      );
    }
    if (
      expectedRuntimeVersion !== null &&
      readiness.version !== expectedRuntimeVersion
    ) {
      throw new HostReadinessError(
        `Traycer Host published runtime ${readiness.version} after activation, but the committed installation expects ${expectedRuntimeVersion}. Run \`traycer host doctor\` to recover.`,
      );
    }
    return readiness;
  }

  private async stampIfNullRuntime(
    expectedInstallGeneration: string | null,
    readiness: Extract<HostReadinessResult, { readonly ready: true }>,
  ): Promise<void> {
    if (expectedInstallGeneration === null) return;
    // No try/catch here on purpose: a typed contender refusal propagates
    // unchanged so the caller can distinguish a pending update from a
    // failed activation.
    const outcome = parseStampRuntimeResult(
      await this.runBundled<unknown>([
        "host",
        "stamp-runtime",
        "--expected-install-generation",
        expectedInstallGeneration,
        "--observed-pid",
        String(readiness.pid),
        "--observed-started-at",
        readiness.startedAt,
        "--observed-runtime-version",
        readiness.version,
      ]),
    );
    if (
      outcome.outcome === "stamped" ||
      (outcome.outcome === "superseded" &&
        outcome.reason === "runtime-already-stamped")
    ) {
      log.info("[host-controller] stamp-runtime completed", {
        outcome: outcome.outcome,
        reason: outcome.reason,
      });
      return;
    }
    if (outcome.outcome === "superseded") {
      const status = await this.getStatus();
      throw new Error(
        `The host installation changed while activation was being confirmed (current activation: ${status.activation}). Retry to converge the current installation.`,
      );
    }
    throw new Error(
      "Traycer Host activation could not be confirmed - run `traycer host doctor` to recover.",
    );
  }

  // Keep the post-cycle invariant in one place. A service command returning
  // successfully only means the manager accepted the request; it does not
  // prove the host bound its endpoint. Every branch that starts or cycles a
  // service must complete this sequence before reporting success.
  private async completeServiceStart(
    prePid: number | null,
    expectedInstallGeneration: string | null,
    expectedRuntimeVersion: string | null,
    allowParkedStampRefusal: boolean,
  ): Promise<void> {
    const readiness = await this.confirmActivationReadiness(
      prePid,
      expectedRuntimeVersion,
    );
    try {
      await this.stampIfNullRuntime(expectedInstallGeneration, readiness);
    } catch (err) {
      if (
        !allowParkedStampRefusal ||
        !(err instanceof TraycerCliError) ||
        err.code !== HOST_UPDATE_ATTEMPT_ACTIVE_CODE ||
        !isPlainObject(err.details) ||
        (err.details.phase !== "waiting-for-work" &&
          err.details.phase !== "waiting-to-activate")
      )
        throw err;
      const installed = await readDesktopHostInstallRecord(this.layout, null);
      if (
        installed === null ||
        attestedInstallGenerationFromDisk(installed) !==
          expectedInstallGeneration
      )
        throw err;
    }
    if (!(await this.publishReachableHostSnapshot())) {
      throw new HostReadinessError(
        "Traycer Host became unavailable while activation was being published - run `traycer host doctor` to recover.",
      );
    }
  }

  // The registration results that mean SMAppService has
  // definitively failed to register the LaunchAgent (as opposed to
  // `requires-approval`, which means it IS registered and only needs the
  // user's own toggle) - the CLI's raw-LaunchAgent takeover can recover from
  // exactly these. Single source of truth for every post-cycle call site
  // below, so a future `HostLoginItemStatus` member can't drift between them.
  // The PARKED path uses the narrower `readParkedRegistrationTakeover`
  // instead (no bootout happened, so `not-registered` is not admitted); a new
  // member has to be placed in both, and that predicate's doc says how.
  private isCliTakeoverRecoverableStatus(
    status: RegisterHostLoginItemResult,
  ): status is FailedRegistration {
    return (
      status === "enabled-without-job" ||
      status === "not-registered" ||
      status === "not-found" ||
      status === "not-supported"
    );
  }

  // Last-rung recovery for a macOS register cycle whose SMAppService calls
  // failed or left no job after bootout, or for a cycle that parked
  // with no host and no way to register through SMAppService. A BTM
  // record tied to a previous build can leave SMAppService reporting not-found
  // for a correct plist for the process lifetime, so retrying cannot recover.
  //
  // The CLI's raw LaunchAgent (`host service install --takeover`) does not
  // go through SMAppService/BTM at all: takeover cooperatively stops a
  // still-loaded agent first (aborting on live busy work, proceeding when
  // it is unreachable), is a no-op when the agent is already gone (this
  // path's common case - the failed cycle booted it out), and the desktop
  // re-retires the CLI registration on its next healthy SMAppService
  // cycle - so the fallback is temporary by construction.
  //
  // Must be called OUTSIDE `withDesktopCliLock` sections: the spawned CLI
  // re-acquires that same lock (lock rule 3: CLI-locked and desktop-locked
  // sections are sequenced, not nested).
  private async recoverRegistrationViaCliTakeover(args: {
    readonly failedStatus: FailedRegistration;
    readonly prePid: number | null;
    readonly expectedRuntimeVersion: string | null;
    readonly allowParkedRegistration?: true;
    /**
     * Adoption proof for this child, or empty.
     *
     * Empty on the LEGACY paths, and that is correct there: they call this
     * after `withDesktopUpdateContender` has already released, so the child
     * contends for the attempt lock normally and wins it.
     *
     * Non-empty on the F3 continuation, which is still INSIDE its executor
     * segment - there the child would contend against its own parent and
     * self-deadlock, which is the whole reason the adoption producer exists.
     */
    readonly adoptionArgs: readonly string[];
    /**
     * The CLI rechecks the confirmed process or the required empty slot under
     * its own lock before a takeover can boot out a registration.
     */
    readonly target:
      | MacActivationTarget
      | {
          readonly kind: "enable-fallback";
          readonly expectedInstallGeneration: string;
        };
  }): Promise<
    | { readonly recovered: true; readonly version: string | null }
    | {
        readonly recovered: false;
        // Only a workload busy outcome can offer Force.
        readonly outcome: MutationOutcome<never>;
      }
  > {
    // SMAppService is unusable for the rest of this session - quarantine the
    // pending-revision refresh so it cannot boot the fallback host out for a
    // plist revision it has just proven it cannot land. The on-disk marker
    // deliberately survives for the next launch's fresh session.
    this.pendingRevisionRefreshQuarantined = true;
    log.warn(
      "[host-controller] SMAppService registration failed - falling back to the CLI-owned LaunchAgent",
      { status: args.failedStatus },
    );
    const { target } = args;
    const confirmedStart =
      target !== null &&
      target !== "down" &&
      "expectedInstallGeneration" in target;
    const enableFallback = confirmedStart && target.kind === "enable-fallback";
    const downOnly = target === "down" || confirmedStart;
    const installed = await readDesktopHostInstallRecord(this.layout, null);
    if (
      confirmedStart &&
      (installed === null ||
        attestedInstallGenerationFromDisk(installed) !==
          target.expectedInstallGeneration ||
        (enableFallback &&
          (this.failedTakeover?.disabled !== true ||
            this.failedTakeover.generation !==
              target.expectedInstallGeneration)) ||
        (await isHostRemovedByUser()))
    ) {
      return { recovered: false, outcome: START_REFUSED };
    }
    // A failed setter can report "not-registered" even when approval is
    // unreadable. Require fresh evidence for both labels before any takeover.
    const current = readHostStartLoginItemStatus();
    if (current === null) return { recovered: false, outcome: START_REFUSED };
    if (current === "requires-approval") {
      return {
        recovered: false,
        outcome: {
          kind: "failed",
          errorCode: HOST_LOGIN_ITEM_APPROVAL_REQUIRED.code,
          message: HOST_LOGIN_ITEM_APPROVAL_REQUIRED.message,
        },
      };
    }
    if (enableFallback) this.failedTakeover = null;
    this.fallbackReports.takeoverStarted();
    let raw: unknown;
    try {
      // Streaming, not the flat-45s JSON wrapper: `host service install` now
      // runs the post-registration credential provisioning probe (up to 30s
      // waiting for the host), which stacked on the CLI's 30s lock wait can
      // exceed any flat bound - and a SIGKILL there reports a registration
      // that already succeeded as failed. The idle timeout is re-armed by the
      // command's own progress NDJSON (`register`, `host-credential`).
      raw = await this.streamBundledWithPrivateOption(
        [
          "host",
          "service",
          "install",
          "--takeover",
          ...args.adoptionArgs,
          ...(downOnly ? ["--only-if-host-down"] : restartTargetArgs(target)),
          ...(enableFallback ? ["--enable-disabled-fallback"] : []),
          ...(confirmedStart
            ? ["--expect-install-generation", target.expectedInstallGeneration]
            : []),
          ...this.devServiceInstallExtras(),
        ],
        args.allowParkedRegistration === true
          ? ["--desktop-register-over-park"]
          : null,
        null,
      );
    } catch (err) {
      this.fallbackReports.takeoverEnded();
      if (
        downOnly &&
        err instanceof TraycerCliError &&
        err.code === HOST_RESTART_TARGET_CHANGED_CODE
      ) {
        return { recovered: false, outcome: HOST_NO_LONGER_DOWN };
      }
      const outcome = this.classifyMutationSubprocessError<never>(
        err,
        "retry-with-force",
      );
      if (installed !== null && outcome.kind === "failed") {
        this.failedTakeover = {
          generation: attestedInstallGenerationFromDisk(installed),
          status: args.failedStatus,
          disabled: outcome.errorCode === "E_HOST_FALLBACK_DISABLED",
        };
      }
      // The SMAppService cycle may already have cleared the old registration
      // before the fallback CLI call refused. Preserve the previous callers'
      // snapshot-healing behavior while returning the central classifier's
      // distinct active-attempt / lock-busy / workload-busy outcome.
      await this.reloadAfterServiceCycleFailure();
      return {
        recovered: false,
        outcome: this.withTakeoverDiagnostics(outcome, args.failedStatus),
      };
    }
    this.failedTakeover = null;
    const result = parseServiceStartResult(raw);
    try {
      await this.completeServiceStart(
        args.prePid,
        result.runtimeWasNull ? result.installGeneration : null,
        result.runtimeVersion ??
          args.expectedRuntimeVersion ??
          installed?.runtimeVersion ??
          null,
        args.allowParkedRegistration === true,
      );
    } catch (err) {
      if (isUpdateContention(err)) {
        return {
          recovered: false,
          outcome: await this.failedAfterServiceCycle<never>(err),
        };
      }
      await this.reloadAfterServiceCycleFailure();
      log.warn(
        "[host-controller] host fallback registered, but the host is unconfirmed",
        {
          failedStatus: args.failedStatus,
          err: describeError(err),
        },
      );
      this.fallbackReports.hostUnconfirmed(args.failedStatus);
      return {
        recovered: false,
        outcome: {
          kind: "failed",
          message:
            "Traycer registered the background service but couldn't confirm the host started. Try again.",
          errorCode: null,
        },
      };
    } finally {
      this.fallbackReports.takeoverEnded();
    }
    this.fallbackReports.recovered(
      args.failedStatus,
      enableFallback ? "fallback-enabled-by-user" : "fallback",
    );
    const version = await readRunningRuntimeVersion(
      this.layout,
      this.reachabilityProbe,
      null,
    );
    log.info(
      "[host-controller] CLI-owned LaunchAgent fallback recovered the host",
      { status: args.failedStatus, version },
    );
    return { recovered: true, version };
  }

  // Keep the registration evidence for diagnostics. A CLI error can contain
  // raw launchctl output and privileged command suggestions.
  private withTakeoverDiagnostics<T>(
    outcome: MutationOutcome<T>,
    failedStatus: FailedRegistration,
  ): MutationOutcome<T> {
    if (outcome.kind !== "failed") return outcome;
    log.warn("[host-controller] host fallback failed", {
      failedStatus,
      code: outcome.errorCode,
    });
    this.fallbackReports.failed(failedStatus, outcome.errorCode);
    return {
      ...outcome,
      message:
        outcome.errorCode === "E_HOST_FALLBACK_DISABLED"
          ? "Traycer Host couldn't start because its alternative background service is disabled."
          : "Traycer Host couldn't start. Try again.",
    };
  }

  // Success paths which start, cycle, or otherwise claim a live host publish
  // through this one gate. A service manager acknowledgement or a readiness
  // handshake is not sufficient by itself: the renderer-facing snapshot must
  // still derive as reachable at the moment we report a live outcome.
  private async publishReachableHostSnapshot(): Promise<boolean> {
    const observedTakeover = this.failedTakeover;
    const observedFailure = this.fallbackReports.openFailure();
    this.hostLifecycle.ensureWatcherInstalled();
    const reachable =
      (await this.hostLifecycle.reloadSnapshotFromDisk()) !== null;
    if (reachable && this.failedTakeover === observedTakeover)
      this.failedTakeover = null;
    if (reachable) this.fallbackReports.hostReachable(observedFailure);
    return reachable;
  }

  private async reloadAfterServiceCycleFailure(): Promise<void> {
    try {
      await this.hostLifecycle.reloadSnapshotFromDisk();
    } catch (err) {
      // Preserve the command/readiness failure as the user-visible error.
      // A best-effort reload is only for publication of whatever state did
      // land before that primary failure.
      log.warn(
        "[host-controller] failed to reload host snapshot after service cycle failure",
        {
          err: describeError(err),
        },
      );
    }
  }

  private async failedAfterServiceCycle<T>(
    err: unknown,
  ): Promise<MutationOutcome<T>> {
    await this.reloadAfterServiceCycleFailure();
    // Completion helpers (notably stamp-runtime) run after a service cycle
    // and can race a newly admitted attempt. They all terminate here, so
    // classify the original typed CLI error before reducing it to a message.
    return this.classifyMutationSubprocessError(err, "retry-with-force");
  }

  private async installedNotConverged<T>(
    message: string,
  ): Promise<MutationOutcome<T>> {
    await this.reloadAfterServiceCycleFailure();
    return { kind: "installed-not-converged", message };
  }

  // Deferred sibling of `failedAfterServiceCycle`, for the takeover's
  // host-busy denial: the same snapshot healing applies (the cycle may
  // have cleared the renderer-facing snapshot, and a busy denial proves
  // the host is alive and publishing pid.json), but the outcome resolves
  // `deferred` so restart surfaces present "not restarted, retry later"
  // as information rather than a reportable failure.
  private async deferredAfterServiceCycle<T>(
    message: string,
  ): Promise<MutationOutcome<T>> {
    await this.reloadAfterServiceCycleFailure();
    return { kind: "deferred", message };
  }

  // ---- Shared locked macOS SMAppService activation cycle ------------------
  //
  // Used by BOTH `activateInstalled` directly and `applyStaged`'s packaged-
  // macOS branch (when the CLI has not brought up the new host) - the choreography past that point is identical:
  // re-read state under the desktop-held lock, probe busy, cycle
  // SMAppService, wait for readiness, stamp if the record was null.

  // Bounded self-repair around the activation cycle: a readiness timeout
  // after a COMPLETED register cycle retries the full cycle exactly once
  // before surfacing the gate card. The register cycle is itself the
  // repair (bootout + re-register), so the automatic second attempt is
  // precisely what the card's Retry button would ask the user to click -
  // the machine must not outsource its own retry. Bounded at one: an
  // unbounded loop would churn disruptive SMAppService cycles forever
  // while the user never learns anything is wrong. `requires-approval`
  // never auto-retries (only the user can act), and every other failure
  // class surfaces immediately - the retry covers exactly "the cycle
  // completed, the host did not come up in time".
  /**
   * The packaged-macOS activation actuator, as a CAPABILITY-CONSUMING step.
   *
   * Reuse the segment's capability. Trying to acquire its outer lock again can
   * return busy before registration even starts. No child process needs to
   * adopt the lock here.
   */
  private async runMacActivationStepWithCapability(
    capability: UpdateMutationCapability,
    force: boolean,
    postCommitContinuation: BusyContinuation,
    publishStartGrant: boolean,
    /**
     * The host process a force restart was confirmed for, or null. Checked
     * here, under the lock, for the same reason the CLI checks it under its
     * own: the caller's check came before the wait. And checked again by the
     * registration immediately before each edge that can stop a host (its
     * legacy retirement and its bootout), because a host admitted before the
     * lock can still publish between here and there.
     */
    target: RestartTargetHost | null,
    /**
     * A start that found the host down before waiting for the locks. Another
     * holder may have started the host while this caller waited.
     */
    downOnlyStart: DownOnlyMacStart | null,
    /**
     * `caller-wrote`: the forced-restart executor publishes its own restart
     * note before this step and withdraws it before it settles its record.
     */
    restartNote: "write" | "caller-wrote",
  ): Promise<LockedMacActivationStep> {
    // Re-read install/pid state after acquisition (lock rule 3) - a
    // superseding mutation may have landed while we waited.
    const record = await readDesktopHostInstallRecord(this.layout, null);
    if (record === null) {
      return {
        phase: "terminal",
        outcome: {
          kind: "failed",
          message: "No host installed.",
          errorCode: null,
        },
      };
    }
    const startRefusal =
      downOnlyStart?.kind === "manual-start"
        ? START_REFUSED
        : HOST_NO_LONGER_DOWN;
    const stillDown = async (): Promise<boolean> => {
      if (downOnlyStart?.kind === "after-swap") {
        // The CLI already waited for an unpublished child. Re-check every
        // destructive edge in case a host published while the locks changed.
        return (
          attestedInstallGenerationFromDisk(record) ===
            downOnlyStart.installGeneration &&
          !(await isHostRemovedByUser()) &&
          !(await this.publishedHostMayBeRunning())
        );
      }
      if (downOnlyStart?.kind !== "manual-start")
        return this.isInstalledHostDown();
      const current = await this.getHostStartStatus();
      return (
        current?.state === "stopped" &&
        current.installGeneration === downOnlyStart.expectedInstallGeneration &&
        current.reason !== "requires-approval"
      );
    };
    if (downOnlyStart !== null && !(await stillDown())) {
      return { phase: "terminal", outcome: startRefusal };
    }
    if (target !== null && !(await this.restartTargetIsCurrent(target))) {
      return {
        phase: "terminal",
        outcome: {
          kind: "deferred",
          message: HOST_RESTART_TARGET_CHANGED_MESSAGE,
        },
      };
    }
    if (!force) {
      const verdict = await probeHostBusyVerdict(this.layout);
      if (verdict === "busy") {
        return {
          phase: "terminal",
          outcome: this.hostBusyOutcome<{ readonly activated: boolean }>(
            postCommitContinuation,
          ),
        };
      }
    }
    const prePid = (await readRunningHostIdentity(this.layout))?.pid ?? null;
    // Mo-A (finding): a live host + `requires-approval` makes this cycle
    // both futile and destructive - `registerHostLoginItem` leads with an
    // unconditional bootout that kills the healthy host, then cannot
    // re-enable the agent (only the user can approve it in System
    // Settings). Fail fast BEFORE the bootout and leave the running host
    // untouched. Mirrors the pending-revision preflight; scoped to
    // `prePid !== null` so a cycle with nothing running still proceeds
    // (its bootout is a harmless no-op and the post-register status
    // handling below reports the approval requirement).
    if (prePid !== null && readHostLoginItemStatus() === "requires-approval") {
      return {
        phase: "terminal",
        outcome: {
          kind: "failed",
          message: HOST_LOGIN_ITEM_APPROVAL_REQUIRED.message,
          errorCode: null,
        },
      };
    }
    const expectedGeneration =
      record.runtimeVersion === null
        ? attestedInstallGenerationFromDisk(record)
        : null;
    let targetChanged = false;
    let hostNoLongerDown = false;
    const confirmTarget =
      force && target === null
        ? null
        : async (): Promise<boolean> => {
            if (
              target !== null &&
              !(await this.restartTargetIsCurrent(target))
            ) {
              targetChanged = true;
              return false;
            }
            const belowFloor =
              !force && (await this.hasPublishedBelowFloorHost());
            // Spawn admission can finish before the supervisor publishes
            // its record. Check again at each edge that can stop it.
            if (downOnlyStart !== null && !(await stillDown())) {
              hostNoLongerDown = true;
              return false;
            }
            return !belowFloor;
          };
    const register = (
      confirm: (() => Promise<boolean>) | null,
    ): Promise<RegisterHostLoginItemResult> =>
      publishStartGrant
        ? registerHostLoginItemWithStartGrant(
            capability,
            this.layout.rootDir,
            smAppServiceAgentLabelId(labelForEnvironment(this.environment).id),
            confirm,
          )
        : registerHostLoginItemWithAttempt(
            capability,
            this.layout.rootDir,
            async () => true,
            confirm,
          );
    let registerResult: RegisterHostLoginItemResult;
    // A start of a host that is down stops nothing, so it owes no note.
    if (restartNote === "caller-wrote" || downOnlyStart !== null) {
      registerResult = await register(confirmTarget);
    } else {
      const noted = await this.registerWithRestartNote(
        capability,
        {
          mayStop: async () => confirmTarget === null || confirmTarget(),
          stillMayStop: async () =>
            force || (await probeHostBusyVerdict(this.layout)) !== "busy",
          // A forced activation is also the repair for a broken host.
          stopWithoutNote: force,
        },
        register,
      );
      if (noted.noteRefused) {
        return { phase: "terminal", outcome: HOST_UPDATE_SHUTDOWN_DEFERRED };
      }
      registerResult = noted.status;
    }
    if (registerResult === "deferred-busy" && hostNoLongerDown) {
      return { phase: "terminal", outcome: startRefusal };
    }
    if (registerResult === "deferred-busy" && targetChanged) {
      // The registration found another host published before it reached a
      // bootout, and stopped there.
      return {
        phase: "terminal",
        outcome: {
          kind: "deferred",
          message: HOST_RESTART_TARGET_CHANGED_MESSAGE,
        },
      };
    }
    if (registerResult === "removed-by-user") {
      return {
        phase: "terminal",
        outcome: {
          kind: "failed",
          message: HOST_REMOVED_BY_USER_MESSAGE,
          errorCode: null,
        },
      };
    }
    if (registerResult === "deferred-busy") {
      return {
        phase: "terminal",
        outcome: this.hostBusyOutcome<{ readonly activated: boolean }>(
          postCommitContinuation,
        ),
      };
    }
    if (registerResult === "parked") {
      // Also post-lock, for the same reason as `register-failed`: the
      // fallback spawns the CLI, which re-acquires this lock.
      return {
        phase: "parked",
        prePid,
        expectedGeneration,
        expectedRuntimeVersion: record.runtimeVersion,
      };
    }
    if (this.isCliTakeoverRecoverableStatus(registerResult)) {
      // Not terminal: this cycle's own bootout already tore the loaded
      // agent down, so failing here would strand the machine with no
      // registration at all and a Retry that re-runs the same doomed
      // SMAppService call in the same poisoned session. Recovery spawns
      // the CLI, which re-acquires the lock this closure holds (lock
      // rule 3), so hand the failure to the post-lock fallback.
      return {
        phase: "register-failed",
        status: registerResult,
        prePid,
        expectedRuntimeVersion: record.runtimeVersion,
      };
    }
    // Keep the capability through registration and restart spawn
    // acknowledgement. Stamp after releasing this lock because host
    // stamp-runtime reacquires it. Nesting can time out silently and leave a
    // successful activation unstamped.
    return {
      phase: "registered",
      registerResult,
      prePid,
      expectedGeneration,
      expectedRuntimeVersion: record.runtimeVersion,
    };
  }

  /**
   * Registers the login item with a restart note on disk whenever the cycle
   * can stop a running host. Without the note the stopping host announces a
   * final stop and every client drops it.
   *
   * The note is written again at each edge that can stop a host, because the
   * host only honours one under 30s old. Only the first write can refuse
   * (`noteRefused`): after it the host may already be stopped, and refusing
   * would leave it down and unregistered. Lost authority refuses at any edge.
   */
  private async registerWithRestartNote(
    capability: UpdateMutationCapability,
    gate: {
      /** Asked at each edge, before the note is written. */
      readonly mayStop: () => Promise<boolean>;
      /**
       * Asked once, after the first write: that can take seconds on a stalled
       * disk, long enough for the host to pick up work.
       */
      readonly stillMayStop: () => Promise<boolean>;
      /** Whether to go on when the first note can't be written. */
      readonly stopWithoutNote: boolean;
    },
    register: (
      confirm: () => Promise<boolean>,
    ) => Promise<RegisterHostLoginItemResult>,
  ): Promise<{
    readonly status: RegisterHostLoginItemResult;
    readonly noteRefused: boolean;
  }> {
    let noted = false;
    let noteRefused = false;
    let restarting = false;
    try {
      const status = await register(async () => {
        if (!(await gate.mayStop())) return false;
        if (!(await this.publishedHostMayBeRunning())) return true;
        const note = await publishRestartTombstoneWithAttempt(
          capability,
          this.layout,
        ).catch(() => null);
        if (note === null || note.kind !== "published") {
          // Asked again: authority lost during the write only reads as one more
          // reason the note wasn't published.
          const authority = await verifyUpdateMutationCapability(
            capability,
            this.layout.rootDir,
          );
          noteRefused =
            authority.kind !== "live" || !(noted || gate.stopWithoutNote);
          log.warn(
            "[host-controller] login item registration: no restart note",
            {
              cause: note === null ? "authority lost" : note.cause,
              refused: noteRefused,
            },
          );
          return !noteRefused;
        }
        if (noted) return true;
        noted = true;
        return gate.stillMayStop();
      });
      // After these four, this cycle brings no host back. Every other status
      // is a host that returns: registered, or restored by the CLI takeover.
      restarting =
        status !== "removed-by-user" &&
        status !== "deferred-busy" &&
        status !== "parked" &&
        status !== "requires-approval";
      return { status, noteRefused };
    } finally {
      if (noted && !restarting) {
        // Safe even after a bootout: the cycle waits for the stopped job to
        // be gone, so its host has read the note. Refused only once this
        // cycle lost its authority, when the note may be another holder's;
        // ours expires by itself.
        await clearRestartTombstoneWithAttempt(capability, this.layout).catch(
          () => undefined,
        );
      }
    }
  }

  /** False only on proof: no pid record, or one whose process is gone. */
  private async publishedHostMayBeRunning(): Promise<boolean> {
    const published = await readPidMetadataState(this.layout.pidMetadataFile);
    if (published.kind !== "parsed") return published.kind !== "absent";
    const verdict = await getPublishedProcessIdentityVerdict(
      published.snapshot.pid,
      published.startIdentity,
    );
    return verdict !== "dead" && verdict !== "mismatch";
  }

  private async hasPublishedBelowFloorHost(): Promise<boolean> {
    const published = await readPidMetadataState(this.layout.pidMetadataFile);
    if (
      published.kind !== "parsed" ||
      !isHostVersionBelow(published.snapshot.version, MINIMUM_HOST_VERSION)
    ) {
      return false;
    }
    const verdict = await getPublishedProcessIdentityVerdict(
      published.snapshot.pid,
      published.startIdentity,
    );
    return verdict !== "dead" && verdict !== "mismatch";
  }

  private async runLockedMacActivationCycle(
    force: boolean,
    postCommitContinuation: BusyContinuation,
    isConvergeReady: boolean,
    publishStartGrant: boolean,
    /** The host process a force restart was confirmed for, or null. */
    target: RestartTargetHost | null,
    downOnlyStart: DownOnlyMacStart | null,
  ): Promise<MutationOutcome<{ readonly activated: boolean }>> {
    if (
      !force &&
      target === null &&
      downOnlyStart?.kind !== "recover-down" &&
      downOnlyStart?.kind !== "after-swap" &&
      (await this.hasPublishedBelowFloorHost())
    ) {
      const installed = await readDesktopHostInstallRecord(this.layout, null);
      return installed === null
        ? HOST_UPDATE_SHUTDOWN_DEFERRED
        : this.activatePackagedMacFromReleasedHost(installed);
    }
    const first = await this.runLockedMacActivationCycleOnce(
      force,
      postCommitContinuation,
      isConvergeReady,
      publishStartGrant,
      target,
      downOnlyStart,
    );
    if (first.kind !== "retryable-readiness-timeout") return first;
    // Re-probe before paying for a second DISRUPTIVE cycle.
    //
    // `HOST_READY_TIMEOUT_MS` is a deadline, not proof of failure: a host that
    // bound its endpoint a moment after it expired is up and serving. The
    // retry leads with `registerHostLoginItem`'s bootout, so retrying
    // unconditionally tears down the very recovery this code was waiting for,
    // and then holds the caller's mutation lane for another full timeout
    // (~120s in total) before any outcome reaches the user. The `force: false`
    // busy probe inside the cycle does not cover this: "not busy" is not
    // "not reachable".
    //
    // But "a host is reachable" is NOT the question. This cycle booted a host
    // out; one that survived its own eviction is also reachable, and accepting
    // it would report an activation that never happened - a strictly worse
    // failure than the extra cycle, because it is silent. So the late host
    // must be a DIFFERENT process from the one torn down, and must be running
    // what the cycle set out to activate. Both, or retry.
    if (await this.lateActivationSucceeded(first)) {
      return { kind: "ok", value: { activated: true } };
    }
    if (downOnlyStart?.kind === "recover-down") {
      return this.failedAfterServiceCycle(first.message);
    }
    log.warn(
      "[host-controller] readiness timed out after a completed register cycle - auto-retrying the cycle once before surfacing the failure",
    );
    // Still held to the confirmed host: a host published since the first
    // cycle - its own slow start among them - is left running, not booted out.
    const second = await this.runLockedMacActivationCycleOnce(
      force,
      postCommitContinuation,
      isConvergeReady,
      publishStartGrant,
      target,
      downOnlyStart === null || downOnlyStart.kind === "after-swap"
        ? downOnlyStart
        : { kind: "start-installed", afterRegister: null },
    );
    if (second.kind !== "retryable-readiness-timeout") return second;
    return this.failedAfterServiceCycle(second.message);
  }

  /**
   * Did the host come up on its own between the readiness deadline expiring
   * and now? Answered conservatively: `false` unless every condition holds,
   * because a wrong `true` publishes a live-host outcome for a host that is
   * not there.
   */
  private async lateActivationSucceeded(timeout: {
    readonly prePid: number | null;
    readonly expectedRuntimeVersion: string | null;
  }): Promise<boolean> {
    const running = await readReachableHostIdentity(
      this.layout,
      this.reachabilityProbe,
      null,
    );
    if (running === null) return false;
    // The host we just booted out, still serving. Not evidence of anything
    // except that the eviction has not finished.
    if (timeout.prePid !== null && running.pid === timeout.prePid) return false;
    // Same equality check the in-cycle readiness path applies. A late host
    // running the wrong runtime is an activation failure, not a slow success.
    if (
      timeout.expectedRuntimeVersion !== null &&
      running.version !== timeout.expectedRuntimeVersion
    ) {
      return false;
    }
    // Publication gates the success claim on every other live-host path; it
    // gates this one too. If the snapshot will not derive as reachable we have
    // not confirmed a live host, so fall through to the retry.
    if (!(await this.publishReachableHostSnapshot())) return false;
    log.info(
      "[host-controller] host became reachable after the readiness deadline - accepting the completed cycle instead of cycling it again",
      { pid: running.pid, version: running.version },
    );
    return true;
  }

  /**
   * Finish an activation whose SMAppService register cycle parked.
   *
   * After commit the old host may still be serving. Readiness alone cannot
   * restart it. A manual Start bound to an install generation needs takeover.
   * Otherwise ask the CLI to restart cooperatively (--if-idle unless forced, so
   * live work can refuse), then check readiness against prePid.
   *
   * With NO running host the login item's status decides: `enabled` is
   * started through the same CLI cycle (its relaunch half kickstarts the
   * registered agent, which needs no live pid); `requires-approval` fails
   * with the System Settings guidance, since nothing but the user can
   * re-enable it; a park SMAppService can never resolve (`not-found` /
   * `not-supported` with nothing registered under the legacy label either)
   * is finished by the CLI-owned LaunchAgent, exactly as a register cycle
   * that FAILED with that status is; anything else fails immediately naming
   * the parked registration, not with a two-minute timeout that names the
   * wrong cause.
   */
  private async activateAroundParkedRegistration(
    step: Extract<LockedMacActivationStep, { phase: "parked" }>,
    force: boolean,
    target: MacActivationTarget,
  ): Promise<MutationOutcome<{ readonly activated: boolean }>> {
    if (step.prePid === null) {
      // A host that is DOWN because its login item is toggled off reads as
      // `requires-approval` in the registration snapshot, and that snapshot is
      // one of the states the park guard refuses to restore. The pre-lock
      // approval pre-flight is deliberately skipped when no host is running,
      // so this is the first place the condition can be named - and `host
      // doctor` cannot fix it; only re-enabling the item in System Settings
      // can. Same routing the service-registration path uses for a park.
      const loginItemStatus = readHostLoginItemStatus();
      if (loginItemStatus === "requires-approval") {
        log.warn(
          "[host-controller] login-item registration parked with no running host - login item requires approval in System Settings",
        );
        return this.failedAfterServiceCycle(
          HOST_LOGIN_ITEM_APPROVAL_REQUIRED.message,
        );
      }
      if (loginItemStatus !== "enabled") {
        const takeover = await this.takeOverParkedRegistrationIfDown(
          step.prePid,
          step.expectedRuntimeVersion,
          target,
          false,
        );
        if (takeover.kind === "attempted") return takeover.outcome;
        log.warn(
          "[host-controller] login-item registration parked with no running host to restart",
          { loginItemStatus, refusal: takeover.refusal },
        );
        return this.failedAfterServiceCycle(
          parkedWithNoHostMessage({
            loginItemStatus,
            refusal: takeover.refusal,
            doctorMessage:
              "Traycer Host's login item could not be re-registered and no host is running to restart - run `traycer host doctor` to recover.",
          }),
        );
      }
    }
    // Only a takeover can check the install generation under the CLI lock.
    // A parked manual Start cannot become a plain service start or restart.
    if (
      target !== null &&
      target !== "down" &&
      "expectedInstallGeneration" in target
    ) {
      return START_REFUSED;
    }
    if (step.prePid === null) {
      // ENABLED and down - the ordinary startup / crash window, or a park on
      // legacy evidence alone. An enabled launchd agent does not need a live
      // pid to be restarted: the CLI's stop half reports `no-host` and its
      // relaunch half kickstarts the registered agent label, which is exactly
      // what starts it. Falls through to the same CLI cycle as a running
      // host, with no pre-pid for readiness to distinguish from.
      log.warn(
        "[host-controller] login-item registration parked with no running host but an enabled login item - kickstarting it through the CLI to activate the committed install",
        { force },
      );
    } else {
      log.warn(
        "[host-controller] login-item registration parked - restarting the running host through the CLI to activate the committed install",
        { prePid: step.prePid, force },
      );
    }
    if (target === "down") {
      return this.runCliRecoveryServiceCycle(
        ["host", "service", "start"],
        null,
      );
    }
    // The desktop contender lock is released by the time this runs, so the
    // restart goes through the same attempt-aware cycle every other CLI
    // restart uses: `--defer-if-parked` makes the CLI classify the record
    // under ITS lock and refuse (leaving the running host running) if another
    // contender parked an activation continuation in the gap, instead of
    // taking its stop-only branch and leaving us waiting on readiness for a
    // host it deliberately did not relaunch. The cycle also stamps against
    // the CLI's own attestation rather than the snapshot in `step`.
    //
    // `--force` here means the CLI's `--force` (skip the cooperative shutdown
    // claim, kill the host), not merely the absence of `--if-idle`: a plain
    // `host restart` still makes the claim, and a busy host still denies it,
    // so a forced activation would commit the bytes and then fail to bring
    // them up - the same gap the CLI's own activation path had.
    return this.runCliRecoveryServiceCycle(
      [
        ...(force
          ? ["host", "restart", "--force", "--defer-if-parked"]
          : ["host", "restart", "--if-idle", "--defer-if-parked"]),
        ...restartTargetArgs(target),
      ],
      step.prePid,
    );
  }

  /**
   * Only a takeover verdict lets the CLI-owned LaunchAgent finish. Distinguish
   * a running host from a registration refusal.
   *
   * `prePid === null` alone is not "no host": it is a structural read of
   * `pid.json`, absent for a host in its first seconds after a `KeepAlive`
   * respawn or one whose metadata tore. The verdict's own launchd probe
   * supplies the positive half (no live process under either label), and it
   * is read HERE, at the decision, not from the snapshot captured before the
   * register cycle queued.
   */
  private async parkedTakeoverVerdict(
    prePid: number | null,
  ): Promise<ParkedTakeoverDecision> {
    if (prePid !== null) return { kind: "host-running" };
    const verdict = await readParkedRegistrationTakeover();
    if (verdict.kind !== "takeover") {
      log.info(
        "[host-controller] parked login-item registration is not one the CLI-owned LaunchAgent may finish",
        { reason: verdict.reason },
      );
      return verdict;
    }
    return verdict;
  }

  /**
   * Return the takeover outcome for a parked register cycle. If takeover
   * wasn't attempted, report the refusal reason or null for a running host.
   *
   * A park attempted nothing, so the machine is exactly as the caller found
   * it: bytes committed, no host, and - when `parkedTakeoverVerdict` admits it
   * - no registration SMAppService can ever manage from this process and no
   * live process under either label. Nothing on the machine will start this
   * host. An ad-hoc reinstall after uninstall can leave this state. With
   * nothing loaded, host service install --takeover is a plain CLI-owned
   * LaunchAgent install. A parked cycle skipped bootout,
   * so a still-loaded (idle) desktop agent is stopped cooperatively and
   * retired by the CLI - a larger action than a plain install, and the right
   * one for an agent SMAppService can no longer see.
   *
   * Down-host only, by design. With a host RUNNING under the CLI label the
   * callers' cooperative `host restart` is the right route: it makes the
   * shutdown claim and a busy host refuses it, whereas the takeover's install
   * boots that label out with no claim at all. A running host with NO
   * registration anywhere (a hand-run `host start`) is not this method's
   * case either: the restart fails to relaunch, the next boot retry finds the
   * host down, and lands here.
   *
   * `force` is deliberately not threaded in: `host service install` has no
   * force and the takeover is cooperative by construction. So a `busy`
   * refusal (a host appeared between the verdict and the CLI's own probe) is
   * reported `deferred`, not `busy`: the busy outcome advertises a Force
   * affordance, and Force would re-run this same forceless command against
   * the same host - a loop with a live button on it. The next boot retry
   * re-derives the verdict from live evidence instead.
   */
  private async takeOverParkedRegistrationIfDown(
    prePid: number | null,
    expectedRuntimeVersion: string | null,
    target: MacActivationTarget,
    explicitRegistration: boolean,
  ): Promise<ParkedTakeoverAttempt> {
    const takeover = await this.parkedTakeoverVerdict(prePid);
    if (takeover.kind !== "takeover") {
      return {
        kind: "not-attempted",
        refusal: takeover.kind === "host-running" ? null : takeover.reason,
      };
    }
    log.warn(
      "[host-controller] login-item registration parked with no running host and no registration SMAppService can manage - finishing it through the CLI-owned LaunchAgent",
      { loginItemStatus: takeover.status },
    );
    const recovery = await this.recoverRegistrationViaCliTakeover({
      adoptionArgs: [],
      failedStatus: takeover.status,
      prePid: null,
      expectedRuntimeVersion,
      target,
      ...(explicitRegistration ? { allowParkedRegistration: true } : {}),
    });
    if (recovery.recovered) {
      return {
        kind: "attempted",
        outcome: { kind: "ok", value: { activated: true } },
      };
    }
    return {
      kind: "attempted",
      outcome:
        recovery.outcome.kind === "busy"
          ? { kind: "deferred", message: recovery.outcome.message }
          : recovery.outcome,
    };
  }

  /**
   * The F3 continuation's takeover, as a thunk the executor runs OUTSIDE its
   * actuator span (the takeover child takes the cli-lock itself, so running
   * it inline would block the parent on its own child). One body for the two
   * states that need it - a register cycle that failed with a recoverable
   * status, and a park with no host that SMAppService can never resolve - so
   * the adoption minting and its failure reporting cannot drift between them.
   */
  private mintedTakeoverContinuation(
    capability: UpdateMutationCapability,
    args: {
      readonly failedStatus: FailedRegistration;
      readonly prePid: number | null;
      readonly expectedRuntimeVersion: string | null;
      readonly target: RestartTargetHost | null;
    },
  ): () => Promise<DesktopActivationCycleOutcome> {
    return async (): Promise<DesktopActivationCycleOutcome> => {
      const recovery = await withMintedAdoption(
        capability,
        this.layout,
        (adoptionArgs) =>
          this.recoverRegistrationViaCliTakeover({
            failedStatus: args.failedStatus,
            prePid: args.prePid,
            expectedRuntimeVersion: args.expectedRuntimeVersion,
            adoptionArgs,
            target: args.target,
          }),
      ).catch((err: unknown) => {
        const cause = err instanceof Error ? err.message : String(err);
        log.warn("[host-controller] takeover adoption could not be minted", {
          cause,
        });
        return { mintFailure: cause };
      });
      if ("mintFailure" in recovery) {
        // Preserve the proof-write error for terminalize. Normalizing the
        // category must not record a local I/O failure as lock contention.
        return {
          kind: "failed",
          message: `adoption proof could not be minted: ${recovery.mintFailure}`,
        };
      }
      return recovery.recovered
        ? { kind: "activated" }
        : {
            kind: "deferred",
            message: `Login item status=${args.failedStatus}. ${describeTakeoverRefusal(recovery.outcome)}`,
          };
    };
  }

  private async runLockedMacActivationCycleOnce(
    force: boolean,
    postCommitContinuation: BusyContinuation,
    // Converge may try to start over a nonterminal attempt only when
    // downOnlyStart is null or start-installed.
    isConvergeReady: boolean,
    publishStartGrant: boolean,
    target: RestartTargetHost | null,
    downOnlyStart: DownOnlyMacStart | null,
  ): Promise<MacActivationCycleAttempt> {
    const afterRegister =
      downOnlyStart?.kind === "start-installed"
        ? downOnlyStart.afterRegister
        : null;
    const lockRequestedMs = performance.now();
    const outcome = await withDesktopUpdateContender(
      {
        hostHomeDir: this.layout.rootDir,
        lockPath: this.lockPath,
        reason: "host-controller-activate",
        waitMs: this.desktopLockWaitMs,
        pollIntervalMs: this.desktopLockPollIntervalMs,
        admission: "desktop-activation-maintenance",
        // The start-first path, the one caller with an `afterRegister`, holds
        // no lock when it asks. At a cold launch it asks while the launch's
        // own competing-registration repair holds this lock in this process,
        // and waits for that release rather than being turned away.
        ...(afterRegister === null ? {} : { awaitInProcessHolder: true }),
      },
      async (capability): Promise<LockedMacActivationStep> => {
        const stepStartedMs = performance.now();
        log.info("[host-controller] activation lock held", {
          waitMs: Math.round(stepStartedMs - lockRequestedMs),
        });
        const step = await this.runMacActivationStepWithCapability(
          capability,
          force,
          postCommitContinuation,
          publishStartGrant,
          target,
          downOnlyStart,
          "write",
        );
        log.info("[host-controller] activation register step done", {
          phase: step.phase,
          ms: Math.round(performance.now() - stepStartedMs),
        });
        return step;
      },
    );
    if (outcome.kind !== "acquired") {
      if (
        isConvergeReady &&
        (downOnlyStart === null || downOnlyStart.kind === "start-installed") &&
        outcome.kind === "nonterminal-attempt"
      ) {
        return this.startPackagedMacOverUpdateAttempt(
          force,
          postCommitContinuation,
          outcome,
          downOnlyStart,
        );
      }
      return this.desktopContenderRefusal(outcome);
    }
    afterRegister?.();
    if (
      downOnlyStart?.kind === "recover-down" &&
      (outcome.result.phase === "parked" ||
        outcome.result.phase === "register-failed")
    ) {
      // The recovery is one guarded registration. The ordinary CLI fallback
      // can stop an unreachable host after acquiring its own lock.
      const status =
        outcome.result.phase === "parked" ? "parked" : outcome.result.status;
      return this.failedAfterServiceCycle(
        `Failed to register the host login item (status=${status}) - run \`traycer host doctor\` to recover.`,
      );
    }
    return this.completeMacActivationStep(
      outcome.result,
      force,
      true,
      downOnlyStart === null
        ? target
        : downOnlyStart.kind === "manual-start"
          ? downOnlyStart
          : "down",
    );
  }

  /**
   * Everything a register step leaves to do once the lock is released: the
   * parked and failed-register fallbacks, the readiness wait, and publishing.
   * `stampRuntime: false` for the start over a standing park
   * (`registerPackagedMacOverUpdateAttempt`): `host stamp-runtime` is
   * `runtime-repair-maintenance`, which refuses over every park, because it
   * moves the install generation a park's claim is validated against.
   */
  private async completeMacActivationStep(
    step: LockedMacActivationStep,
    force: boolean,
    stampRuntime: boolean,
    /**
     * A fallback runs after the lock is released. Carry the confirmed process
     * or required empty slot and any confirmed installation into the CLI.
     */
    target: MacActivationTarget,
  ): Promise<MacActivationCycleAttempt> {
    if (step.phase === "terminal") {
      return step.outcome;
    }
    if (step.phase === "parked") {
      return this.activateAroundParkedRegistration(step, force, target);
    }
    if (step.phase === "register-failed") {
      const recovery = await this.recoverRegistrationViaCliTakeover({
        adoptionArgs: [],
        failedStatus: step.status,
        prePid: step.prePid,
        expectedRuntimeVersion: step.expectedRuntimeVersion,
        target,
      });
      if (!recovery.recovered) {
        return recovery.outcome;
      }
      return { kind: "ok", value: { activated: true } };
    }
    const {
      registerResult,
      prePid,
      expectedGeneration,
      expectedRuntimeVersion,
    } = step;
    // `requires-approval` still means the plist is registered - launchd
    // will start it once the user approves it in System Settings; we still
    // wait for readiness (it may already be approved from a prior cycle)
    // but the activation-failure semantics classify a timeout as the
    // approval message rather than a generic readiness failure.
    const readyWaitStartedMs = performance.now();
    const readiness = await waitForHostReady(
      HOST_READY_TIMEOUT_MS,
      this.layout.pidMetadataFile,
      HOST_READY_POLL_MS,
      prePid,
    );
    log.info("[host-controller] host ready wait ended", {
      ready: readiness.ready,
      ms: Math.round(performance.now() - readyWaitStartedMs),
    });
    if (!readiness.ready) {
      // Fixup C6: re-read the login-item status HERE rather than trusting
      // the pre-wait `registerResult` - macOS can flip the agent to
      // `requires-approval` mid-wait (the user toggled it off in System
      // Settings during the poll), and that's indistinguishable from a
      // generic readiness timeout without a fresh check. Mirrors the
      // deleted `respawnHost`'s reread.
      const postWaitStatus = readHostLoginItemStatus();
      log.warn("[host-controller] host did not become ready after activation", {
        reason: readiness.reason,
        loginItemStatus: postWaitStatus,
      });
      if (postWaitStatus === "requires-approval") {
        return this.failedAfterServiceCycle(
          HOST_LOGIN_ITEM_APPROVAL_REQUIRED.message,
        );
      }
      // Not a terminal failure yet: the wrapper retries the full cycle
      // once before building the gate card from this message.
      // Include readiness.reason in the timeout message so callers can explain
      // the failure without logs.
      return {
        kind: "retryable-readiness-timeout",
        message: `Traycer Host did not start within ${HOST_READY_TIMEOUT_MS}ms (${readiness.reason}) - run \`traycer host doctor\` to recover.`,
        prePid,
        expectedRuntimeVersion,
      };
    }
    if (
      expectedRuntimeVersion !== null &&
      readiness.version !== expectedRuntimeVersion
    ) {
      return this.failedAfterServiceCycle(
        `Traycer Host published runtime ${readiness.version} after activation, but the committed installation expects ${expectedRuntimeVersion}. Run \`traycer host doctor\` to recover.`,
      );
    }
    try {
      await this.stampIfNullRuntime(
        stampRuntime ? expectedGeneration : null,
        readiness,
      );
    } catch (err) {
      return this.failedAfterServiceCycle(err);
    }
    if (!(await this.publishReachableHostSnapshot())) {
      return this.failedAfterServiceCycle(
        "Traycer Host became unavailable while activation was being published - run `traycer host doctor` to recover.",
      );
    }
    return { kind: "ok", value: { activated: true } };
  }

  /**
   * `convergeReady`'s start of a packaged-macOS host that is DOWN while an
   * update attempt stands - after a Linked-mode teardown stopped it, or the
   * install script's maintenance lease did. `desktop-activation-maintenance`
   * refuses every nonterminal record, and nothing else starts the host: the
   * supervisor's exit 0 is never relaunched, and `host ensure
   * --no-service-register` is satisfied by installed bytes alone.
   *
   * The start is admitted as the host supervisor's own relaunch is, and
   * nothing more: apply, activate, install, the pending-revision refresh and
   * `registerService` keep `desktop-activation-maintenance` and stay refused.
   *
   *  1. A job launchd still has loaded (the teardown exits the supervisor
   *     without booting it out): `host service start` kickstarts it. The CLI
   *     judges the park itself, under `supervisor-relaunch-maintenance` with
   *     its own install reader, and publishes the supervisor's grant.
   *  2. A job that is not loaded (the lease's bootout): that start fails as
   *     `E_SERVICE_CONTROL_FAILED`, and the start IS the SMAppService register
   *     (`RunAtLoad`). It runs under `withDesktopSupervisorRelaunchContender`,
   *     judged by the same shared reader, and publishes no grant, so the
   *     supervisor it launches re-judges the park under its own relaunch
   *     admission before it spawns anything. The plist selects no bytes: its
   *     program is the bundle's helper CLI, whose `host start` resolves
   *     `install.json` under the attempt lock.
   *
   * A park that admission refuses - in the CLI or here - leaves the host as
   * it was, with the refusal this cycle reported before.
   */
  private async startPackagedMacOverUpdateAttempt(
    force: boolean,
    postCommitContinuation: BusyContinuation,
    refusal: Extract<
      DesktopUpdateContenderOutcome<unknown>,
      { kind: "nonterminal-attempt" }
    >,
    downOnlyStart: Extract<
      DownOnlyMacStart,
      { kind: "start-installed" }
    > | null,
  ): Promise<MacActivationCycleAttempt> {
    if (
      (await readReachableHostIdentity(
        this.layout,
        this.reachabilityProbe,
        null,
      )) !== null
    ) {
      return downOnlyStart === null
        ? this.desktopContenderRefusal(refusal)
        : HOST_NO_LONGER_DOWN;
    }
    const record = await readDesktopHostInstallRecord(this.layout, null);
    if (record === null) return this.desktopContenderRefusal(refusal);
    log.info(
      "[host-controller] host is down beside a standing update attempt - starting it as its supervisor's relaunch would be",
      { attemptId: refusal.record.attemptId, phase: refusal.record.phase },
    );
    try {
      await this.streamBundled<unknown>(["host", "service", "start"]);
    } catch (err) {
      if (err instanceof TraycerCliError) {
        if (
          err.code === HOST_UPDATE_ATTEMPT_ACTIVE_CODE ||
          err.code === CLI_LOCK_BUSY_CODE
        ) {
          return this.desktopContenderRefusal(refusal);
        }
        if (err.code === SERVICE_CONTROL_FAILED_CODE) {
          return this.registerPackagedMacOverUpdateAttempt(
            force,
            postCommitContinuation,
            refusal,
            downOnlyStart,
          );
        }
      }
      await this.reloadAfterServiceCycleFailure();
      return this.classifyMutationSubprocessError(err, postCommitContinuation);
    }
    downOnlyStart?.afterRegister?.();
    try {
      await this.completeServiceStart(null, null, record.runtimeVersion, false);
    } catch (err) {
      return this.failedAfterServiceCycle(err);
    }
    return { kind: "ok", value: { activated: true } };
  }

  /** Step 2 of {@link startPackagedMacOverUpdateAttempt}: the register. */
  private async registerPackagedMacOverUpdateAttempt(
    force: boolean,
    postCommitContinuation: BusyContinuation,
    refusal: Extract<
      DesktopUpdateContenderOutcome<unknown>,
      { kind: "nonterminal-attempt" }
    >,
    downOnlyStart: Extract<
      DownOnlyMacStart,
      { kind: "start-installed" }
    > | null,
  ): Promise<MacActivationCycleAttempt> {
    const outcome = await withDesktopSupervisorRelaunchContender(
      {
        hostHomeDir: this.layout.rootDir,
        lockPath: this.lockPath,
        installRecordPath: this.layout.installRecordFile,
        reason: "host-controller-start-over-update-attempt",
        waitMs: this.desktopLockWaitMs,
        pollIntervalMs: this.desktopLockPollIntervalMs,
      },
      async (capability): Promise<LockedMacActivationStep> =>
        this.runMacActivationStepWithCapability(
          capability,
          force,
          postCommitContinuation,
          false,
          null,
          downOnlyStart,
          "write",
        ),
    );
    if (outcome.kind === "nonterminal-attempt") {
      return this.desktopContenderRefusal(refusal);
    }
    if (outcome.kind !== "acquired") {
      return this.desktopContenderRefusal(outcome);
    }
    downOnlyStart?.afterRegister?.();
    return this.completeMacActivationStep(
      outcome.result,
      force,
      false,
      downOnlyStart === null ? null : "down",
    );
  }

  // ---- Pending LaunchAgent revision refresh (packaged macOS) --------------
  //
  // A busy/indeterminate `desktop-install-cloud.js` update preserves the
  // running host instead of booting it out, so its LaunchAgent keeps the
  // launchd registration it had before the bundle swap - the freshly
  // written plist (e.g. a new descriptor limit) sits inert until something
  // re-runs the SMAppService cycle. Every other bundle swap - an auto-update
  // above all - leaves the same debt with no marker, and a worse one: the
  // service's supervisor keeps running from the deleted bundle (see
  // `serviceSupervisorPredatesBundle`). Two callers drive this opportunistically,
  // ONLY when the host is idle, so the refresh never interrupts in-progress
  // work: `convergeReadyPackagedMac`'s already-reachable branch (a renderer-
  // triggered ensure), and `PendingLoginItemRevisionMonitor`'s poll loop (the
  // background catch-up for a host that stays up for the rest of the
  // session without another ensure). Public - not run through
  // `enqueueMutation` - because it is fully self-locking via
  // `withDesktopCliLock`, the same cross-process exclusion any other
  // controller-driven SMAppService section uses; going through the
  // mutation lane would additionally force a `host ensure` CLI round trip on
  // every poll tick just to reach this check, AND (the more serious reason)
  // `convergeReadyPackagedMac` calls this reentrantly from INSIDE an already-
  // running `enqueueMutation` job - routing through `enqueueMutation` here
  // would deadlock that caller against its own tail. Returns the converged
  // result when this path fully handled the call (refreshed, removed-by-
  // user, or a terminal refresh failure), or `null` when there was nothing
  // to do (not reachable, nothing owed, quarantined, or the host is busy).
  //
  // Share a cycle between the monitor tick and reentrant converge to avoid two
  // disruptive bootouts. Publish the cycle in the same turn that starts its
  // prechecks so the next caller can join it.
  //
  // Coalescing carries ONE more obligation than the slot itself: the joiner's
  // OWNER POLICY. An outside tick that is still in its prechecks when
  // `convergeReady` joins from inside its lane job would otherwise reach the
  // reverse-admission check holding only the tick's own `outside-lane`
  // policy, see the mutation lane the JOINER occupies, and refuse - a cycle
  // declining to run because of the very caller waiting on it, after which
  // the no-op converge path reports success having applied nothing. So a
  // within-lane joiner upgrades the cycle's policy, and (for the narrow case
  // where the refusal already happened before it could) re-attempts exactly
  // once under the corrected policy.
  async applyPendingLoginItemRevisionIfIdle(
    caller: PendingRevisionCaller,
  ): Promise<MutationOutcome<ConvergeReadyOk> | null> {
    const inFlight = this.pendingRevisionCycleInFlight;
    if (inFlight !== null) {
      // An outside-lane joiner never widens what the cycle may do, so it
      // takes the in-flight answer as-is.
      if (caller === "outside-lane") return inFlight;
      this.pendingRevisionCycleCaller = "within-lane-job";
      const joined = await inFlight;
      // The upgrade lands before the check for the whole precheck window
      // (several file/probe awaits). It can only miss when the cycle had
      // already refused, and that refusal was against THIS caller's lane -
      // so it is void for this caller. Re-attempt ONCE, never a loop: the
      // retry only happens after a lane-policy refusal, and it runs under
      // `within-lane-job`, which cannot produce another one.
      if (joined !== null || !this.pendingRevisionCycleDeferredByLane) {
        return joined;
      }
      // Someone else opened a cycle in the gap; theirs subsumes this one
      // (and carries the upgraded policy set above).
      if (this.pendingRevisionCycleInFlight !== null) {
        return this.pendingRevisionCycleInFlight;
      }
      // Falls through to open a fresh cycle. The check above and the set
      // below stay in one synchronous stretch, exactly like the first-caller
      // path, so the D1 gate still cannot admit two owners in one JS turn.
    }
    this.pendingRevisionCycleCaller = caller;
    this.pendingRevisionCycleDeferredByLane = false;
    const run = this.applyPendingLoginItemRevisionIfIdleUncoalesced();
    // The D1 cache becomes visible synchronously, before any of the
    // reachability/quarantine/approval prechecks await. Quit drain must see
    // the entire in-flight intent, not only the later lock-owning cycle.
    const priorTail = this.pendingRevisionTail;
    this.pendingRevisionTail = Promise.all([
      priorTail,
      run.then(
        () => undefined,
        () => undefined,
      ),
    ]).then(() => undefined);
    this.pendingRevisionCycleInFlight = run;
    const clearInFlight = (): void => {
      if (this.pendingRevisionCycleInFlight === run) {
        this.pendingRevisionCycleInFlight = null;
        this.pendingRevisionCycleCaller = null;
      }
    };
    run.then(clearInFlight, clearInFlight);
    return run;
  }

  private async applyPendingLoginItemRevisionIfIdleUncoalesced(): Promise<MutationOutcome<ConvergeReadyOk> | null> {
    // First, before any I/O: a quarantined session has nothing to learn from
    // the reachability probe, and the monitor ticks this every 30s for the
    // life of the process.
    if (this.pendingRevisionRefreshQuarantined) return null;
    const currentVersion = await readRunningRuntimeVersion(
      this.layout,
      this.reachabilityProbe,
      null,
    );
    if (currentVersion === null || (await this.hasPublishedBelowFloorHost())) {
      return null;
    }
    const cause = await this.owedLaunchAgentRefresh();
    if (cause === null) return null;
    if ((await probeHostBusyVerdict(this.layout)) !== "idle") {
      log.debug(
        "[host-controller] pending LaunchAgent revision deferred - host busy",
      );
      return null;
    }
    // Pre-flight: with the login item toggled off in System Settings the
    // cycle is guaranteed futile (only the user can re-enable it) AND
    // destructive (its leading bootout kills the healthy host we just
    // probed). Skip AND quarantine for the session: retrying every
    // convergeReady call cannot help (the toggle is the user's alone) and
    // would only churn; the marker survives on disk for the next launch.
    if (readHostLoginItemStatus() === "requires-approval") {
      this.pendingRevisionRefreshQuarantined = true;
      log.warn(
        "[host-controller] pending LaunchAgent revision quarantined for this session - login item requires approval in System Settings",
      );
      return null;
    }
    // Reverse admission, owner-aware: the *IfIdle handlers refuse while this
    // cycle is committed, and this is the same rule pointed the other way -
    // an OUTSIDE caller (the monitor's poll) must not commit a disruptive
    // cycle while the mutation lane owns an intent, or an already-accepted
    // watched write gets a second unannounced lifecycle change serialized
    // behind it on the desktop lock. A WITHIN-LANE caller is that intent -
    // `convergeReady` reaches here from inside its own lane job, where the
    // lane being occupied is not a competitor but the caller itself.
    //
    // Checked in the same synchronous stretch that raises the flag (no await
    // between), mirroring the handlers' own test-and-submit rule: the lane
    // check, the commitment, and the flag are one decision.
    // Reads the cycle's EFFECTIVE policy, not a captured parameter, so a
    // within-lane joiner that upgraded it during these prechecks is honoured.
    // Written as "unless within-lane" rather than "if outside-lane" so the
    // impossible null reading defers (fails CLOSED) instead of committing a
    // disruptive cycle beside a live lane intent.
    if (
      this.pendingRevisionCycleCaller !== "within-lane-job" &&
      this.mutationStatus !== null
    ) {
      this.pendingRevisionCycleDeferredByLane = true;
      log.debug(
        "[host-controller] pending LaunchAgent revision deferred - mutation lane active",
      );
      return null;
    }
    // Committed from here: every precheck passed, and the next thing this
    // call does is take the desktop lock and run the disruptive bootout /
    // re-register. Raised BEFORE the lock wait, not inside it - a caller
    // refused admission during the wait would otherwise be accepted, queue on
    // the same lock, and land right after the cycle it was told nothing about.
    this.pendingRevisionCycleDisruptive = true;
    try {
      return await this.runPendingLoginItemRevisionCycle(currentVersion, cause);
    } finally {
      this.pendingRevisionCycleDisruptive = false;
    }
  }

  /**
   * What the running service owes the refresh cycle, or `null` for nothing:
   * the installer's pending-revision marker, or a supervisor started from a
   * bundle that has since been replaced. Re-read under the lock, so it is one
   * function rather than two checks that could drift apart.
   */
  private async owedLaunchAgentRefresh(): Promise<LaunchAgentRefreshCause | null> {
    if (await hasUnappliedPendingLoginItemRevision(this.environment)) {
      return "pending-revision-marker";
    }
    return (await this.serviceSupervisorPredatesBundle())
      ? "supervisor-predates-bundle"
      : null;
  }

  /**
   * Whether the live service supervisor was started from a bundle this app
   * has since replaced.
   *
   * An app update swaps the bundle out from under the service (ShipIt moves
   * the old app aside and deletes it), and nothing in the update stops the
   * launchd job: the relaunched app's ensure finds the host reachable and
   * keeps it. The supervisor then runs from a deleted executable until the
   * host next restarts, and macOS privacy checks charge every file access by
   * the host's tree - its agents' shells included - to that supervisor. tccd
   * cannot open the executable ("Failed to fetch responsible file descriptor:
   * ENOENT") and denies Desktop, Documents and Downloads without prompting.
   *
   * The helper's executable IS the bundled CLI (`inject-host-launch-agent.cjs`
   * copies it, and the release verifies its `--version` against
   * `version.json`), so a service supervisor recording any other CLI version
   * came from an earlier bundle. Only a supervisor this app's login item
   * launched runs from the bundle at all: a terminal run is never touched, and
   * a CLI-owned LaunchAgent runs its own installed CLI. A bundle with no
   * version metadata cannot say which CLI it carries, and no restart could
   * make the two agree, so it owes nothing.
   */
  private async serviceSupervisorPredatesBundle(): Promise<boolean> {
    const bundledCliVersion = await readBundledCliVersion();
    if (bundledCliVersion === BUNDLED_CLI_LOCAL_VERSION) return false;
    const run = await this.supervisorRun.readSupervisorRun();
    if (
      run.admittedAs !== "service" ||
      run.cliVersion === null ||
      run.cliVersion === bundledCliVersion
    ) {
      return false;
    }
    const label = labelForEnvironment(this.environment);
    const owner = await readHostServiceOwner(
      this.layout,
      {
        cliLabelId: label.id,
        agentLabelId: smAppServiceAgentLabelId(label.id),
      },
      // See `routeForceRestartContinuation`: the running host's own label is
      // not observable from this process.
      { kind: "unavailable" },
    );
    return owner.kind === "owned" && owner.substrate === "smappservice";
  }

  private async runPendingLoginItemRevisionCycle(
    currentVersion: string,
    cause: LaunchAgentRefreshCause,
  ): Promise<MutationOutcome<ConvergeReadyOk> | null> {
    const outcome = await withDesktopUpdateContender(
      {
        hostHomeDir: this.layout.rootDir,
        lockPath: this.lockPath,
        reason: "host-controller-pending-revision-refresh",
        waitMs: this.desktopLockWaitMs,
        pollIntervalMs: this.desktopLockPollIntervalMs,
        admission: "desktop-activation-maintenance",
      },
      async (capability) => {
        // Capture the pre-cycle identity AND the generation to
        // (conditionally) stamp INSIDE the lock, immediately before the
        // disruptive bootout/reregister - mirrors `runLockedMacActivationCycle`.
        // Fixup A4: reading the install record AFTER the lock releases
        // would risk observing a SUPERSEDING record that landed during the
        // cycle (a terminal bytes-only install completing while we were
        // mid-registerHostLoginItem) and CAS-stamping THAT record with this
        // cycle's now-stale identity - the superseding install would then
        // read as falsely activated and never get its own real activation
        // cycle. Capturing both together, under the lock, ties the
        // expected generation to the exact record this cycle is actually
        // reactivating.
        const prePid =
          (await readRunningHostIdentity(this.layout))?.pid ?? null;
        const record = await readDesktopHostInstallRecord(this.layout, null);
        // Fixup B12 (lock rule 3): a terminal `host uninstall --all` may
        // have won the lock, removed the install, and released it while
        // this call waited its turn - re-reading here (rather than trusting
        // the pre-lock probes above) catches that and skips the bootout
        // rather than reactivating an absent install.
        if (record === null) {
          return {
            status: null,
            prePid,
            expectedGeneration: null,
            expectedRuntimeVersion: null,
          };
        }
        // Check again under the lock even with coalescing. Another path may
        // have cleared the marker or restarted the supervisor while waiting.
        if ((await this.owedLaunchAgentRefresh()) === null) {
          return {
            status: "no-longer-pending" as const,
            prePid,
            expectedGeneration: null,
            expectedRuntimeVersion: null,
          };
        }
        const expectedGeneration =
          record.runtimeVersion === null
            ? attestedInstallGenerationFromDisk(record)
            : null;
        // The busy probe above can go stale while this cycle waits its turn
        // on the shared registration lock (a concurrent respawn/activation
        // cycle can be mid-cycle right now) - re-check right before the
        // bootout actually runs, so a host that picked up real work while
        // queued isn't killed anyway. Only up to the bootout: after it there
        // is no host to be idle, and asking again would leave the service
        // stopped and unregistered.
        const { status } = await this.registerWithRestartNote(
          capability,
          {
            mayStop: async () => {
              // Inside the registration lock, before manifest removal and each
              // bootout. Leave a working fallback to the next explicit
              // activation instead of tearing it down on every app launch.
              const refresh = await probeHostLoginItemRefresh();
              if (refresh !== "allowed") {
                this.pendingRevisionRefreshQuarantined = true;
                // Such a Mac looks healthy until a registration fails, so
                // say so while its host is still running.
                if (refresh !== "not-refreshable") {
                  log.warn(
                    "[host-controller] login item refresh skipped for this session - the fallback service could not bring the host back",
                    { reason: refresh },
                  );
                  this.fallbackReports.refreshSkipped(refresh);
                }
                return false;
              }
              return (
                (await probeHostBusyVerdict(this.layout)) === "idle" &&
                !(await this.hasPublishedBelowFloorHost())
              );
            },
            stillMayStop: async () =>
              (await probeHostBusyVerdict(this.layout)) === "idle",
            stopWithoutNote: false,
          },
          (confirm) =>
            registerHostLoginItemWithAttempt(
              capability,
              this.layout.rootDir,
              async () => true,
              confirm,
            ),
        );
        return {
          status,
          prePid,
          expectedGeneration,
          expectedRuntimeVersion: record.runtimeVersion,
        };
      },
    );
    if (outcome.kind === "busy" || outcome.kind === "nonterminal-attempt") {
      // Both are ordinary, transient contention for an OPPORTUNISTIC
      // refresh: another SMAppService section is mid-cycle, or a durable
      // update attempt is active and this refresh yielded to it. The host
      // this call already confirmed reachable needed no work — reporting
      // `deferred` here would fail an otherwise-healthy convergeReady over
      // work that was never required. The actionable refusals
      // (record-fail-closed, capability-not-live) still map below.
      log.debug(
        "[host-controller] pending LaunchAgent revision deferred - contention",
        { refusal: outcome.kind },
      );
      return null;
    }
    if (outcome.kind !== "acquired") {
      return this.desktopContenderRefusal(outcome);
    }
    const { status, prePid, expectedGeneration, expectedRuntimeVersion } =
      outcome.result;
    if (status === null) {
      log.debug(
        "[host-controller] pending LaunchAgent revision skipped - install absent after lock acquisition",
      );
      return null;
    }
    if (status === "no-longer-pending") {
      log.debug(
        "[host-controller] pending LaunchAgent revision skipped - nothing owed once this cycle acquired the lock",
      );
      return null;
    }
    if (status === "removed-by-user") {
      log.info(
        "[host-controller] pending LaunchAgent revision skipped - host removed by user mid-refresh",
      );
      return { kind: "ok", value: { running: false, version: null } };
    }
    if (status === "deferred-busy") {
      log.debug(
        this.pendingRevisionRefreshQuarantined
          ? "[host-controller] refresh skipped for this session - could not verify a running app agent, no live CLI job and a startable fallback"
          : "[host-controller] pending LaunchAgent revision deferred - host became busy while queued behind another registration cycle",
      );
      return null;
    }
    if (status === "parked") {
      // An opportunistic plist refresh that could not begin. Nothing was torn
      // down, the host this call already confirmed reachable is untouched,
      // and there is no swapped install waiting behind it - so there is
      // nothing to restart FOR, and a healthy converge is not failed over
      // work that never ran. But the park is not transient: the guard refused
      // because the prior registration reads as something it cannot restore
      // exactly (an unreadable primary status, a legacy manifest that is not
      // ours), and nothing this process does changes that reading. Returning
      // a bare `null` would have the monitor treat it as a transient no-op
      // that spends none of its retry budget, re-running the whole
      // reachability / busy / lock / snapshot cycle every tick for the life
      // of the Desktop process. So: quarantine for the session, like the
      // other non-transient refusals above and below. The marker survives
      // on disk for the next launch, where the snapshot is read afresh.
      this.pendingRevisionRefreshQuarantined = true;
      log.warn(
        "[host-controller] pending LaunchAgent revision quarantined for this session - registration parked (prior registration cannot be restored exactly)",
      );
      return null;
    }
    if (status === "requires-approval") {
      this.pendingRevisionRefreshQuarantined = true;
      return {
        kind: "failed",
        message: HOST_LOGIN_ITEM_APPROVAL_REQUIRED.message,
        errorCode: null,
      };
    }
    if (this.isCliTakeoverRecoverableStatus(status)) {
      this.pendingRevisionRefreshQuarantined = true;
      log.warn(
        "[host-controller] pending LaunchAgent revision refresh did not enable the agent",
        { status },
      );
      // This cycle just booted out a host that was verified reachable and
      // idle moments before - a bare failure here strands the machine with
      // nothing running or registered. Restore service via the CLI fallback.
      // The pending marker deliberately survives for the next launch.
      const recovery = await this.recoverRegistrationViaCliTakeover({
        adoptionArgs: [],
        failedStatus: status,
        prePid,
        expectedRuntimeVersion,
        target: null,
      });
      if (!recovery.recovered) {
        return recovery.outcome;
      }
      return {
        kind: "ok",
        value: { running: true, version: recovery.version ?? currentVersion },
      };
    }
    const readiness = await waitForHostReady(
      HOST_READY_TIMEOUT_MS,
      this.layout.pidMetadataFile,
      HOST_READY_POLL_MS,
      prePid,
    );
    if (!readiness.ready) {
      log.warn(
        "[host-controller] host did not become reachable after applying a pending LaunchAgent revision",
        { reason: readiness.reason },
      );
      return this.failedAfterServiceCycle(
        `The host's background service was refreshed but did not become reachable in time (${readiness.reason}). Open Doctor or run 'traycer host doctor' to recover.`,
      );
    }
    if (
      expectedRuntimeVersion !== null &&
      readiness.version !== expectedRuntimeVersion
    ) {
      return this.failedAfterServiceCycle(
        `Traycer Host published runtime ${readiness.version} after activation, but the committed installation expects ${expectedRuntimeVersion}. Run \`traycer host doctor\` to recover.`,
      );
    }
    try {
      await this.stampIfNullRuntime(expectedGeneration, readiness);
    } catch (err) {
      return this.failedAfterServiceCycle(err);
    }
    log.info("[host-controller] pending LaunchAgent revision applied", {
      cause,
      version: readiness.version ?? currentVersion,
      pid: readiness.pid,
    });
    if (!(await this.publishReachableHostSnapshot())) {
      return this.failedAfterServiceCycle(
        "Traycer Host became unavailable while the pending LaunchAgent revision was being published - run `traycer host doctor` to recover.",
      );
    }
    return {
      kind: "ok",
      value: { running: true, version: readiness.version ?? currentVersion },
    };
  }

  // ---- Quit-time drain -----------------------------------------------------

  /**
   * Bounded wait for whatever mutation is CURRENTLY chained on the lane to
   * settle. Used at quit time (`update-install-quit.ts`) so the shell never
   * tears down a subprocess mid-swap - it does NOT start a new mutation, only
   * waits for one already in flight. Does not wait for mutations enqueued
   * after this call starts (those are a fresh problem for the next launch to
   * reconcile). Resolves `true` once drained, `false` on timeout - fail-open,
   * matching every other quit-path step. Fixup B15: also covers
   * `applyPendingLoginItemRevisionIfIdle`'s independently-tracked tail - its
   * SMAppService cycle is a real disruptive mutation, even though it can't
   * safely route through `enqueueMutation` itself (see that method).
   */
  async awaitMutationLaneIdle(timeoutMs: number): Promise<boolean> {
    const tail = Promise.all([this.mutationTail, this.pendingRevisionTail]);
    let timedOut = false;
    await Promise.race([
      tail,
      sleep(timeoutMs).then(() => {
        timedOut = true;
      }),
    ]);
    return !timedOut;
  }

  // ---- Host-start suspension --------------------------------------------------
  //
  // The host lifecycle policy has two moments nothing in this app may undo: a
  // committed `→ none` (the host was stopped on purpose and this machine runs
  // none, or the app booted in `none`) and the quit transaction (the host is
  // being stopped as the app leaves). Every lane job that can start a host
  // (`HostStartMutationKind`) is suspended then - the automatic producers (a
  // background `convergeReady`, `recoverIfDown`, the launch reconcile's apply
  // and activation) and a person's Restart, Install, Update or Doctor repair
  // alike: a started host would run unmanaged, with no presence for a
  // supervisor to follow. While suspended they resolve `deferred`
  // (`suppressed` for `recoverIfDown`, its own "nothing to do" arm) without
  // reaching the CLI, checked at submission AND again at the head of the lane
  // (`enqueueHostStart`), so a start queued before the suspension began does
  // not run after it. The `deferred` message says which form is in force
  // (`AUTOMATIC_INTENTS_QUIESCED_MESSAGE` / `_HELD_MESSAGE`), because the
  // retrying callers - the sign-in boot actor - must retire on the first and
  // keep pacing on the second; the health monitor reads
  // `automaticIntentsSuspended` before it asks at all. A stop, a service
  // definition refresh, an uninstall and a removal still run. Neither form
  // can stop a CLI child already running; the stop that follows queues
  // behind it on the same lane.

  /** Suspend the host starts for the rest of the process. */
  quiesce(): void {
    if (this.automaticIntentsQuiesced) return;
    this.automaticIntentsQuiesced = true;
    log.info("[host-controller] automatic host intents quiesced", {
      reason: "host-lifecycle",
    });
  }

  /**
   * The reversible form of `quiesce`: host starts stay suspended until every
   * open hold is released. For a destructive step that can still be refused
   * or cancelled - `→ none`'s stop, a quit the user may Cancel - where a
   * permanent quiesce would leave the rest of the session without its health
   * monitor after the step did not happen. Releasing twice is a no-op.
   */
  holdAutomaticIntents(): AutomaticIntentHold {
    this.automaticIntentHolds += 1;
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        this.automaticIntentHolds -= 1;
      },
    };
  }

  /** Whether host starts - every `HostStartMutationKind` - are suspended. */
  get automaticIntentsSuspended(): boolean {
    return this.automaticIntentsQuiesced || this.automaticIntentHolds > 0;
  }

  /** What a host start resolves over a person's terminal run. */
  private hostStartOverTerminalRunOutcome(
    kind: HostStartMutationKind,
  ): HostStartSuspended {
    log.info("[host-controller] host mutation refused", {
      kind,
      reason: "not-service-run",
    });
    return { kind: "deferred", message: HOST_NOT_SERVICE_RUN_MESSAGE };
  }

  /**
   * The ensure over a person's terminal run: that host is this computer's
   * host while it runs, so one that answers is adopted - published and
   * reported up with the version it answered with, as any host found serving
   * is - and one that does not is left alone, deferred, with nothing started
   * over it. Either way the job ends here and the lane frees.
   */
  private async ensureOverTerminalRun(): Promise<
    MutationOutcome<ConvergeReadyOk>
  > {
    const version = await readRunningRuntimeVersion(
      this.layout,
      this.reachabilityProbe,
      null,
    );
    if (version === null || !(await this.publishReachableHostSnapshot())) {
      // For `recordEnsureOutcome`, as a CLI refusal with this code would be.
      this.ensureFailureCode = HOST_NOT_SERVICE_RUN_CODE;
      return this.hostStartOverTerminalRunOutcome("ensure");
    }
    return { kind: "ok", value: { running: true, version } };
  }

  private hostStartSuspendedOutcome(
    kind: HostStartMutationKind,
  ): HostStartSuspended {
    log.debug("[host-controller] host start suspended", { kind });
    return {
      kind: "deferred",
      message: this.automaticIntentsQuiesced
        ? AUTOMATIC_INTENTS_QUIESCED_MESSAGE
        : AUTOMATIC_INTENTS_HELD_MESSAGE,
    };
  }

  /**
   * Hold the mutation lane until `barrier` settles: nothing enqueued after this
   * call starts before it, whether the barrier resolves or rejects. Launch
   * uses it to put the desktop presence record on disk before any converge can
   * spawn the CLI (a supervisor admitted by that spawn must see a live
   * presence), without making first paint wait for the process-identity probe
   * the record needs.
   */
  deferMutationsUntil(barrier: Promise<unknown>): void {
    this.mutationTail = this.mutationTail
      .then(() => barrier)
      .then(
        () => undefined,
        () => undefined,
      );
  }

  // ---- stopHost ------------------------------------------------------------

  /**
   * `host stop --if-idle | --force --lifecycle-origin desktop` on the exclusive
   * mutation lane: the stop behind a `→ none` mode change and behind the quit
   * transaction's Linked / Stop branches.
   *
   * Never coalesced - every request carries its own mode and withdrawal, and a
   * force must not join an if-idle that is about to be refused. A request
   * withdrawn before the lane reaches it spawns nothing (`withdrawn`); once
   * its child is spawned it runs to completion, and a `detached` child keeps
   * running after this process exits. Resolves, never rejects.
   */
  stopHost(request: StopHostRequest): Promise<StopHostOutcome> {
    if (request.withdrawal !== null && request.withdrawal.aborted) {
      return Promise.resolve({ kind: "withdrawn" });
    }
    return this.enqueueMutation<StopHostOutcome>(
      "stopHost",
      `stopHost:${randomUUID()}`,
      async (): Promise<StopHostOutcome> => {
        if (request.withdrawal !== null && request.withdrawal.aborted) {
          log.info("[host-controller] host stop withdrawn", {
            mode: request.mode,
            reason: "withdrawn-before-admission",
          });
          return { kind: "withdrawn" };
        }
        const args = [
          "host",
          "stop",
          request.mode === "force" ? "--force" : "--if-idle",
        ];
        let raw: unknown;
        try {
          raw =
            request.spawn === "detached"
              ? await this.runDetachedBundled<unknown>(args, "stop")
              : await this.streamBundled<unknown>(args);
        } catch (err) {
          return this.classifyStopHostError(err, request);
        }
        try {
          await this.hostLifecycle.reloadSnapshotFromDisk();
        } catch (err) {
          log.warn("[host-controller] snapshot reload after host stop failed", {
            err: describeError(err),
          });
        }
        const forced = stopForcedFrom(raw, request.mode === "force");
        log.info("[host-controller] host stopped", {
          mode: request.mode,
          spawn: request.spawn,
          forced,
        });
        return { kind: "stopped", forced };
      },
    );
  }

  private classifyStopHostError(
    err: unknown,
    request: StopHostRequest,
  ): StopHostOutcome {
    const code = err instanceof TraycerCliError ? err.code : null;
    const message = isWindowsHandoffRefusal(err)
      ? WINDOWS_HANDOFF_RETRY
      : describeError(err);
    switch (code) {
      case HOST_BUSY_CODE:
        log.info("[host-controller] host stop refused", {
          mode: request.mode,
          reason: "host-busy",
        });
        return { kind: "host-busy", message };
      case CLI_LOCK_BUSY_CODE:
        log.info("[host-controller] host stop refused", {
          mode: request.mode,
          reason: "cli-lock-busy",
        });
        return { kind: "lock-busy", message: LOCK_BUSY_MESSAGE };
      case HOST_UPDATE_ATTEMPT_ACTIVE_CODE:
        log.info("[host-controller] host stop refused", {
          mode: request.mode,
          reason: "update-active",
        });
        return {
          kind: "update-active",
          message: updateAttemptNotice(
            err instanceof TraycerCliError ? err.details : null,
          ),
        };
      case HOST_NOT_SERVICE_RUN_CODE:
        // Not a failure of this app or the CLI: the host is a terminal's
        // `traycer host start`, which the service stop cannot reach.
        log.info("[host-controller] host stop refused", {
          mode: request.mode,
          reason: "not-service-run",
          code,
        });
        return { kind: "not-service-run", message };
      case HOST_RUN_UNCONFIRMED_CODE:
        log.info("[host-controller] host stop refused", {
          mode: request.mode,
          reason: "run-unconfirmed",
          code,
        });
        return { kind: "failed", message: HOST_RUN_UNCONFIRMED_MESSAGE };
      default:
        log.warn("[host-controller] host stop failed", {
          mode: request.mode,
          reason: "cli-error",
          code,
        });
        return { kind: "failed", message };
    }
  }

  /**
   * A CLI command spawned detached with file-backed stdio (see
   * `spawnDetachedBundledTraycerCliJson`), resolved with its result once it
   * exits - if this process is still here to see it.
   */
  private async runDetachedBundled<T>(
    args: readonly string[],
    outputStem: string,
  ): Promise<T> {
    const run = await spawnDetachedBundledTraycerCliJson<T>({
      args: withDesktopLifecycleOrigin(args),
      outputDir: join(this.layout.rootDir, DETACHED_CLI_OUTPUT_DIRNAME),
      outputStem,
    });
    log.info("[host-controller] detached CLI child spawned", {
      command: args.slice(0, 2).join(" "),
      pid: run.pid,
    });
    return run.completion;
  }

  // ---- convergeReady -------------------------------------------------------

  private readonly windowsHandoffRetry = new WindowsHandoffRetry(() =>
    classifyLocalHostIdentity(this.layout),
  );

  async convergeReady(
    force: boolean,
    intent: LocalHostMutationIntent,
    versionPolicy: ConvergeReadyVersionPolicy,
  ): Promise<GuardedMutationOutcome<ConvergeReadyOk>> {
    return this.enqueueHostStart<GuardedMutationOutcome<ConvergeReadyOk>>(
      "ensure",
      // The intent is part of the coalesce key, not decoration, and so is the
      // host it targets. A repair that coalesced onto a background converge
      // would inherit that job's policy and silently skip both its guard and
      // its sentinel clear. Two repairs for DIFFERENT hosts are likewise not
      // the same job. Joining would give the newcomer the occupant's guard,
      // which refuses it for naming a different host. The version policy is in
      // the key for the same reason: a version-seeking "Install host" repair
      // that joined a queued liveness converge would inherit its
      // `--keep-installed` and report applied having moved nothing.
      `ensure:${force}:${versionPolicy}:${this.reprovisionCoalesceKeySuffix(intent)}`,
      "body-decides",
      async () => {
        const abandoned = await this.admitReprovision(intent);
        if (abandoned !== null) return abandoned;
        // Only a BACKGROUND converge obeys the sentinel. `admitReprovision`
        // has already cleared it for a user repair, so this cannot swallow
        // the click that asked for the host back.
        if (intent.kind === "background" && (await isHostRemovedByUser())) {
          this.windowsHandoffRetry.reset();
          return { kind: "ok", value: { running: false, version: null } };
        }
        if (await this.isTerminalHostRun()) {
          this.windowsHandoffRetry.reset();
          const outcome = await this.ensureOverTerminalRun();
          this.recordEnsureOutcome(outcome);
          return outcome;
        }
        // Background starts can bootstrap an absent host but only a fresh
        // opt-in permits even a withdrawn install to be replaced. Explicit
        // Doctor repairs retain their own version selection.
        const policy =
          intent.kind === "background" && versionPolicy === "keep-installed"
            ? intent.retry
              ? "retry"
              : "background"
            : versionPolicy;
        this.ensureFailureCode = null;
        if (await this.isPackagedMacOwned()) {
          const outcome = await this.convergeReadyPackagedMac(force, policy);
          this.recordEnsureOutcome(outcome);
          return outcome;
        }
        const host = await readRunningHostIdentity(this.layout);
        const automatic =
          intent.kind === "background" && !intent.retry && !force;
        const outcome = await this.windowsHandoffRetry.run(
          host,
          automatic,
          () =>
            this.convergeReadyCliOwned(force, policy, null, host?.pid ?? null),
        );
        this.recordEnsureOutcome(outcome);
        return outcome;
      },
    );
  }

  private observeRunningHostVersion(version: string): void {
    const target = this.windowsReopenTarget;
    if (target !== null && !isStrictlyNewerHostVersion(target, version)) {
      this.windowsReopenTarget = null;
      this.notifyStatusInputsChanged();
    }
    if (
      this.lastEnsureFailure !== null &&
      (this.lastEnsureFailure.code !== WINDOWS_HOST_REOPEN_REQUIRED.code ||
        !isHostVersionBelow(version, MINIMUM_HOST_VERSION))
    ) {
      this.windowsHandoffRetry.reset();
      this.lastEnsureFailure = null;
      this.notifyStatusInputsChanged();
    }
  }

  /**
   * `HostControllerStatus.lastEnsureFailure` from one ensure's outcome: an
   * `ok` clears it, a `failed` or `installed-not-converged` replaces it with
   * that outcome's message and the CLI code the start or ensure returned (or
   * `null` for a failure the CLI did not name), a deferral on another Windows
   * user's task or over a terminal run does the same, and every other
   * outcome - any other deferral,
   * a busy host - leaves it as it was. Failure messages are scrubbed before
   * logging; the window keeps the original message.
   */
  private recordEnsureOutcome(outcome: MutationOutcome<ConvergeReadyOk>): void {
    // Packaged Mac registration can fail in a takeover child, outside
    // classifyEnsureLikeError. Its typed outcome belongs to this ensure.
    const code =
      outcome.kind === "failed"
        ? (outcome.errorCode ?? this.ensureFailureCode)
        : this.ensureFailureCode;
    this.ensureFailureCode = null;
    if (outcome.kind === "ok") {
      this.lastEnsureFailure = null;
      return;
    }
    if (
      outcome.kind === "failed" ||
      outcome.kind === "installed-not-converged"
    ) {
      this.lastEnsureFailure = { message: outcome.message, code };
      log.warn("[host-controller] host ensure failed", {
        code,
        message: scrubSupportText(outcome.message),
      });
      return;
    }
    // A deferral is not a failure, but THESE are the whole answer to "why is
    // there no local host": a task that is not this account's holds the name
    // - another Windows user's, or one whose owner could not be confirmed,
    // each in its own words - or a host a person started in a terminal runs
    // and does not answer, and this app leaves it alone. The lifecycle card,
    // the readiness surface and this computer's host row read it from here;
    // the terminal run's clears once that host answers (`getStatus`).
    if (
      outcome.kind === "deferred" &&
      (code === SERVICE_TASK_NOT_OWNED_CODE ||
        code === HOST_NOT_SERVICE_RUN_CODE)
    ) {
      this.lastEnsureFailure = { message: outcome.message, code };
    }
  }

  /**
   * The coalesce-key fragment for a reprovision intent. A background job
   * collapses to one bucket; a user repair is bucketed by the host it names,
   * percent-encoded so a `:` inside a host id cannot split the key and make
   * two different targets look like one.
   */
  private reprovisionCoalesceKeySuffix(
    intent: LocalHostMutationIntent,
  ): string {
    return intent.kind === "background"
      ? intent.retry
        ? "retry"
        : "background"
      : `user-repair:${encodeURIComponent(intent.targetHostId)}`;
  }

  /**
   * The head-of-lane half of a user-driven reprovision: re-ask the identity
   * question the IPC handler asked before enqueueing, then clear the removal
   * sentinel so the reprovision is not swallowed by it.
   *
   * Returns an `abandoned` outcome to ABANDON the job, or `null` to proceed.
   * A background intent is always `null` and touches nothing - the background
   * paths are byte-for-byte what they were.
   */
  private async admitReprovision(
    intent: LocalHostMutationIntent,
  ): Promise<AbandonedByGuard | null> {
    const abandoned = await this.runLaneHeadGuard(intent);
    if (abandoned !== null) return abandoned;
    if (intent.kind === "background") return null;
    // Same rule as `installVersion`: an explicit reprovision means the person
    // wants the host back on this device, so the sentinel goes. This half is
    // what makes it a REPROVISION rather than merely a guarded mutation, and
    // it is why `freePortAndRestart` calls the guard directly instead: a
    // restart must keep the removed-by-user deferral.
    if (await isHostRemovedByUser()) {
      await this.clearRemoval();
    }
    return null;
  }

  /**
   * The guard half alone: re-ask the caller's identity question now that this
   * job owns the lane, and abandon if the answer changed while it waited.
   *
   * Separate from `admitReprovision` because a guarded mutation is not
   * necessarily a reprovision. `freePortAndRestart` needs exactly this and
   * none of the sentinel handling - it kills a recorded PID and frees a
   * recorded port, so running it against a host that was swapped in while it
   * queued would kill a process nobody named.
   */
  private async runLaneHeadGuard(
    intent: LocalHostMutationIntent,
  ): Promise<AbandonedByGuard | null> {
    const admission = await this.admitAtLaneHead(intent);
    return admission.kind === "abandoned" ? admission : null;
  }

  /**
   * `runLaneHeadGuard` that also keeps the host process a guard confirmed the
   * job for (`proceed-for-host`), for the one job that carries it to the step
   * that stops a host: `respawn`.
   */
  private async admitAtLaneHead(
    intent: LocalHostMutationIntent,
  ): Promise<
    | AbandonedByGuard
    | { readonly kind: "admitted"; readonly target: RestartTargetHost | null }
  > {
    if (intent.kind === "background") return { kind: "admitted", target: null };
    const verdict = await intent.guard();
    switch (verdict.kind) {
      case "abandon":
        return { kind: "abandoned", message: verdict.message };
      case "proceed":
        return { kind: "admitted", target: null };
      case "proceed-for-host":
        return { kind: "admitted", target: verdict.host };
    }
  }

  /**
   * Whether `target` is still the host `pid.json` publishes, or no live host
   * is published at all (`restartTargetStillCurrent`). The packaged-macOS
   * continuation's check; the CLI makes the same one for every other route.
   */
  private async restartTargetIsCurrent(
    target: RestartTargetHost,
  ): Promise<boolean> {
    const read = await readPidMetadataState(this.layout.pidMetadataFile);
    return restartTargetStillCurrent(
      target,
      read.kind === "parsed"
        ? {
            kind: "published",
            pid: read.snapshot.pid,
            startIdentity: read.startIdentity,
          }
        : read.kind === "absent"
          ? read
          : { kind: "unreadable" },
    );
  }

  private async streamEnsure(
    policy: EnsurePolicy,
    force: boolean,
    extras: readonly string[],
  ): Promise<unknown> {
    const applyUpdatePreference = policy === "background" || policy === "retry";
    const invocation = applyUpdatePreference
      ? await resolveBundledTraycerCliInvocation()
      : null;
    const args = ["host", "ensure", ...(force ? ["--force"] : [])];
    if (policy !== "pinned-minimum") args.push("--keep-installed");
    if (policy === "keep-installed" || policy === "retry")
      args.push("--desktop-retry-repair");
    if (applyUpdatePreference && !(await this.mayUpdateAutomatically(null))) {
      args.push("--desktop-preserve-installed");
    }
    return this.streamResolved([...args, ...extras], invocation);
  }

  private async convergeReadyCliOwned(
    force: boolean,
    policy: EnsurePolicy,
    carriedTarget: string | null,
    prePid: number | null,
  ): Promise<MutationOutcome<ConvergeReadyOk>> {
    const bundledHostArchive = await resolveWindowsBundledHostArchive();
    // `--keep-installed` and `--bundled` coexist: `--bundled` is only the
    // first-install source, so a viable install is kept and the archive is
    // used only when nothing is installed.
    let raw: unknown;
    try {
      raw = await this.streamEnsure(
        policy,
        force,
        bundledHostArchive !== null ? ["--bundled", bundledHostArchive] : [],
      );
    } catch (err) {
      await this.reloadAfterServiceCycleFailure();
      return carriedTarget === null
        ? this.classifyEnsureLikeError(err)
        : this.classifyApplyLikeError(err, "retry-with-force", carriedTarget);
    }
    const result = parseEnsureResult(raw);
    // A successful CLI call can still report a failed post-swap start. Surface
    // that failure so callers can distinguish it from a user removal.
    if (result.postSwapError !== null) {
      return this.failedAfterServiceCycle(
        `Host installed, but the background service failed to start after the swap: ${result.postSwapError}. Open Doctor or run 'traycer host doctor' to recover.`,
      );
    }
    if (result.action !== "noop") {
      const expectedInstallGeneration =
        result.runtimeVersion === null ? result.installGeneration : null;
      try {
        const readiness = await this.confirmActivationReadiness(
          prePid,
          result.runtimeVersion,
        );
        await this.stampIfNullRuntime(expectedInstallGeneration, readiness);
      } catch (err) {
        return this.failedAfterServiceCycle(err);
      }
    }
    if (!(await this.publishReachableHostSnapshot())) {
      return this.failedAfterServiceCycle(
        "Traycer Host became unavailable while ensure was being published - run `traycer host doctor` to recover.",
      );
    }
    return {
      kind: "ok",
      value: {
        running: true,
        version: result.runtimeVersion ?? result.version,
      },
    };
  }

  private async convergeReadyPackagedMac(
    force: boolean,
    policy: EnsurePolicy,
  ): Promise<MutationOutcome<ConvergeReadyOk>> {
    // START FIRST: an installed host that is down is started on the bytes it
    // has, and the CLI checks those bytes once it is up and published. The
    // check (`host ensure`) looks the installed version up in the signed
    // release feed, a network fetch that would otherwise stand between a cold
    // launch and its host. When the check installs other bytes - the installed
    // version was withdrawn - the host is restarted onto them below, as for any
    // bytes an ensure installs, so a withdrawn version serves until the check
    // answers. A forced or version-seeking converge, and a host with nothing
    // installed, keep the check first.
    if (
      !force &&
      policy !== "pinned-minimum" &&
      (await this.isInstalledHostDown())
    ) {
      return this.startInstalledHostThenEnsure(policy);
    }
    const prePid = (await readRunningHostIdentity(this.layout))?.pid ?? null;
    const ensure = await this.runPackagedMacBytesEnsure(force, policy);
    if (ensure.kind === "refused") return ensure.outcome;
    const result = ensure.result;
    // A no-op can leave only startup or a pending LaunchAgent revision to
    // finish. A missed probe is common while another holder is starting it.
    if (
      result.action === "noop" &&
      !force &&
      !(await this.hasPublishedBelowFloorHost())
    ) {
      const runningRuntimeVersion = await readRunningRuntimeVersion(
        this.layout,
        this.reachabilityProbe,
        null,
      );
      if (runningRuntimeVersion !== null) {
        const refreshed =
          await this.applyPendingLoginItemRevisionIfIdle("within-lane-job");
        if (refreshed !== null) return refreshed;
        return {
          kind: "ok",
          value: { running: true, version: runningRuntimeVersion },
        };
      }
      return this.startOrAwaitInstalledHost();
    }
    return this.activatePackagedMacAfterEnsure(force, result, prePid);
  }

  /**
   * The start-first order of {@link convergeReadyPackagedMac}: the check is
   * spawned once the start's register step has run (or the start has ended
   * without one) and runs alongside the host's boot. The start waits for
   * another holder of the update lock in this process, as it waits for one
   * in another process, and starts nothing if that holder left the host up.
   * Each outcome is the one the check-first order gives for the same ensure
   * answer:
   *
   * - a refused ensure reports its refusal; the host it could not check keeps
   *   running;
   * - an ensure that installed other bytes is followed by the activation cycle
   *   that restarts onto them, whose busy probe leaves a host with work in
   *   progress running - unless the reachable host already runs them: the
   *   check replaces a withdrawn version's bytes while that version is still
   *   being started, so a relaunch can already have brought them up;
   * - a no-op ensure leaves the start's outcome, and a host that went down
   *   meanwhile is started again, as the check-first order starts a host it
   *   finds down.
   */
  private async startInstalledHostThenEnsure(
    policy: Exclude<EnsurePolicy, "pinned-minimum">,
  ): Promise<MutationOutcome<ConvergeReadyOk>> {
    log.info(
      "[host-controller] starting the installed host before its bytes check",
    );
    const registered = Promise.withResolvers<void>();
    const start = this.activatePackagedMacForConverge(false, {
      kind: "start-installed",
      afterRegister: registered.resolve,
    });
    await Promise.race([
      registered.promise,
      start.then(
        () => undefined,
        () => undefined,
      ),
    ]);
    // Awaited before the start, so a start that throws still leaves no check
    // running once this job has ended.
    const ensure = await this.runPackagedMacBytesEnsure(false, policy);
    const started = await start;
    if (ensure.kind === "refused") return ensure.outcome;
    if (ensure.result.action !== "noop") {
      // A host already running the bytes the check installed - the start's
      // own retry or the service's relaunch brought them up - is not
      // restarted again, whatever the start itself answered.
      const version = await this.runningInstalledRuntimeVersion();
      if (version !== null && (await this.publishReachableHostSnapshot())) {
        return { kind: "ok", value: { running: true, version } };
      }
      return this.activatePackagedMacAfterEnsure(false, ensure.result, null);
    }
    if (
      started.kind === "deferred" &&
      started.message === HOST_NO_LONGER_DOWN.message
    ) {
      return this.awaitHostStartedElsewhere();
    }
    if (started.kind !== "ok") return started;
    const version = await readRunningRuntimeVersion(
      this.layout,
      this.reachabilityProbe,
      null,
    );
    return version === null
      ? this.startOrAwaitInstalledHost()
      : { kind: "ok", value: { running: true, version } };
  }

  private async startOrAwaitInstalledHost(): Promise<
    MutationOutcome<ConvergeReadyOk>
  > {
    const start = await this.activatePackagedMacForConverge(false, {
      kind: "start-installed",
      afterRegister: null,
    });
    return start.kind === "deferred" &&
      start.message === HOST_NO_LONGER_DOWN.message
      ? this.awaitHostStartedElsewhere()
      : start;
  }

  /**
   * Wait for the host that another holder or launchd started and publish it
   * before reporting success. If startup stalled and the host is down, try
   * one registration guarded by a fresh down check under the locks.
   */
  private async awaitHostStartedElsewhere(): Promise<
    MutationOutcome<ConvergeReadyOk>
  > {
    const readiness = await waitForHostReady(
      HOST_READY_TIMEOUT_MS,
      this.layout.pidMetadataFile,
      HOST_READY_POLL_MS,
      null,
    );
    if (readiness.ready && (await this.publishReachableHostSnapshot())) {
      return {
        kind: "ok",
        value: { running: true, version: readiness.version },
      };
    }
    if (await this.isInstalledHostDown()) {
      const recovery = await this.activatePackagedMacForConverge(false, {
        kind: "recover-down",
      });
      if (
        recovery.kind !== "deferred" ||
        recovery.message !== HOST_NO_LONGER_DOWN.message
      ) {
        return recovery;
      }
    }
    // A host can answer just after the readiness deadline or while the
    // fallback waited for the locks. Publish it before reporting success.
    const version = await readRunningRuntimeVersion(
      this.layout,
      this.reachabilityProbe,
      null,
    );
    if (version !== null && (await this.publishReachableHostSnapshot())) {
      return { kind: "ok", value: { running: true, version } };
    }
    return {
      kind: "failed",
      message:
        readiness.ready || version !== null
          ? "Traycer Host became unavailable while its startup was being published - run `traycer host doctor` to recover."
          : `Traycer Host did not start within ${HOST_READY_TIMEOUT_MS}ms (${readiness.reason}) - run \`traycer host doctor\` to recover.`,
      errorCode: null,
    };
  }

  /** The reachable host's runtime version when it is the installed one, else null. */
  private async runningInstalledRuntimeVersion(): Promise<string | null> {
    const [installed, runningRuntimeVersion] = await Promise.all([
      readDesktopHostInstallRecord(this.layout, null),
      readRunningRuntimeVersion(this.layout, this.reachabilityProbe, null),
    ]);
    return runningRuntimeVersion !== null &&
      runningRuntimeVersion === installed?.runtimeVersion
      ? runningRuntimeVersion
      : null;
  }

  /**
   * Installed, not answering, no supervisor alive or being admitted, and no
   * host process that could still answer: a host launchd is still booting (a
   * login start, a supervisor's relaunch) is not down, and the start's
   * register would boot it out. A `pid.json` left behind counts only once
   * its process is proven gone - a killed host's is, while a live host that
   * is slow to answer, or a record caught mid-write, keeps the check-first
   * order.
   */
  private async isInstalledHostDown(): Promise<boolean> {
    const [installed, runningRuntimeVersion, supervisor] = await Promise.all([
      readDesktopHostInstallRecord(this.layout, null),
      readRunningRuntimeVersion(this.layout, this.reachabilityProbe, null),
      this.supervisorRun.readSupervisorRunProvingAbsence(),
    ]);
    if (
      installed === null ||
      runningRuntimeVersion !== null ||
      supervisor === "in-motion" ||
      supervisor.state === "enforcing"
    )
      return false;
    if (supervisor.state === "not-running") return true;
    const published = await readRunningHostIdentity(this.layout);
    return published !== null && (await publishedHostProcessIsGone(published));
  }

  private async activatePackagedMacAfterEnsure(
    force: boolean,
    ensured: EnsureResultShape,
    prePid: number | null,
  ): Promise<MutationOutcome<ConvergeReadyOk>> {
    if (await this.macSwapRestartedHost(ensured, prePid)) {
      const version = await this.runningInstalledRuntimeVersion();
      if (version !== null) {
        return { kind: "ok", value: { running: true, version } };
      }
    }
    return this.activatePackagedMacForConverge(force, null);
  }

  /**
   * Whether the host the command stopped for its swap came back on the new
   * files. The command only asked launchd for that start. On `false` the
   * caller registers the login item again.
   */
  private async macSwapRestartedHost(
    swapped: Pick<
      ApplyResultShape,
      | "stoppedBeforeSwap"
      | "postSwapError"
      | "runtimeVersion"
      | "installGeneration"
    >,
    prePid: number | null,
  ): Promise<boolean> {
    if (!swapped.stoppedBeforeSwap || swapped.postSwapError !== null) {
      return false;
    }
    try {
      await this.completeServiceStart(
        prePid,
        swapped.runtimeVersion === null ? swapped.installGeneration : null,
        swapped.runtimeVersion,
        false,
      );
      return true;
    } catch (err) {
      log.warn(
        "[host-controller] the host did not come back after its files were replaced; registering the login item again",
        { err },
      );
      return false;
    }
  }

  /**
   * The published host's pid, or a refusal when macOS may not start that host
   * again after the swap stops it.
   */
  private async prepareMacSwap(): Promise<
    | { readonly kind: "ready"; readonly prePid: number | null }
    | {
        readonly kind: "failed";
        readonly message: string;
        readonly errorCode: null;
      }
  > {
    const published = await readRunningHostIdentity(this.layout);
    if (published === null || (await publishedHostProcessIsGone(published))) {
      return { kind: "ready", prePid: null };
    }
    return readHostLoginItemStatus() === "requires-approval"
      ? {
          kind: "failed",
          message: HOST_LOGIN_ITEM_APPROVAL_REQUIRED.message,
          errorCode: null,
        }
      : { kind: "ready", prePid: published.pid };
  }

  /** `host ensure --no-service-register`: the CLI installs bytes and registers nothing. */
  private async runPackagedMacBytesEnsure(
    force: boolean,
    policy: EnsurePolicy,
  ): Promise<
    | { readonly kind: "ran"; readonly result: EnsureResultShape }
    | {
        readonly kind: "refused";
        readonly outcome: MutationOutcome<ConvergeReadyOk>;
      }
  > {
    let raw: unknown;
    const ensureStartedMs = performance.now();
    try {
      raw = await this.streamEnsure(policy, force, ["--no-service-register"]);
    } catch (err) {
      return { kind: "refused", outcome: this.classifyEnsureLikeError(err) };
    }
    const result = parseEnsureResult(raw);
    log.info("[host-controller] host ensure ran", {
      action: result.action,
      ms: Math.round(performance.now() - ensureStartedMs),
    });
    return { kind: "ran", result };
  }

  /** The SMAppService register cycle that starts the host, then its version. */
  private async activatePackagedMacForConverge(
    force: boolean,
    downOnlyStart: DownOnlyMacStart | null,
  ): Promise<MutationOutcome<ConvergeReadyOk>> {
    const activation = await this.runLockedMacActivationCycle(
      force,
      "activate",
      true,
      false,
      null,
      downOnlyStart,
    );
    if (activation.kind !== "ok") {
      return activation as MutationOutcome<ConvergeReadyOk>;
    }
    const version = await readRunningRuntimeVersion(
      this.layout,
      this.reachabilityProbe,
      null,
    );
    if (version === null) {
      return this.failedAfterServiceCycle(
        "Traycer Host became unavailable while ensure was being published - run `traycer host doctor` to recover.",
      );
    }
    return {
      kind: "ok",
      value: { running: true, version },
    };
  }

  private classifyEnsureLikeError<T>(err: unknown): MutationOutcome<T> {
    // For `recordEnsureOutcome`, which runs once this ensure's job returns.
    const outcome = this.classifyApplyLikeError<T>(
      err,
      "retry-with-force",
      null,
    );
    this.ensureFailureCode =
      outcome.kind === "failed"
        ? outcome.errorCode
        : err instanceof TraycerCliError
          ? err.code
          : null;
    return outcome;
  }

  /**
   * All Desktop-owned CLI mutation routes terminate through this one table.
   * An update-attempt refusal is durable coordination evidence, never the
   * user-workload busy condition that a Force action can legitimately retry.
   */
  private classifyMutationSubprocessError<T>(
    err: unknown,
    workloadBusyContinuation: BusyContinuation,
  ): MutationOutcome<T> {
    if (err instanceof TraycerCliError) {
      if (err.code === CLI_LOCK_BUSY_CODE) return this.lockBusyOutcome<T>();
      if (err.code === HOST_UPDATE_ATTEMPT_ACTIVE_CODE) {
        return this.activeUpdateAttemptOutcome<T>(err.details);
      }
      if (err.code === HOST_NOT_SERVICE_RUN_CODE) {
        // The host is a person's `traycer host start` in a terminal, and the
        // CLI refused before touching it: this app does not stop, restart or
        // update over that run. A deferral, never `failed` (nothing is
        // wrong) and never `busy` (`--force` is refused the same way, so
        // there is no Force to offer).
        log.info("[host-controller] host mutation refused", {
          kind: this.mutationStatus?.kind ?? null,
          reason: "not-service-run",
          code: err.code,
        });
        return { kind: "deferred", message: HOST_NOT_SERVICE_RUN_MESSAGE };
      }
      if (err.code === HOST_RUN_UNCONFIRMED_CODE) {
        // The CLI found a supervisor record in a writer's hand and could not
        // tell a terminal run from the service's, so it touched nothing. A
        // moment later the record reads again.
        log.info("[host-controller] host mutation refused", {
          kind: this.mutationStatus?.kind ?? null,
          reason: "run-unconfirmed",
          code: err.code,
        });
        return { kind: "deferred", message: HOST_RUN_UNCONFIRMED_MESSAGE };
      }
      if (err.code === HOST_RESTART_TARGET_CHANGED_CODE) {
        // A restart bound to one host process found another published in its
        // place once the CLI held the lock, and stopped nothing.
        log.info("[host-controller] host mutation refused", {
          kind: this.mutationStatus?.kind ?? null,
          reason: "restart-target-changed",
          code: err.code,
        });
        return {
          kind: "deferred",
          message: HOST_RESTART_TARGET_CHANGED_MESSAGE,
        };
      }
      if (err.code === HOST_UNINSTALL_HOST_RUNNING_CODE) {
        if (
          err.details !== null &&
          typeof err.details === "object" &&
          "removalAdvice" in err.details
        ) {
          const advice = err.details.removalAdvice;
          if (isRemovalAdvice(advice))
            return { kind: "deferred", message: advice };
        }
        return {
          kind: "deferred",
          message: cliTurnedOffStartup(err)
            ? HOST_UNINSTALL_HOST_RUNNING_MESSAGE
            : "Couldn't check running sessions",
        };
      }
      if (err.code === SERVICE_TASK_NOT_OWNED_CODE) {
        // The host's Scheduled Task is not this account's - another Windows
        // user's, or one whose owner the CLI could not confirm - and the CLI
        // refused before touching it. A deferral for the same reasons as the
        // terminal run above: nothing is broken, and no Force changes it. The
        // CLI's own text is not relayed - an older one's could differ - and
        // no copy names an account; only a confirmed other owner is called
        // another user.
        const notOwnedReason = serviceTaskNotOwnedReason(err.details);
        log.info("[host-controller] host mutation refused", {
          kind: this.mutationStatus?.kind ?? null,
          reason:
            notOwnedReason === "other-owner"
              ? "service-task-not-owned"
              : "service-task-owner-unconfirmed",
          code: err.code,
        });
        return {
          kind: "deferred",
          message: serviceTaskNotOwnedMessage(notOwnedReason),
        };
      }
      if (err.code === HOST_BUSY_CODE) {
        // Keep busy distinct from failure so callers can defer without stopping
        // active work. The CLI also returns busy when it cannot verify idle
        // state.
        return this.hostBusyOutcome<T>(workloadBusyContinuation);
      }
      return {
        kind: "failed",
        message: isWindowsHandoffRefusal(err)
          ? WINDOWS_HANDOFF_RETRY
          : hostUpdateFailureMessage(err.code, err.message),
        errorCode: err.code,
      };
    }
    return { kind: "failed", message: describeError(err), errorCode: null };
  }

  // ---- stageLatest -----------------------------------------------------
  //
  // Download lane: independent of the mutation lane. Fires on every
  // successful registry refresh when comparable `latest > installed` OR a
  // stage already exists (the yank-heal reconcile arm runs even when
  // latest is equal/older/absent). Never starts a NEW download while a
  // mutation owns the host; re-kicked from `enqueueMutation`'s finally
  // once the mutation completes.

  stageLatest(): Promise<void> {
    if (this.stageLatestInFlight !== null) {
      return this.stageLatestInFlight;
    }
    const job = this.runStageLatest().finally(() => {
      if (this.stageLatestInFlight === job) {
        this.stageLatestInFlight = null;
      }
    });
    this.stageLatestInFlight = job;
    return job;
  }

  private async runStageLatest(): Promise<void> {
    if (this.mutationStatus !== null) {
      this.stageLatestPending = true;
      await this.mutationTail;
    }
    // A job may have entered the lane while this call was awaiting the old
    // tail. Wait until the actual lane is idle before deciding to start a
    // download, rather than relying on the status at submission time.
    if (this.mutationStatus !== null) {
      await this.runStageLatest();
      return;
    }
    await this.reconcileEligibleStage();
  }

  private async reconcileEligibleStage(): Promise<void> {
    if (await isHostRemovedByUser()) return;
    this.eligibleStage = null;
    this.updateCheckFailed = true;
    let staged = await readDesktopHostStagedRecord(this.layout, null);
    let snapshot: AvailableSnapshotShape;
    // THE INSTALL RECORD IS READ BEFORE THE REGISTRY REQUEST, because it is an
    // input to that request: an installed canonical `X.Y.Z-rc.N` follows its
    // own line with no saved preference, and a stable-only listing would not
    // even contain the candidates that follow implies. A missing or unreadable
    // record fails closed to stable-only (see `resolveHostChannelMode`).
    const installed = await readDesktopHostInstallRecord(this.layout, null);
    const installedVersion = installed?.version ?? null;
    const mode = resolveHostChannelMode({
      explicitPrerelease:
        DESKTOP_RELEASE_CHANNEL === "staging" || prereleaseUpdatesEnabled(),
      installedVersion,
    });
    // THE ORDINARY `--automatic` PATH IS CLOSED WHILE FOLLOWING A LINE.
    //
    // `host download --automatic` follows the manifest's stable `latest`
    // pointer, which RC releases never move and which can lag a line's stable
    // (installed `2.0.0-rc.1`, `2.0.0` published, `latest` still `1.9.0`) - so
    // falling through to it would stage a downgrade. The only builds this mode
    // may stage are the ones `resolveHostStageTarget` returns, pinned by exact
    // version: the newest stable on any line, or a later RC on the installed
    // line. A newer stable is therefore reached in one hop even when `latest`
    // has not caught up with it, and an RC on another line is never taken.
    const automaticStablePathOpen = mode !== "implicit-rc-line";
    try {
      snapshot = parseAvailableSnapshot(
        await this.runBundled<unknown>([
          "host",
          "available",
          "--json",
          ...(requiresPreReleaseListing({
            mode,
            stagedVersion: staged?.version ?? null,
          })
            ? ["--include-pre-releases"]
            : []),
        ]),
      );
    } catch (err) {
      log.debug("[host-controller] registry probe failed (silent)", {
        err: describeError(err),
      });
      if (staged?.stageId !== null && staged?.stageId !== undefined) {
        this.eligibleStage = {
          version: staged.version,
          fingerprint: encodeStageFingerprint(staged.stageId),
        };
      }
      return;
    }
    const latestVersion = latestVersionFromSnapshot(snapshot);
    if (latestVersion !== this.latestVersionCache) {
      this.latestVersionCache = latestVersion;
      this.notifyStatusInputsChanged();
    }
    if (!snapshot.valid) {
      if (staged?.stageId !== null && staged?.stageId !== undefined) {
        this.eligibleStage = {
          version: staged.version,
          fingerprint: encodeStageFingerprint(staged.stageId),
        };
        // An unparseable manifest leaves nothing to resolve a same-line
        // candidate from, so a follower has no admissible target here and the
        // `--automatic` repair would stage whatever `latest` names. The stage
        // above stays eligible either way; only the speculative refresh is
        // skipped.
        if (this.mutationStatus === null && automaticStablePathOpen) {
          await this.runDownloadLane(null);
        } else if (this.mutationStatus !== null) {
          this.stageLatestPending = true;
        }
      }
      return;
    }
    this.updateCheckFailed = false;
    // Resolve-then-pin: `--automatic` follows the manifest's stable `latest`
    // pointer, so it can reach neither a later RC on the installed line nor a
    // matching stable published while `latest` still lags. When this mode picks
    // a candidate, it is pinned by exact version instead. Downgrade- and
    // line-guarded inside; null means "nothing this mode may stage", which for
    // `stable-only`/`explicit-prerelease` hands over to `--automatic` and for
    // `implicit-rc-line` means no download at all.
    const downloadTarget = resolveHostStageTarget({
      mode,
      installedVersion,
      availableVersions: installableVersions(snapshot),
      stableLatest: this.latestVersionCache,
    });
    let migratedLegacyStage = false;
    if (staged?.stageId === null) {
      // Legacy archives predate the stage fingerprint used by the atomic
      // apply/purge handoff. Keep the signed bytes only long enough for the
      // normal automatic download path to replace them with a freshly
      // verified, fingerprinted stage; otherwise this valid update remains
      // permanently deferred because Desktop can neither apply nor purge it.
      //
      // A FOLLOWER REPAIRS FROM ITS OWN CANDIDATE OR NOT AT ALL: `--automatic`
      // here would repair the stage from the lagging `latest` pointer, so the
      // pinned candidate is used instead. With no such candidate the legacy
      // bytes are left alone - already unusable, and no worse for waiting -
      // rather than replaced by a build this mode may not select.
      //
      // The lane overloads `null` to mean "run `--automatic`", so the two cases
      // are spelled out rather than left to that overload: `repairWithAutomatic`
      // says WHICH lane, `repairPin` is the exact version when the automatic
      // lane is closed, and `null` is only ever passed when the automatic lane
      // is genuinely the one we want.
      const repairWithAutomatic = automaticStablePathOpen;
      const repairPin = repairWithAutomatic ? null : downloadTarget;
      if (repairWithAutomatic || repairPin !== null) {
        log.info(
          "[host-controller] replacing a legacy staged host without a handoff fingerprint",
          {
            version: staged.version,
            replacement: repairWithAutomatic ? "--automatic" : repairPin,
          },
        );
        await this.runDownloadLane(repairPin);
        migratedLegacyStage = true;
        staged = await readDesktopHostStagedRecord(this.layout, null);
      } else {
        // No newer replacement is available in this mode. Stop here to avoid
        // entering purge without a fingerprint and warning on every reconcile
        // about a healthy stage and registry.
        log.debug(
          "[host-controller] leaving an unpinned legacy stage in place: nothing newer this mode may stage",
          {
            version: staged.version,
            installedVersion,
            mode,
          },
        );
        return;
      }
    }
    const stageIsEligible =
      staged !== null &&
      staged.stageId !== null &&
      snapshot.valid &&
      snapshot.versions.some(
        (entry) => entry.version === staged?.version && entry.available,
      );
    if (staged !== null && !stageIsEligible) {
      const expectedStageFingerprint =
        staged.stageId === null ? null : encodeStageFingerprint(staged.stageId);
      if (expectedStageFingerprint === null) {
        // An attempted repair download failed to pin the stage. The intentional
        // leave-in-place case returns above.
        log.warn(
          "[host-controller] cannot purge an ineligible staged host: it carries no handoff fingerprint",
          { version: staged.version },
        );
        return;
      }
      try {
        const purge = parsePurgeStageResult(
          await this.runBundled<unknown>([
            "host",
            "purge-stage",
            "--expected-stage-fingerprint",
            expectedStageFingerprint,
          ]),
        );
        if (purge.outcome === "stage-fingerprint-mismatch") {
          log.info(
            "[host-controller] staged host changed before the yanked stage could be purged",
            { expectedStageFingerprint },
          );
          return;
        }
        if (purge.outcome !== "purged") {
          throw new Error("host purge-stage returned an invalid outcome");
        }
      } catch (err) {
        const classified = this.classifyMutationSubprocessError<void>(
          err,
          "retry-with-force",
        );
        if (classified.kind !== "deferred") {
          log.warn(
            "[host-controller] could not purge an ineligible staged host",
            { err: describeError(err) },
          );
          return;
        }
        log.info(
          "[host-controller] yielding ineligible-stage purge to host update authority",
          { message: classified.message },
        );
        // A withdrawn version can still belong to a waiting attempt.
        // Only the download executor can replace both together.
        const candidate = downloadTarget ?? this.latestVersionCache;
        if (
          !(err instanceof TraycerCliError) ||
          err.code !== HOST_UPDATE_ATTEMPT_ACTIVE_CODE ||
          !isPlainObject(err.details) ||
          err.details.phase !== "waiting-for-work" ||
          candidate === null ||
          !isStrictlyNewerHostVersion(candidate, staged.version)
        ) {
          return;
        }
      }
      staged = null;
    }
    // Work the `--automatic` lane would do: refresh an existing stage, or take
    // a stable release newer than the installed build. Both are gated on the
    // automatic path being open, so a follower whose line offers nothing simply
    // does not download - it never reaches `runDownloadLane(null)` and so can
    // never be handed another line's `latest`.
    const hasAutomaticStableWork =
      automaticStablePathOpen &&
      (staged !== null ||
        (this.latestVersionCache !== null &&
          installedVersion !== null &&
          isStrictlyNewerHostVersion(
            this.latestVersionCache,
            installedVersion,
          )));
    const needsDownload =
      !migratedLegacyStage &&
      (downloadTarget !== null || hasAutomaticStableWork);
    if (!needsDownload) {
      if (stageIsEligible && staged !== null && staged.stageId !== null) {
        this.eligibleStage = {
          version: staged.version,
          fingerprint: encodeStageFingerprint(staged.stageId),
        };
      }
      return;
    }
    // Fixup A6: re-check mutation state HERE, atomically with the decision
    // to start a download - `stageLatest`'s own `mutationStatus !== null`
    // guard only covers its SYNCHRONOUS entry. The registry probe above is
    // an async gap a mutation can start during; without this re-check a
    // download would still begin right after, violating "no new download
    // while a mutation is active."
    if (this.mutationStatus !== null) {
      this.stageLatestPending = true;
      return;
    }
    await this.runDownloadLane(downloadTarget);
    staged = await readDesktopHostStagedRecord(this.layout, null);
    const downloadedStageIsEligible =
      staged !== null &&
      staged.stageId !== null &&
      snapshot.valid &&
      snapshot.versions.some(
        (entry) => entry.version === staged?.version && entry.available,
      );
    if (
      downloadedStageIsEligible &&
      staged !== null &&
      staged.stageId !== null
    ) {
      this.eligibleStage = {
        version: staged.version,
        fingerprint: encodeStageFingerprint(staged.stageId),
      };
    }
  }

  private async runDownloadLane(explicitVersion: string | null): Promise<void> {
    const job = this.downloadTail.then(async () => {
      // This work may have sat behind another download. Check both gates at
      // execution time: a mutation can have started, or Remove Traycer can
      // have persisted its sentinel, while it was waiting.
      if (await isHostRemovedByUser()) return;
      if (this.mutationStatus !== null) {
        this.stageLatestPending = true;
        return;
      }
      const version = explicitVersion ?? this.latestVersionCache ?? "latest";
      this.downloadStatus = { version, progress: null, lastError: null };
      this.notifyStatusInputsChanged();
      const controller = new AbortController();
      this.downloadAbortController = controller;
      try {
        const args =
          explicitVersion !== null
            ? ["host", "download", explicitVersion]
            : ["host", "download", "--automatic"];
        await streamBundledTraycerCliJson<unknown>({
          args,
          authorizeParkReplacement: this.mayUpdateAutomatically,
          env: null,
          idleTimeoutMs: CLI_STREAM_IDLE_TIMEOUT_MS,
          // Let removeTraycer abort this download's CLI process.
          signal: controller.signal,
          onEvent: (event) => {
            if (event.type !== "progress" || this.downloadStatus === null)
              return;
            // Mi-1: the download watchdog (finding H) emits bare heartbeats -
            // progress events with all-null percent/bytes during a network
            // stall - purely to prove liveness. Projecting those verbatim
            // blanks an already-shown progress bar (e.g. 60% -> nothing -> 60%);
            // carry the last concrete value forward so a heartbeat holds the
            // bar and only a real number moves it.
            const priorDownloadProgress = this.downloadStatus.progress;
            this.downloadStatus = {
              ...this.downloadStatus,
              progress: {
                percent:
                  event.percent ?? priorDownloadProgress?.percent ?? null,
                bytes: event.bytes ?? priorDownloadProgress?.bytes ?? null,
                totalBytes:
                  event.totalBytes ?? priorDownloadProgress?.totalBytes ?? null,
              },
            };
          },
        });
      } catch (err) {
        if (!controller.signal.aborted) {
          const classified = this.classifyMutationSubprocessError<void>(
            err,
            "retry-with-force",
          );
          if (classified.kind === "deferred") {
            log.info(
              "[host-controller] download lane yielded to host update authority",
              { message: classified.message },
            );
            return;
          }
          const message = describeError(err);
          log.debug(
            "[host-controller] download lane failed (silent - fail-open)",
            { message },
          );
          await this.recordSilentCliFailure(
            "host download",
            explicitVersion ?? this.latestVersionCache,
            err,
          );
          this.downloadStatus =
            this.downloadStatus === null
              ? null
              : { ...this.downloadStatus, lastError: message };
        }
      } finally {
        if (this.downloadAbortController === controller) {
          this.downloadAbortController = null;
        }
        // Keep genuine errors visible to getStatus until the next download.
        // Success and cancellation clear the lane.
        if (
          this.downloadStatus !== null &&
          this.downloadStatus.lastError === null
        ) {
          this.downloadStatus = null;
        }
        this.notifyStatusInputsChanged();
      }
    });
    this.downloadTail = job;
    return job;
  }

  private abortInFlightDownload(): void {
    this.downloadAbortController?.abort();
  }

  private async awaitDownloadLaneIdle(): Promise<void> {
    await this.downloadTail;
  }

  /**
   * The outcome of a CLI `host apply` that changed nothing - nothing was
   * staged by the time it ran, or `--respect-hold` kept the deliberately-held
   * install instance. Reachable host => `ok` with `applied: false`, so the
   * launch reconcile can fall through to its activation arm. Unreachable host
   * => `installedNotConverged` (a failure), so the reconcile's ordinary
   * failed-apply recovery starts the installed bytes via a keep-installed
   * converge; that is how a held host that is DOWN gets started.
   */
  private async noOpApplyOutcome(
    appliedVersion: string,
  ): Promise<MutationOutcome<ApplyStagedOk>> {
    const runningRuntimeVersion = await readRunningRuntimeVersion(
      this.layout,
      this.reachabilityProbe,
      null,
    );
    if (runningRuntimeVersion === null) {
      return this.installedNotConverged(
        "The installed host was left unchanged (nothing to apply, or the installed version is deliberately held), but it is not reachable. Open Doctor or run 'traycer host doctor' to recover.",
      );
    }
    return {
      kind: "ok",
      value: { appliedVersion, runningActivated: true, applied: false },
    };
  }

  // ---- applyStaged -----------------------------------------------------

  applyStaged(
    trigger: ApplyStagedTrigger,
    force: boolean,
  ): Promise<ApplyStagedOutcome> {
    const applying = this.runApplyStaged(trigger, force);
    if (trigger === "manual") void this.olderHostUpdate.follow(applying);
    return applying;
  }

  followLaunchUpdate(outcome: GuardedMutationOutcome<unknown>): void {
    void this.olderHostUpdate.followLaunch(outcome);
  }

  private runApplyStaged(
    trigger: ApplyStagedTrigger,
    force: boolean,
  ): Promise<ApplyStagedOutcome> {
    // An apply restarts the host onto the staged bytes, whichever trigger
    // asked. Refused here as well as by `enqueueHostStart`, so a suspended
    // apply does not first wait on the preflight's download lane.
    if (this.automaticIntentsSuspended) {
      return Promise.resolve(this.hostStartSuspendedOutcome("apply"));
    }
    // Wait for any in-flight or due eligibility check before taking the lane so
    // a WAN download cannot block other mutations. If the registry is
    // unreachable, a signed stage with a stage ID can remain eligible. Yank is
    // curation. The minisign signature is the security boundary.
    return this.coalesceIntent<ApplyStagedOk>(
      `apply:${trigger}:${force}`,
      async () => {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          await this.awaitDownloadLaneIdle();
          await this.stageLatest();
          await this.awaitDownloadLaneIdle();

          const installed = await readDesktopHostInstallRecord(
            this.layout,
            null,
          );
          let staged = await readDesktopHostStagedRecord(this.layout, null);
          const installedBelowFloor = await this.hasPublishedBelowFloorHost();
          // `host download --automatic` refuses incomparable `local-*` installs
          // (`host install --from`) so background updates never clobber a local
          // build. When the user explicitly clicks "Update now" on a below-floor
          // `local-*` host, stage the latest registry release by exact version.
          if (
            trigger === "manual" &&
            this.eligibleStage === null &&
            staged === null &&
            installed !== null &&
            installedBelowFloor &&
            this.latestVersionCache !== null &&
            !compareHostVersions(this.latestVersionCache, installed.version)
              .comparable &&
            !isHostVersionBelow(this.latestVersionCache, MINIMUM_HOST_VERSION)
          ) {
            const requestedVersion = this.latestVersionCache;
            await this.runDownloadLane(requestedVersion);
            await this.awaitDownloadLaneIdle();
            staged = await readDesktopHostStagedRecord(this.layout, null);
            if (
              staged !== null &&
              staged.stageId !== null &&
              staged.version === requestedVersion
            ) {
              this.eligibleStage = {
                version: staged.version,
                fingerprint: encodeStageFingerprint(staged.stageId),
              };
            }
          }
          const eligibleStage = this.eligibleStage;
          const carriedVersion =
            trigger === "manual" ? await carriedHostVersion() : null;
          const carriedNewerThanInstalled =
            carriedVersion !== null &&
            (installed === null ||
              isStrictlyNewerHostVersion(carriedVersion, installed.version) ||
              (!compareHostVersions(carriedVersion, installed.version)
                .comparable &&
                (installed.runtimeVersion !== null
                  ? isStrictlyNewerHostVersion(
                      carriedVersion,
                      installed.runtimeVersion,
                    )
                  : installedBelowFloor &&
                    !isHostVersionBelow(
                      carriedVersion,
                      MINIMUM_HOST_VERSION,
                    ))));
          if (
            carriedVersion !== null &&
            carriedNewerThanInstalled &&
            (eligibleStage === null ||
              isStrictlyNewerHostVersion(
                carriedVersion,
                eligibleStage.version,
              )) &&
            ((eligibleStage === null && staged === null) ||
              this.latestVersionCache === null ||
              !isStrictlyNewerHostVersion(
                this.latestVersionCache,
                carriedVersion,
              ))
          ) {
            // `host ensure` asks this too, but only once it has unpacked the
            // whole carried archive.
            if (
              !force &&
              (await probeHostBusyVerdict(this.layout)) === "busy"
            ) {
              return this.hostBusyOutcome("retry-with-force");
            }
            return this.enqueueHostStart<MutationOutcome<ApplyStagedOk>>(
              "apply",
              `apply-carried:${carriedVersion}:${force}`,
              "defer",
              async () => {
                // A carried update must not delay a subsequent liveness ensure.
                this.windowsHandoffRetry.reset();
                // Explicit update: no --keep-installed or --respect-hold.
                const mac = await this.isPackagedMacOwned();
                if (mac) {
                  const swap = await this.prepareMacSwap();
                  if (swap.kind === "failed") return swap;
                }
                const outcome = mac
                  ? await this.convergeReadyPackagedMac(force, "pinned-minimum")
                  : await this.convergeReadyCliOwned(
                      force,
                      "pinned-minimum",
                      carriedVersion,
                      (await readRunningHostIdentity(this.layout))?.pid ?? null,
                    );
                if (outcome.kind !== "ok") return outcome;
                return {
                  kind: "ok",
                  value: {
                    applied: true,
                    appliedVersion: outcome.value.version ?? carriedVersion,
                    runningActivated: outcome.value.running,
                  },
                };
              },
            );
          }
          if (eligibleStage === null) {
            if (staged === null) {
              if (
                installed !== null &&
                !isHostVersionBelow(installed.version, MINIMUM_HOST_VERSION) &&
                (await this.isPackagedMacOwned()) &&
                (await this.hasPublishedBelowFloorHost())
              ) {
                // A previous apply placed the bytes and deferred the stop.
                // Retry activation even though there is no stage to apply now.
                const activation = await this.activateInstalled(force, false);
                if (activation.kind !== "ok") return activation;
                if (
                  !activation.value.activated &&
                  (await this.hasPublishedBelowFloorHost())
                ) {
                  return HOST_UPDATE_SHUTDOWN_DEFERRED;
                }
                return {
                  kind: "ok",
                  value: {
                    appliedVersion: installed.version,
                    runningActivated: activation.value.activated,
                    applied: false,
                  },
                };
              }
              return this.noOpApplyOutcome(installed?.version ?? "");
            }
            return {
              kind: "deferred",
              message:
                "The staged host could not be eligibility-checked. Try the update again when the registry is reachable.",
            };
          }

          const outcome = await this.enqueueHostStart<
            MutationOutcome<ApplyStagedOk>
          >(
            trigger === "launch" ? "launch-apply" : "apply",
            `apply:${trigger}:${force}`,
            "defer",
            async () => {
              if (trigger === "launch" && (await isHostRemovedByUser())) {
                return {
                  kind: "deferred",
                  message: HOST_REMOVED_BY_USER_MESSAGE,
                };
              }
              // A launch apply the CLI already parked for this stage - a
              // disabled task, or another user's - is not asked again - no
              // spawn - until the latch stops holding (a new stage, a
              // registration from this app, or its time bound). The update-ready
              // row shows why from the same latch. A person's Update now is not
              // a launch apply and never reads it.
              const parked =
                trigger === "launch"
                  ? standingHostUpdateParkLatch(
                      await readHostUpdateParkLatch(this.layout, null),
                      eligibleStage.fingerprint,
                      Date.now(),
                    )
                  : null;
              if (parked !== null) {
                log.debug(
                  "[host-controller] launch apply skipped: the CLI parked it for this stage",
                  { reason: parked.reason },
                );
                return {
                  kind: "deferred",
                  message: parkedUpdateNotice(parked.reason).message,
                };
              }
              // An implicit LAUNCH apply respects the hold under the CLI lock
              // (the desktop preflight in `runLaunchHostConvergeReconcile` can be
              // stale against a terminal downgrade that raced the staging
              // window). A `manual` "Update now" is explicit and always applies.
              return this.applyEligibleStage(
                force,
                eligibleStage,
                trigger === "launch"
                  ? { installed, stage: eligibleStage }
                  : null,
              );
            },
          );
          if (outcome.kind !== "stage-fingerprint-mismatch") return outcome;
        }
        return {
          kind: "deferred",
          message:
            "The staged host changed while the update was being applied. Retry to apply the current stage.",
        };
      },
    );
  }

  private async applyEligibleStage(
    force: boolean,
    stage: { readonly version: string; readonly fingerprint: string },
    launch: LaunchApply | null,
  ): Promise<ApplyStagedOutcome> {
    const respectHold = launch !== null;
    let outcome: StagedApplyCommandOutcome;
    try {
      const mac = await this.isPackagedMacOwned();
      const prePid = mac
        ? null
        : ((await readRunningHostIdentity(this.layout))?.pid ?? null);
      outcome = mac
        ? await this.applyStagedPackagedMac(force, stage, launch)
        : await this.applyStagedCliOwned(force, stage, launch, prePid);
    } catch (err) {
      // The lane turns this into `failed` only after it has left here.
      await this.concludeLastAttempt(
        stage.version,
        { kind: "failed", message: describeError(err), errorCode: null },
        false,
      );
      throw err;
    }
    if (outcome.kind === "activation-unconfirmed") {
      return respectHold
        ? { ...outcome.outcome, [LAUNCH_APPLY_RECOVERY_BLOCKED]: true }
        : outcome.outcome;
    }
    await this.concludeLastAttempt(
      stage.version,
      outcome,
      outcome.kind === "ok" &&
        outcome.value.applied &&
        outcome.value.runningActivated,
    );
    return outcome;
  }

  /**
   * The CLI's `host apply` recorded the bytes going in. What came of them is
   * updated here when Desktop observes readiness or handles the fallback
   * restart. Anything short of readiness is news only to a record still
   * waiting on it: what the command already settled stays.
   */
  private async concludeLastAttempt(
    targetVersion: string,
    outcome: MutationOutcome<unknown>,
    hostRunning: boolean,
  ): Promise<void> {
    const concluded = concludedOutcome(outcome, hostRunning);
    if (concluded === null) return;
    const recorded = await readHostUpdateLastAttempt(this.layout.rootDir);
    const waiting = waitingApply(recorded, targetVersion);
    if (concluded !== "complete" && waiting === null) return;
    await writeHostUpdateLastAttempt(
      this.layout.rootDir,
      {
        command: "host apply",
        // Who asked for the apply, which a person's own `host apply` may be.
        initiator: waiting?.initiator ?? "desktop",
        targetVersion,
        attemptId: null,
        code: null,
        outcome: concluded,
        message: outcome.kind === "ok" ? null : outcome.message,
      },
      log,
    );
  }

  /**
   * Publish the Desktop fallback diagnostic on paths where it owns reporting
   * a child error without a terminal line. Coded errors were already recorded.
   */
  private async recordSilentCliFailure(
    command: "host apply" | "host download",
    targetVersion: string | null,
    err: unknown,
  ): Promise<void> {
    if (err instanceof TraycerCliError && err.code !== null) return;
    await writeHostUpdateLastAttempt(
      this.layout.rootDir,
      {
        command,
        initiator: "desktop",
        targetVersion,
        attemptId: null,
        code: null,
        outcome: "failed",
        message: describeError(err),
      },
      log,
    );
  }

  private async failedStagedApplyCommand(
    err: unknown,
    stageVersion: string,
    respectHold: boolean,
  ): Promise<StagedApplyCommandOutcome> {
    if (
      respectHold &&
      (!(err instanceof TraycerCliError) || err.code === null)
    ) {
      // The child could have committed and started activation without reporting.
      return {
        kind: "activation-unconfirmed",
        outcome: this.classifyApplyLikeError<ApplyStagedOk>(
          err,
          "retry-with-force",
          stageVersion,
        ),
      };
    }
    await this.recordSilentCliFailure("host apply", stageVersion, err);
    return this.classifyApplyLikeError<ApplyStagedOk>(
      err,
      "retry-with-force",
      stageVersion,
    );
  }

  private async applyStagedCliOwned(
    force: boolean,
    stage: { readonly version: string; readonly fingerprint: string },
    launch: LaunchApply | null,
    prePid: number | null,
  ): Promise<StagedApplyCommandOutcome> {
    const respectHold = launch !== null;
    const expectedStageFingerprint = stage.fingerprint;
    let raw: unknown;
    try {
      raw = await this.streamBundledWithPrivateOption(
        [
          "host",
          "apply",
          "--expected-stage-fingerprint",
          expectedStageFingerprint,
          ...(force ? ["--force"] : []),
          ...(respectHold ? ["--respect-hold"] : []),
        ],
        ["--desktop-staged-target", stage.version],
        launch,
      );
    } catch (err) {
      // The apply's refusal over a service this account cannot start again
      // - the launch apply's park (`host apply --respect-hold`,
      // `HOST_UPDATE_SERVICE_UNSTARTABLE_EXIT_CODE`), or an Update now over
      // another user's task - stopped, swapped and wrote nothing: the update
      // is WAITING, not failed. It never reaches the failure table below.
      const unstartable = unstartableServiceRefusal(err);
      if (unstartable !== null) {
        return this.deferUpdateOverUnstartableService(
          expectedStageFingerprint,
          respectHold,
          unstartable,
        );
      }
      const outcome = await this.failedStagedApplyCommand(
        err,
        stage.version,
        respectHold,
      );
      await this.reloadAfterServiceCycleFailure();
      return outcome;
    }
    const result = parseApplyResult(raw);
    if (result.outcome === "stage-fingerprint-mismatch") {
      return {
        kind: "stage-fingerprint-mismatch",
        message: "The staged host changed after it was eligibility-checked.",
      };
    }
    if (result.outcome === "no-op") {
      return this.noOpApplyOutcome(result.installedVersion ?? "");
    }
    // An explicit apply (Update now, no `--respect-hold`) over a task its
    // owner disabled swaps the bytes and leaves the task off, so nothing
    // started the host - by design, not a failed start. The same for a task
    // that is not this account's, which the CLI never touches. Each says so
    // in its own words rather than as "the service was not started".
    if (result.postSwapWarningCode === SERVICE_REGISTRATION_DISABLED_CODE) {
      await clearHostUpdateParkLatch(this.layout);
      log.info(
        "[host-controller] host applied; the background service is disabled, so it was not started",
        { code: result.postSwapWarningCode },
      );
      return {
        kind: "deferred",
        message: HOST_UPDATED_SERVICE_DISABLED_MESSAGE,
      };
    }
    if (result.postSwapWarningCode === SERVICE_TASK_NOT_OWNED_CODE) {
      const notOwnedReason = serviceTaskNotOwnedReason(
        result.postSwapWarningDetails,
      );
      log.info(
        notOwnedReason === "other-owner"
          ? "[host-controller] host applied; the background service is owned by another user, so it was not started"
          : "[host-controller] host applied; the background service's owner could not be confirmed, so it was not started",
        { code: result.postSwapWarningCode },
      );
      return {
        kind: "deferred",
        message: serviceTaskNotOwnedMessage(notOwnedReason),
      };
    }
    if (isPlainObject(raw) && raw.postSwapDeferred === true) {
      return this.finishApplyHandoff(raw, result, respectHold);
    }
    if (result.postSwapError !== null) {
      return this.failedStagedApplyActivation(
        `Host bytes were applied, but the background service failed to start after the swap: ${result.postSwapError}. Open Doctor or run 'traycer host doctor' to recover.`,
        respectHold,
      );
    }
    // A CLI-owned apply can itself restart the supervisor. Readiness is
    // required for that cycle regardless of whether the committed record
    // needs a runtime CAS backfill; stamping is a separate null-runtime-only
    // concern.
    if (!result.runningActivated) {
      return this.failedStagedApplyActivation(
        "Host bytes were applied, but the background service was not started. Open Doctor or run 'traycer host doctor' to recover.",
        respectHold,
      );
    }
    return this.completeAppliedRestart(
      result,
      result.stoppedBeforeSwap ? prePid : null,
      result.runtimeVersion,
      respectHold,
    );
  }

  private async completeAppliedRestart(
    result: ApplyResultShape,
    previousPid: number | null,
    expectedRuntime: string | null,
    respectHold: boolean,
  ): Promise<StagedApplyCommandOutcome> {
    try {
      await this.completeServiceStart(
        previousPid,
        result.runtimeVersion === null ? result.installGeneration : null,
        expectedRuntime,
        false,
      );
    } catch (err) {
      if (isUpdateContention(err)) {
        return {
          kind: "activation-unconfirmed",
          outcome:
            err.code === CLI_LOCK_BUSY_CODE
              ? await this.deferredAfterServiceCycle<ApplyStagedOk>(
                  HOST_UPDATE_NOTICES.lockBusy,
                )
              : await this.failedAfterServiceCycle<ApplyStagedOk>(err),
        };
      }
      return this.failedStagedApplyActivation(describeError(err), respectHold);
    }
    return {
      kind: "ok",
      value: {
        appliedVersion: result.version ?? "",
        runningActivated: true,
        applied: true,
      },
    };
  }

  private async failedStagedApplyActivation(
    message: string,
    respectHold: boolean,
  ): Promise<ApplyStagedOutcome> {
    const outcome = await this.installedNotConverged<ApplyStagedOk>(message);
    return respectHold
      ? { ...outcome, [LAUNCH_APPLY_RECOVERY_BLOCKED]: true }
      : outcome;
  }

  private async applyStagedPackagedMac(
    force: boolean,
    stage: { readonly version: string; readonly fingerprint: string },
    launch: LaunchApply | null,
  ): Promise<StagedApplyCommandOutcome> {
    const respectHold = launch !== null;
    const expectedStageFingerprint = stage.fingerprint;
    const swap = await this.prepareMacSwap();
    if (swap.kind === "failed") return swap;
    let raw: unknown;
    try {
      raw = await this.streamBundledWithPrivateOption(
        [
          "host",
          "apply",
          "--no-service",
          "--expected-stage-fingerprint",
          expectedStageFingerprint,
          ...(force ? ["--force"] : []),
          ...(respectHold ? ["--respect-hold"] : []),
        ],
        ["--desktop-staged-target", stage.version],
        launch,
      );
    } catch (err) {
      return this.failedStagedApplyCommand(err, stage.version, respectHold);
    }
    const result = parseApplyResult(raw);
    if (result.outcome === "stage-fingerprint-mismatch") {
      return {
        kind: "stage-fingerprint-mismatch",
        message: "The staged host changed after it was eligibility-checked.",
      };
    }
    if (result.outcome === "no-op") {
      if (!force && !respectHold && (await this.hasPublishedBelowFloorHost())) {
        // The stage may have been consumed while the child waited for its lock.
        // The old host answering a probe does not activate the placed bytes.
        const installed = await readDesktopHostInstallRecord(this.layout, null);
        if (
          installed !== null &&
          !isHostVersionBelow(installed.version, MINIMUM_HOST_VERSION)
        ) {
          const activation =
            await this.activatePackagedMacFromReleasedHost(installed);
          if (activation.kind !== "ok") return activation;
          if (
            waitingApply(
              await readHostUpdateLastAttempt(this.layout.rootDir),
              installed.version,
            ) !== null
          ) {
            await this.concludeLastAttempt(
              installed.version,
              activation,
              activation.value.activated,
            );
          }
          return {
            kind: "ok",
            value: {
              appliedVersion: installed.version,
              applied: false,
              runningActivated: activation.value.activated,
            },
          };
        }
      }
      return this.noOpApplyOutcome(result.installedVersion ?? "");
    }
    if (
      isPlainObject(raw) &&
      raw.desktopActivationHandoff === "start-installed" &&
      result.installGeneration !== null
    ) {
      const activation = await this.runLockedMacActivationCycle(
        false,
        "activate",
        false,
        false,
        null,
        { kind: "after-swap", installGeneration: result.installGeneration },
      );
      if (activation.kind !== "ok")
        return { kind: "activation-unconfirmed", outcome: activation };
      return {
        kind: "ok",
        value: {
          applied: true,
          appliedVersion: result.version ?? "",
          runningActivated: activation.value.activated,
        },
      };
    }
    if (
      isPlainObject(raw) &&
      isPlainObject(raw.serviceLifecycle) &&
      raw.serviceLifecycle.macSwapAction === "leave-running"
    ) {
      return {
        kind: "ok",
        value: {
          applied: true,
          appliedVersion: result.version ?? "",
          runningActivated: false,
        },
      };
    }
    if (isPlainObject(raw) && "desktopActivationHandoff" in raw) {
      return this.finishApplyHandoff(raw, result, respectHold);
    }
    // Bytes are committed unconditionally at this point - any busy/failure
    // from here on is POST-COMMIT (continuation: "activate").
    if (await this.macSwapRestartedHost(result, swap.prePid)) {
      return {
        kind: "ok",
        value: {
          appliedVersion: result.version ?? "",
          runningActivated: true,
          applied: true,
        },
      };
    }
    if (respectHold && !result.stoppedBeforeSwap) {
      if (await isHostRemovedByUser()) {
        return { kind: "deferred", message: HOST_REMOVED_BY_USER_MESSAGE };
      }
      // A bytes-only result can try the strict CLI path once, bound to
      // the generation that the apply actually committed.
      const handoff =
        result.version !== null && result.installGeneration !== null
          ? await this.activatePackagedMacUnattended(
              result.version,
              result.installGeneration,
            )
          : null;
      if (
        handoff !== null &&
        handoff.kind !== "ok" &&
        handoff.kind !== "deferred"
      ) {
        return { kind: "activation-unconfirmed", outcome: handoff };
      }
      if (
        handoff?.kind === "deferred" &&
        handoff.message === HOST_REMOVED_BY_USER_MESSAGE
      ) {
        return handoff;
      }
      return {
        kind: "ok",
        value: {
          appliedVersion: result.version ?? "",
          runningActivated: handoff?.kind === "ok" && handoff.value.activated,
          applied: true,
        },
      };
    }
    const activation = await this.runLockedMacActivationCycle(
      force,
      "activate",
      false,
      false,
      null,
      null,
    );
    if (activation.kind !== "ok") {
      return activation as MutationOutcome<ApplyStagedOk>;
    }
    return {
      kind: "ok",
      value: {
        appliedVersion: result.version ?? "",
        runningActivated: activation.value.activated,
        applied: true,
      },
    };
  }

  // The swap committed. Only the generation-bound handoff can decide
  // whether the old service can be restarted, even if its owner changed.
  private async finishApplyHandoff(
    raw: Record<string, unknown>,
    result: ApplyResultShape,
    respectHold: boolean,
  ): Promise<StagedApplyCommandOutcome> {
    if (raw.desktopActivationHandoff === "removed-by-user") {
      return { kind: "deferred", message: HOST_REMOVED_BY_USER_MESSAGE };
    }
    if (raw.desktopActivationHandoff === "armed") {
      const target = readHostActivationTarget(raw.desktopActivationTarget);
      if (
        target !== null &&
        target.installGeneration === result.installGeneration
      ) {
        this.idleActivationHandoffListener?.(target);
        if (!respectHold) {
          return {
            kind: "deferred",
            message: HOST_UPDATE_NOTICES.restartWhenIdle,
          };
        }
      }
      if (respectHold) return IDLE_ACTIVATION_ARMED;
    }
    if (
      raw.desktopActivationHandoff === "failed" &&
      typeof raw.desktopActivationHandoffError === "string"
    ) {
      const notice = handoffDeferralNotice(raw);
      return {
        kind: "activation-unconfirmed",
        outcome:
          notice === null
            ? await this.installedNotConverged<ApplyStagedOk>(
                raw.desktopActivationHandoffError,
              )
            : await this.deferredAfterServiceCycle<ApplyStagedOk>(notice),
      };
    }
    const activated = raw.desktopActivationHandoff === "activated";
    if (activated && result.runtimeVersion === null) {
      // "Already running" can also report activated. Only a restart the
      // handoff drove can attest a fresh process for the runtime stamp.
      const previousPid = raw.desktopActivationPreviousPid;
      if (
        typeof previousPid !== "number" ||
        !Number.isSafeInteger(previousPid) ||
        previousPid <= 0 ||
        result.installGeneration === null ||
        result.version === null
      ) {
        return {
          kind: "activation-unconfirmed",
          outcome: await this.deferredAfterServiceCycle<ApplyStagedOk>(
            HOST_UPDATE_NOTICES.waitingToActivate,
          ),
        };
      }
      return this.completeAppliedRestart(
        result,
        previousPid,
        result.version,
        respectHold,
      );
    }
    if (activated) {
      const publication = await this.publishHandoffActivation();
      if (publication.kind !== "ok") {
        return { kind: "activation-unconfirmed", outcome: publication };
      }
    } else if (!respectHold || raw.postSwapDeferred === true) {
      return {
        kind: "activation-unconfirmed",
        outcome: await this.deferredAfterServiceCycle<ApplyStagedOk>(
          HOST_UPDATE_NOTICES.waitingToActivate,
        ),
      };
    }
    return {
      kind: "ok",
      value: {
        appliedVersion: result.version ?? "",
        applied: true,
        runningActivated: activated,
      },
    };
  }

  private classifyApplyLikeError<T>(
    err: unknown,
    continuation: BusyContinuation,
    targetVersion: string | null,
  ): MutationOutcome<T> {
    // Manual Update now can run either a carried ensure or staged apply
    // without going through convergeReady's recordEnsureOutcome. Publish
    // the same evidence for status subscribers and the guarded reopen IPC.
    if (isWindowsHandoffRefusal(err)) {
      this.lastEnsureFailure =
        targetVersion === null ? WINDOWS_HOST_REOPEN_REQUIRED : null;
      if (targetVersion !== null) this.windowsReopenTarget = targetVersion;
      this.notifyStatusInputsChanged();
      return {
        kind: "failed",
        message: WINDOWS_HOST_REOPEN_REQUIRED.message,
        errorCode: WINDOWS_HOST_REOPEN_REQUIRED.code,
      };
    }
    return this.classifyMutationSubprocessError(err, continuation);
  }

  /**
   * The CLI refused this stage's apply because this account cannot start the
   * service it would stop: `reason` says whether the task is disabled or
   * another user's. A launch apply (`respectHold`) latches it for the stage so
   * later launches skip the spawn (`host-update-park-latch.ts`); INFO here is
   * therefore once per stage, not once per launch. Resolves `deferred` with
   * the copy the update-ready row shows - never `failed`, never an "Update
   * failed". Neither the copy nor the log names an account.
   */
  private async deferUpdateOverUnstartableService<T>(
    stageFingerprint: string,
    respectHold: boolean,
    reason: HostUpdateParkReason,
  ): Promise<MutationOutcome<T>> {
    if (respectHold) {
      await writeHostUpdateParkLatch(this.layout, {
        stageFingerprint,
        reason,
        latchedAtMs: Date.now(),
      });
    }
    const notice = parkedUpdateNotice(reason);
    log.info(
      reason === "disabled"
        ? "[host-controller] host update deferred: the background service is disabled"
        : reason === "not-owned"
          ? "[host-controller] host update deferred: the background service is owned by another user"
          : "[host-controller] host update deferred: the background service's owner could not be confirmed",
      { code: notice.code, latched: respectHold },
    );
    return { kind: "deferred", message: notice.message };
  }

  // ---- activateInstalled -------------------------------------------------

  private pendingIdleActivation: Promise<IdleHandoffOutcome | null> | null =
    null;

  private idleActivationHandoffListener:
    | ((target: BoundIdleTarget) => void)
    | null = null;

  onIdleActivationHandoff(
    listener: (target: BoundIdleTarget) => void,
  ): () => void {
    this.idleActivationHandoffListener = listener;
    return () => {
      if (this.idleActivationHandoffListener === listener)
        this.idleActivationHandoffListener = null;
    };
  }

  armIdleActivation(): Promise<IdleHandoffOutcome | null> {
    if (this.pendingIdleActivation === null) {
      this.pendingIdleActivation = this.requestIdleActivation().finally(() => {
        this.pendingIdleActivation = null;
      });
    }
    return this.pendingIdleActivation;
  }

  async readIdleActivationPark(
    target: BoundIdleTarget,
  ): Promise<BoundIdlePark> {
    if (await isHostRemovedByUser()) return { kind: "gone" };
    // `gone` ends the bound retry for good, so absence has to be proven: a
    // record that lands between the failed open and the look after it is
    // `wait`, read again on the next tick.
    const read = await readUpdateAttemptRecordProvingAbsence(
      this.layout.rootDir,
    );
    if (read.kind === "absent") return { kind: "gone" };
    if (read.kind !== "valid") return { kind: "wait" };
    const { value } = read;
    if (
      value.attemptId !== target.attemptId ||
      value.execution === "terminal" ||
      value.claim?.installGeneration !== target.installGeneration
    )
      return { kind: "gone" };
    if (
      value.phase !== "waiting-to-activate" ||
      value.execution !== "parked" ||
      value.continuation !== "activate"
    )
      return { kind: "wait" };
    const installed = await readDesktopHostInstallRecord(this.layout, null);
    if (installed === null) return { kind: "wait" };
    if (
      attestedInstallGenerationFromDisk(installed) !== target.installGeneration
    ) {
      return { kind: "gone" };
    }
    const published = await readPidMetadataState(this.layout.pidMetadataFile);
    const origin =
      published.kind === "parsed" &&
      published.startIdentity !== null &&
      (await getPublishedProcessIdentityVerdict(
        published.snapshot.pid,
        published.startIdentity,
      )) === "current"
        ? {
            pid: published.snapshot.pid,
            startIdentity: published.startIdentity,
          }
        : null;
    return {
      kind: "parked",
      origin,
      target: {
        ...target,
        generation: value.generation,
        sequence: value.sequence,
      },
    };
  }

  activateIdleHandoffWhenIdle(
    target: BoundIdleTarget,
    origin: RestartTargetHost,
  ): Promise<MutationOutcome<ActivateInstalledOk>> {
    return this.activateIdleHandoffAtPosition(target, false, false, origin);
  }

  private requestIdleActivation(): Promise<IdleHandoffOutcome | null> {
    const unsupported: IdleHandoffOutcome = {
      kind: "ok",
      value: { activated: false },
    };
    return this.enqueueHostStart<IdleHandoffOutcome>(
      "activate",
      "activate:when-idle",
      "defer",
      async () => {
        if (await isHostRemovedByUser()) {
          return { kind: "deferred", message: HOST_REMOVED_BY_USER_MESSAGE };
        }
        if (!(await this.isPackagedMacOwned())) return unsupported;
        const installed = await readDesktopHostInstallRecord(this.layout, null);
        if (installed === null) return unsupported;
        return (
          (await this.submitIdleActivation(
            installed.version,
            attestedInstallGenerationFromDisk(installed),
            false,
          )) ?? unsupported
        );
      },
    ).then((result) => (result === unsupported ? null : result));
  }

  private async activatePackagedMacFromReleasedHost(
    installed: DesktopHostInstallRecord,
  ): Promise<IdleHandoffOutcome> {
    // The handoff takes the mutation lock and owns the stop through relaunch.
    // A refused handoff leaves launchd alone.
    const handoff = await this.activatePackagedMacUnattended(
      installed.version,
      attestedInstallGenerationFromDisk(installed),
    );
    return handoff !== null &&
      (handoff.kind !== "ok" || handoff.value.activated)
      ? handoff
      : HOST_UPDATE_SHUTDOWN_DEFERRED;
  }

  private async activatePackagedMacUnattended(
    version: string,
    installGeneration: string,
  ): Promise<IdleHandoffOutcome | null> {
    const handoff = await this.submitIdleActivation(
      version,
      installGeneration,
      true,
    );
    if (handoff?.activationTarget !== undefined) {
      this.idleActivationHandoffListener?.(handoff.activationTarget);
    }
    return handoff?.kind === "ok" && handoff.value.activated
      ? this.publishHandoffActivation()
      : handoff;
  }

  private async publishHandoffActivation(): Promise<IdleHandoffOutcome> {
    try {
      if (await this.publishReachableHostSnapshot()) {
        return { kind: "ok", value: { activated: true } };
      }
    } catch (err) {
      return this.installedNotConverged(describeError(err));
    }
    return this.installedNotConverged(
      "Traycer Host became unavailable while activation was being published - run `traycer host doctor` to recover.",
    );
  }

  private async submitIdleActivation(
    version: string,
    installGeneration: string,
    requireCooperativeStop: boolean,
  ): Promise<IdleHandoffOutcome | null> {
    if (await isHostRemovedByUser()) {
      return { kind: "deferred", message: HOST_REMOVED_BY_USER_MESSAGE };
    }
    try {
      const result = await this.streamBundled<unknown>([
        "host",
        "activation-handoff",
        "--target-version",
        version,
        "--expected-install-generation",
        installGeneration,
        ...(requireCooperativeStop ? ["--require-cooperative-stop"] : []),
      ]);
      if (!isPlainObject(result)) return null;
      switch (result.outcome) {
        case "removed-by-user":
          return { kind: "deferred", message: HOST_REMOVED_BY_USER_MESSAGE };
        case "unsupported":
          return null;
        case "armed": {
          const target = readHostActivationTarget(result.target);
          if (
            target !== null &&
            target.installGeneration === installGeneration
          ) {
            return { ...IDLE_ACTIVATION_ARMED, activationTarget: target };
          }
          return requireCooperativeStop ? null : IDLE_ACTIVATION_ARMED;
        }
        case "activated":
        case "nothing-to-do":
          return {
            kind: "ok",
            value: { activated: result.outcome === "activated" },
          };
      }
      return null;
    } catch (err) {
      if (
        err instanceof TraycerCliError &&
        isPlainObject(err.details) &&
        (err.details.commanderCode === "commander.unknownCommand" ||
          (requireCooperativeStop &&
            err.details.commanderCode === "commander.unknownOption" &&
            err.message.includes("--require-cooperative-stop")))
      ) {
        return null;
      }
      return this.classifyApplyLikeError(err, "activate", null);
    }
  }

  async withdrawAutomaticApply(hostId: string): Promise<void> {
    try {
      if ((await readLastKnownLocalHostId(this.layout)) !== hostId) return;
      const read = await readUpdateAttemptRecord(this.layout.rootDir);
      if (read.kind !== "valid") return;
      const park = read.value;
      if (
        park.phase !== "waiting-for-work" ||
        park.trigger !== "automatic" ||
        park.continuation !== "resume-apply" ||
        park.claim === undefined
      )
        return;
      const cancelled = await this.deferPark(
        park,
        park.claim.installGeneration,
        "automatic-apply",
      );
      if (cancelled) this.windowsHandoffRetry.reset();
    } catch (err) {
      // The policy save has already succeeded.
      log.warn(
        "[host-controller] could not withdraw a waiting automatic update",
        { err },
      );
    }
  }

  async deferIdleActivation(
    target: Extract<HostActivationDeferTarget, { readonly kind: "host" }>,
  ): Promise<boolean> {
    return this.deferPark(target, target.installGeneration, "activate");
  }

  private async deferPark(
    target: HostUpdateAttemptIdentity,
    installGeneration: string,
    mode: "activate" | "automatic-apply",
  ): Promise<boolean> {
    try {
      const result = await this.runBundled<unknown>([
        "host",
        "activation-defer",
        "--attempt",
        target.attemptId,
        "--generation",
        String(target.generation),
        "--sequence",
        String(target.sequence),
        "--expected-install-generation",
        installGeneration,
        ...(mode === "automatic-apply" ? ["--automatic-apply"] : []),
      ]);
      return isPlainObject(result) && result.outcome === "cancelled";
    } catch (err) {
      if (
        err instanceof TraycerCliError &&
        (err.code === "E_CLI_LOCK_BUSY" ||
          err.code === "E_HOST_UPDATE_ATTEMPT_ACTIVE")
      ) {
        return false;
      }
      throw err;
    }
  }

  activateIdleHandoff(
    target: Extract<HostActivationDeferTarget, { readonly kind: "host" }>,
    force: boolean,
  ): Promise<MutationOutcome<ActivateInstalledOk>> {
    return this.activateIdleHandoffAtPosition(target, force, true, null);
  }

  private activateIdleHandoffAtPosition(
    target: Extract<HostActivationDeferTarget, { readonly kind: "host" }>,
    force: boolean,
    allowRepark: boolean,
    origin: RestartTargetHost | null,
  ): Promise<MutationOutcome<ActivateInstalledOk>> {
    return this.enqueueHostStart<MutationOutcome<ActivateInstalledOk>>(
      "activate",
      JSON.stringify([
        "activate",
        target.attemptId,
        target.generation,
        target.sequence,
        force,
        allowRepark,
        origin?.pid,
        origin?.startIdentity,
      ]),
      "defer",
      async () => {
        if (await isHostRemovedByUser()) {
          return { kind: "deferred", message: HOST_REMOVED_BY_USER_MESSAGE };
        }
        const read = await readUpdateAttemptRecord(this.layout.rootDir);
        if (
          read.kind !== "valid" ||
          read.value.claim?.installGeneration !== target.installGeneration ||
          read.value.attemptId !== target.attemptId ||
          read.value.phase !== "waiting-to-activate"
        )
          return { kind: "ok", value: { activated: false } };
        const samePosition =
          read.value.generation === target.generation &&
          read.value.sequence === target.sequence;
        // A non-force attempt can re-park while opening its busy dialog.
        // Force is still for this attempt and install, fenced to the new
        // position when invoking the bound activation.
        if (
          !samePosition &&
          (!force || !allowRepark || read.value.generation <= target.generation)
        )
          return { kind: "ok", value: { activated: false } };
        try {
          // Explicit restarts also need to exclude the previous process
          // from readiness. Only the idle monitor binds the CLI stop to it.
          const before =
            origin === null
              ? await readPidMetadataState(this.layout.pidMetadataFile)
              : null;
          const result = await this.streamBundled<unknown>([
            "host",
            "update",
            "--intent",
            "activate",
            "--expect-attempt",
            target.attemptId,
            "--expect-generation",
            String(read.value.generation),
            "--expect-sequence",
            String(read.value.sequence),
            "--release",
            read.value.targetVersion,
            ...(force ? ["--force"] : []),
            ...(origin === null
              ? []
              : [
                  "--require-cooperative-stop",
                  "--expect-origin-pid",
                  String(origin.pid),
                  "--expect-origin-start-identity",
                  origin.startIdentity,
                ]),
          ]);
          const lifecycle = isPlainObject(result)
            ? result.serviceLifecycle
            : null;
          const activated =
            isPlainObject(lifecycle) && lifecycle.postSwapAction === "restart";
          if (activated) {
            const installed = await readDesktopHostInstallRecord(
              this.layout,
              null,
            );
            if (
              installed === null ||
              installed.version !== read.value.targetVersion ||
              attestedInstallGenerationFromDisk(installed) !==
                target.installGeneration
            ) {
              return { kind: "ok", value: { activated: false } };
            }
            // The CLI can verify the catalog version even when the archive
            // omitted its runtime. Only the replacement can supply that stamp.
            if (installed.runtimeVersion === null) {
              if (before?.kind === "indeterminate") {
                return this.deferredAfterServiceCycle<ActivateInstalledOk>(
                  HOST_UPDATE_NOTICES.waitingToActivate,
                );
              }
              const previousPid =
                origin?.pid ??
                (before?.kind === "parsed" ? before.snapshot.pid : null);
              try {
                await this.completeServiceStart(
                  previousPid,
                  target.installGeneration,
                  installed.version,
                  false,
                );
              } catch (err) {
                return this.failedAfterServiceCycle<ActivateInstalledOk>(err);
              }
            } else {
              return this.publishHandoffActivation();
            }
          }
          return { kind: "ok", value: { activated } };
        } catch (err) {
          if (
            origin !== null &&
            err instanceof TraycerCliError &&
            isPlainObject(err.details) &&
            (err.details.reason === "refused-attempt-moved" ||
              err.details.reason === "refused-origin-changed" ||
              err.details.reason === "refused-origin-service-unstartable")
          ) {
            return { kind: "ok", value: { activated: false } };
          }
          return this.classifyApplyLikeError(err, "activate", null);
        }
      },
    );
  }

  activateInstalled(
    force: boolean,
    // When false, activate the installed bytes only and NEVER promote a ready
    // newer stage, even when `updateReady` is true. The implicit launch
    // reconcile passes false for EVERY launch activation: otherwise this
    // method's "ready update supersedes activation debt" branch is an INDIRECT
    // apply, and a stage that becomes ready across its internal `stageLatest()`
    // could revert a deliberately-held downgrade (a held host with activation
    // debt and no stage at the first sample reads `updateReady === false`). A
    // known-ready update is applied by the launch reconcile's own
    // `applyStaged("launch")` branch under the CLI `--respect-hold` guard.
    // Explicit callers (the GUI activate/Update click) pass true and keep that
    // supersede-debt optimisation. Part of the coalesce/lane key so an implicit
    // and an explicit activation never collapse into one job.
    promoteReadyStage: boolean,
  ): Promise<MutationOutcome<ActivateInstalledOk>> {
    const handoff = this.pendingIdleActivation;
    if (force && handoff !== null) {
      // The lane owns the handoff through the child result. A later Force
      // can continue only the park acknowledged by that child.
      return handoff.then((outcome) => {
        if (outcome === null)
          return this.activateInstalledNow(force, promoteReadyStage);
        return outcome.activationTarget === undefined
          ? outcome
          : this.activateIdleHandoffAtPosition(
              outcome.activationTarget,
              force,
              false,
              null,
            );
      });
    }
    return this.activateInstalledNow(force, promoteReadyStage);
  }

  private activateInstalledNow(
    force: boolean,
    promoteReadyStage: boolean,
  ): Promise<MutationOutcome<ActivateInstalledOk>> {
    // An activation restarts the host, whoever asked. Refused here as well
    // as by `enqueueHostStart`, so a suspended activation does not first wait
    // on the preflight's download lane.
    if (this.automaticIntentsSuspended) {
      return Promise.resolve(this.hostStartSuspendedOutcome("activate"));
    }
    // Fixup A6: reconcile BEFORE entering the exclusive mutation lane, same
    // reasoning as `applyStaged` - determining whether a ready update
    // supersedes activation debt needs fresh `updateReady` state, and
    // fetching it must never hold the lane hostage across a WAN download.
    return this.coalesceIntent<ActivateInstalledOk>(
      `activate:${force}:${promoteReadyStage}`,
      async () => {
        // Match `applyStaged`'s at-most-once freshness retry: the first
        // fingerprint can be invalidated by a replacement stage after the
        // off-lane eligibility pass. Re-check outside the mutation lane,
        // never by reusing stale stage state under the exclusive lock.
        for (let attempt = 0; attempt < 2; attempt += 1) {
          await this.awaitDownloadLaneIdle();
          await this.stageLatest();
          await this.awaitDownloadLaneIdle();

          const outcome = await this.enqueueHostStart<
            MutationOutcome<ActivateInstalledOk>
          >(
            "activate",
            `activate:${force}:${promoteReadyStage}`,
            "defer",
            async () => {
              if (await isHostRemovedByUser()) {
                return {
                  kind: "deferred",
                  message: HOST_REMOVED_BY_USER_MESSAGE,
                };
              }
              // A ready update supersedes activation debt - prevents the
              // restart-old -> stamp -> restart-new double cycle. The reconcile
              // already ran above; this only re-reads the (now-fresh) state and
              // performs the apply/activate choreography, no further download.
              // Skipped entirely when `promoteReadyStage` is false (a held host):
              // the caller wants the installed bytes activated, never the stage.
              const installed = await readDesktopHostInstallRecord(
                this.layout,
                null,
              );
              const staged = await readDesktopHostStagedRecord(
                this.layout,
                null,
              );
              if (
                promoteReadyStage &&
                deriveUpdateReady(
                  installed?.version ?? null,
                  staged?.version ?? null,
                )
              ) {
                const eligibleStage = this.eligibleStage;
                if (eligibleStage === null) {
                  return {
                    kind: "deferred",
                    message:
                      "The staged host could not be eligibility-checked. Try the update again when the registry is reachable.",
                  };
                }
                // `respectHold: false` - this promotion is reached only via the
                // explicit IPC activate/Update path. Every launch activation
                // passes `promoteReadyStage: false`, so this branch never runs
                // implicitly, and a known-ready update at launch goes through the
                // reconcile's own `applyStaged("launch")` guarded by --respect-hold.
                const applied = await this.applyEligibleStage(
                  force,
                  eligibleStage,
                  null,
                );
                if (applied.kind === "stage-fingerprint-mismatch") {
                  return applied;
                }
                return applied.kind === "ok"
                  ? {
                      kind: "ok",
                      value: { activated: applied.value.runningActivated },
                    }
                  : applied;
              }
              if (await this.isPackagedMacOwned()) {
                if (!force && !promoteReadyStage) {
                  const handoff =
                    installed === null
                      ? null
                      : await this.activatePackagedMacUnattended(
                          installed.version,
                          attestedInstallGenerationFromDisk(installed),
                        );
                  return handoff ?? { kind: "ok", value: { activated: false } };
                }
                return this.runLockedMacActivationCycle(
                  force,
                  "activate",
                  false,
                  false,
                  null,
                  null,
                );
              }
              return this.activateInstalledCliOwned(force);
            },
          );
          if (outcome.kind !== "stage-fingerprint-mismatch") {
            // An activation that went busy finishes on a later try like this
            // one, which is the only word its apply's record ever gets.
            const installed = await readDesktopHostInstallRecord(
              this.layout,
              null,
            );
            const recorded = await readHostUpdateLastAttempt(
              this.layout.rootDir,
            );
            if (
              installed !== null &&
              waitingApply(recorded, installed.version) !== null
            ) {
              await this.concludeLastAttempt(
                installed.version,
                outcome,
                outcome.kind === "ok" && outcome.value.activated,
              );
            }
            return outcome;
          }
        }
        return {
          kind: "deferred",
          message:
            "The staged host changed while activation was being applied. Retry to apply the current stage.",
        };
      },
    );
  }

  private async activateInstalledCliOwned(
    force: boolean,
  ): Promise<MutationOutcome<ActivateInstalledOk>> {
    const record = await readDesktopHostInstallRecord(this.layout, null);
    if (record === null) {
      return { kind: "failed", message: "No host installed.", errorCode: null };
    }
    const prePid = (await readRunningHostIdentity(this.layout))?.pid ?? null;
    // `--defer-if-parked`, as every other desktop restart passes it. Without
    // it a record whose activation belongs to its own continuation
    // (`applying`, `preparing` to activate, `waiting-to-activate`) takes
    // `host restart`'s stop-only branch: the host is stopped and nothing
    // relaunches it, and with no executor running the only starts left judge
    // the park as the supervisor's relaunch does - which refuses `applying`
    // and a `waiting-to-activate` whose claim no longer matches. This runs
    // automatically at launch whenever activation debt is seen, so it was a
    // host stopped by the desktop itself with nothing left to start it.
    // `force` is the user's explicit Force after a busy refusal (the
    // `"activate"` busy continuation), so it passes `--force`: a plain
    // `host restart` refuses a busy host on Windows as on packaged macOS, and
    // the Force would only be refused again.
    return this.runCliRecoveryServiceCycle(
      force
        ? ["host", "restart", "--force", "--defer-if-parked"]
        : ["host", "restart", "--if-idle", "--defer-if-parked"],
      prePid,
    );
  }

  // ---- installVersion (pins) ---------------------------------------------

  installVersion(
    pin: string,
    force: boolean,
  ): Promise<MutationOutcome<InstallVersionOk>> {
    return this.enqueueHostStart<MutationOutcome<InstallVersionOk>>(
      "install",
      `install:${pin}:${force}`,
      "defer",
      async () => {
        // Explicit reinstall clears the removed-by-user sentinel (host-
        // removal-state.ts: "Cleared by an explicit reinstall").
        if (await isHostRemovedByUser()) {
          await this.clearRemoval();
        }
        if (await this.isPackagedMacOwned()) {
          return this.installVersionPackagedMac(pin, force);
        }
        return this.installVersionCliOwned(pin, force);
      },
    );
  }

  private async installVersionCliOwned(
    pin: string,
    force: boolean,
  ): Promise<MutationOutcome<InstallVersionOk>> {
    const prePid = (await readRunningHostIdentity(this.layout))?.pid ?? null;
    let raw: unknown;
    try {
      raw = await this.streamBundled<unknown>(
        force
          ? ["host", "install", "--release", pin]
          : ["host", "install", "--release", pin, "--if-idle"],
      );
    } catch (err) {
      await this.reloadAfterServiceCycleFailure();
      return this.classifyApplyLikeError(err, "retry-with-force", pin);
    }
    const result = parseInstallResult(raw);
    if (result.postSwapAction !== null && result.postSwapAction !== "none") {
      try {
        const readiness = await this.confirmActivationReadiness(
          prePid,
          result.runtimeVersion,
        );
        await this.stampIfNullRuntime(
          result.runtimeVersion === null ? result.installGeneration : null,
          readiness,
        );
      } catch (err) {
        return this.failedAfterServiceCycle(err);
      }
    }
    this.hostLifecycle.ensureWatcherInstalled();
    await this.hostLifecycle.reloadSnapshotFromDisk();
    const runningRuntimeVersion = await readRunningRuntimeVersion(
      this.layout,
      this.reachabilityProbe,
      null,
    );
    return {
      kind: "ok",
      value: {
        installedVersion: result.version ?? pin,
        runningActivated: runningRuntimeVersion !== null,
      },
    };
  }

  private async installVersionPackagedMac(
    pin: string,
    force: boolean,
  ): Promise<MutationOutcome<InstallVersionOk>> {
    const swap = await this.prepareMacSwap();
    if (swap.kind === "failed") return swap;
    let raw: unknown;
    try {
      raw = await this.streamBundled<unknown>([
        "host",
        "install",
        "--release",
        pin,
        "--no-service-register",
        ...(force ? ["--force"] : []),
      ]);
    } catch (err) {
      return this.classifyMutationSubprocessError(err, "retry-with-force");
    }
    const result = parseInstallResult(raw);
    // Bytes committed unconditionally - any busy/failure from here on is
    // post-commit (continuation: "activate"), same as apply's mac path.
    // Preserve Force consent on pin resubmission so activation can proceed past
    // a busy host.
    const activation = (await this.macSwapRestartedHost(result, swap.prePid))
      ? { kind: "ok" as const, value: { activated: true } }
      : await this.runLockedMacActivationCycle(
          force,
          "activate",
          false,
          false,
          null,
          null,
        );
    if (activation.kind !== "ok") {
      return activation as MutationOutcome<InstallVersionOk>;
    }
    return {
      kind: "ok",
      value: {
        installedVersion: result.version ?? pin,
        runningActivated: activation.value.activated,
      },
    };
  }

  // ---- registerService / deregisterService --------------------------------

  async registerService(
    intent: LocalHostMutationIntent,
  ): Promise<GuardedMutationOutcome<ServiceRegistrationOk>> {
    return this.enqueueHostStart<GuardedMutationOutcome<ServiceRegistrationOk>>(
      "register",
      // Intent- and target-discriminated for the same reasons
      // `convergeReady`'s key is.
      `register:${this.reprovisionCoalesceKeySuffix(intent)}`,
      "defer",
      async () => {
        const outcome = await this.registerServiceJob(intent);
        // `host service install` is the one repair that turns a disabled
        // task back on, so a registration from this app (Doctor's Register
        // service, the update-ready row's enable action) ends the park latch:
        // the next launch asks the CLI to apply the stage again. Inside the
        // lane job, so the status published when the job ends already reads
        // it gone.
        if (outcome.kind === "ok") {
          await clearHostUpdateParkLatch(this.layout);
        }
        return outcome;
      },
    );
  }

  private async registerServiceJob(
    intent: LocalHostMutationIntent,
  ): Promise<GuardedMutationOutcome<ServiceRegistrationOk>> {
    const abandoned = await this.admitReprovision(intent);
    if (abandoned !== null) return abandoned;
    if (intent.kind === "background" && (await isHostRemovedByUser()))
      await this.clearRemoval();
    if (await this.isPackagedMacOwned()) {
      const outcome = await withDesktopLifecycleTeardownContender(
        {
          hostHomeDir: this.layout.rootDir,
          lockPath: this.lockPath,
          installRecordPath: this.layout.installRecordFile,
          reason: "host-controller-register",
          waitMs: this.desktopLockWaitMs,
          pollIntervalMs: this.desktopLockPollIntervalMs,
        },
        async (capability) => {
          // Fixup B12 (lock rule 3): re-read install state after
          // acquisition - a terminal `host uninstall --all` may have
          // won the lock, removed the install, and released it while
          // this call waited its turn. Registering SMAppService against
          // an absent install would report success for a host that no
          // longer exists.
          const record = await readDesktopHostInstallRecord(this.layout, null);
          if (record === null) return null;
          const prePid =
            (await readRunningHostIdentity(this.layout))?.pid ?? null;
          const expectedInstallGeneration =
            record.runtimeVersion === null
              ? attestedInstallGenerationFromDisk(record)
              : null;
          const { status } = await this.registerWithRestartNote(
            capability,
            {
              mayStop: async () => !(await this.hasPublishedBelowFloorHost()),
              stillMayStop: async () => true,
              // "Register service" is a repair, so it goes on.
              stopWithoutNote: true,
            },
            (confirm) =>
              registerHostLoginItemWithAttempt(
                capability,
                this.layout.rootDir,
                async () => true,
                confirm,
              ),
          );
          return {
            status,
            prePid,
            expectedInstallGeneration,
            expectedRuntimeVersion: record.runtimeVersion,
          };
        },
      );
      if (outcome.kind !== "acquired") {
        return this.desktopContenderRefusal(outcome);
      }
      const registration = outcome.result;
      if (registration === null) {
        return {
          kind: "failed",
          message: "No host installed.",
          errorCode: null,
        };
      }
      if (registration.status === "deferred-busy") {
        return this.hostBusyOutcome<ServiceRegistrationOk>("activate");
      }
      if (registration.status === "requires-approval") {
        return {
          kind: "failed",
          message: HOST_LOGIN_ITEM_APPROVAL_REQUIRED.message,
          errorCode: null,
        };
      }
      if (registration.status === "parked") {
        // A park attempted NOTHING, so the login item is exactly what it
        // was before this call. This method's promise is "registered",
        // and two states can keep it: an item that already reads
        // `enabled`, and - with nothing running - an item SMAppService can
        // never manage, where the CLI-owned LaunchAgent is the only
        // registration this machine can have and installing it is what a
        // person would do next. A `requires-approval` or unreadable item
        // is the user's (or `traycer host doctor`'s) to fix, and
        // restarting the running host would cost it its connections
        // without registering a thing. The status is read HERE, not taken
        // from the snapshot the guard refused on: the guard also parks on
        // the LEGACY label and the manifest, so the primary item can be
        // enabled under a park.
        const loginItemStatus = readHostLoginItemStatus();
        if (loginItemStatus !== "enabled") {
          const takeover = await this.takeOverParkedRegistrationIfDown(
            registration.prePid,
            registration.expectedRuntimeVersion,
            null,
            true,
          );
          if (takeover.kind === "attempted") {
            return takeover.outcome.kind === "ok"
              ? { kind: "ok", value: { registered: true } }
              : takeover.outcome;
          }
          return {
            kind: "failed",
            message: parkedWithNoHostMessage({
              loginItemStatus,
              refusal: takeover.refusal,
              doctorMessage: `Traycer Host's login item could not be re-registered (status=${loginItemStatus}) - run \`traycer host doctor\` to recover.`,
            }),
            errorCode: null,
          };
        }
        // Enabled already, so the registration stands; what the parked
        // cycle left undone is the RESTART a register cycle implies. Same
        // fallback as the activation cycle: ask the running host to
        // restart onto the committed bytes through the CLI.
        const activated = await this.activateAroundParkedRegistration(
          {
            phase: "parked",
            prePid: registration.prePid,
            expectedGeneration: registration.expectedInstallGeneration,
            expectedRuntimeVersion: registration.expectedRuntimeVersion,
          },
          false,
          null,
        );
        return activated.kind === "ok"
          ? { kind: "ok", value: { registered: true } }
          : activated;
      }
      if (registration.status === "enabled") {
        try {
          await this.completeServiceStart(
            registration.prePid,
            registration.expectedInstallGeneration,
            registration.expectedRuntimeVersion,
            true,
          );
        } catch (err) {
          return this.failedAfterServiceCycle(err);
        }
        return { kind: "ok", value: { registered: true } };
      }
      if (this.isCliTakeoverRecoverableStatus(registration.status)) {
        const recovery = await this.recoverRegistrationViaCliTakeover({
          adoptionArgs: [],
          failedStatus: registration.status,
          prePid: registration.prePid,
          expectedRuntimeVersion: registration.expectedRuntimeVersion,
          target: null,
          allowParkedRegistration: true,
        });
        if (!recovery.recovered) {
          return recovery.outcome;
        }
        return { kind: "ok", value: { registered: true } };
      }
      return {
        kind: "failed",
        message: `Failed to register the host login item (status=${registration.status}).`,
        errorCode: null,
      };
    }
    let raw: unknown;
    try {
      // Streaming, not the flat-45s JSON wrapper: `host service install`
      // now runs the post-registration credential provisioning probe (up
      // to 30s waiting for the host), which stacked on the CLI's 30s
      // lock wait can exceed any flat bound - and a SIGKILL there
      // reports a registration that already succeeded as failed. The
      // idle timeout is re-armed by the command's own progress NDJSON
      // (`register`, `host-credential`).
      raw = await this.streamBundled<unknown>([
        "host",
        "service",
        "install",
        ...this.devServiceInstallExtras(),
      ]);
    } catch (err) {
      await this.reloadAfterServiceCycleFailure();
      return this.classifyMutationSubprocessError(err, "retry-with-force");
    }
    const result = parseServiceStartResult(raw);
    try {
      // Service registration can be an idempotent Linux
      // `systemctl enable --now`: it may leave the current host PID in
      // place. Only restart/cycle actions pass a pre-PID to readiness;
      // treating registration as a guaranteed replacement converts a
      // healthy same-PID service into a 60s false timeout.
      await this.completeServiceStart(
        null,
        result.runtimeWasNull ? result.installGeneration : null,
        result.runtimeVersion,
        true,
      );
    } catch (err) {
      return this.failedAfterServiceCycle(err);
    }
    return { kind: "ok", value: { registered: true } };
  }

  async deregisterService(): Promise<MutationOutcome<ServiceRegistrationOk>> {
    return this.enqueueMutation<MutationOutcome<ServiceRegistrationOk>>(
      "deregister",
      "deregister",
      async () => {
        if (await this.isPackagedMacOwned()) {
          const outcome = await this.teardownMacLoginItem(
            "host-controller-deregister",
            null,
          );
          if (outcome.kind !== "acquired") {
            return this.desktopContenderRefusal(outcome);
          }
          if (outcome.result === "run-unconfirmed") {
            return this.terminalRunRefusal("deregister", outcome.result);
          }
          if (outcome.result !== "unregistered") {
            return this.loginItemTeardownRefusal(outcome.result, false);
          }
          return { kind: "ok", value: { registered: false } };
        }
        // Streamed, not run: on Windows `host service uninstall` stops the
        // host through the bounded scan-then-kill loop, whose worst case is
        // several 30 s scans and kill scripts plus `schtasks /End` before
        // the confirming scan and `schtasks /Delete`
        // (`WINDOWS_RESTART_SEQUENCE_TIMEOUT_MS` in the protocol's
        // lifecycle constants). The run path's flat 45 s budget could SIGKILL
        // the CLI after a kill pass and before `/Delete`, leaving the host
        // half-stopped with its task still registered. The streaming path's
        // idle timeout is what `host restart` already relies on for the same
        // loop.
        try {
          await this.streamBundled<unknown>(["host", "service", "uninstall"]);
        } catch (err) {
          return this.classifyMutationSubprocessError(err, "retry-with-force");
        }
        return { kind: "ok", value: { registered: false } };
      },
    );
  }

  /**
   * `host service refresh` on the exclusive mutation lane: bring the
   * registered OS service definition to the bundled CLI's current launcher
   * WITHOUT starting, stopping or restarting anything (the CLI's
   * `service/service-definition.ts`). The desktop's one route to that verb,
   * with two callers: `HostLifecycleService` after a mode write that parks
   * (`refreshOnModeChange`), and the Doctor's "Update service" repair.
   *
   * Coalesced: the refresh reads the definition when it runs, so a second
   * request while one is queued is answered by it. The flat run wrapper, not
   * the streaming one: the verb emits no progress, and its worst case - the
   * CLI's 30 s lock wait plus a definition write - fits the run bound.
   * Resolves, never rejects; a refused or failed refresh is its outcome.
   */
  refreshServiceDefinition(): Promise<
    MutationOutcome<ServiceDefinitionRefreshOk>
  > {
    return this.enqueueMutation<MutationOutcome<ServiceDefinitionRefreshOk>>(
      "refreshService",
      "refreshService",
      async (): Promise<MutationOutcome<ServiceDefinitionRefreshOk>> => {
        let raw: unknown;
        try {
          raw = await this.runBundled<unknown>(["host", "service", "refresh"]);
        } catch (err) {
          return this.classifyMutationSubprocessError(err, "retry-with-force");
        }
        return { kind: "ok", value: parseServiceDefinitionRefresh(raw) };
      },
    );
  }

  /**
   * `host service refresh` spawned DETACHED with file-backed stdio, off the
   * mutation lane: for the quit transaction's commit-time "Remember my
   * choice" alone, whose mode write parks the next login start while the
   * lane may still hold the quit's admitted stop. The refresh that write
   * queues on the lane never spawns once the app is gone, and a piped child
   * would die with it; this one outlives the app, and the CLI's lock orders
   * it after the stop. Two refreshes are harmless - each reads the
   * definition when it runs. Every other refresh stays on the lane.
   *
   * Resolves once the child is spawned, never rejects. Its completion is
   * logged by kind alone, if this process is still here to see it.
   */
  async spawnServiceDefinitionRefresh(): Promise<ServiceDefinitionRefreshSpawn> {
    let completion: Promise<unknown>;
    try {
      const run = await spawnDetachedBundledTraycerCliJson<unknown>({
        args: withDesktopLifecycleOrigin(["host", "service", "refresh"]),
        outputDir: join(this.layout.rootDir, DETACHED_CLI_OUTPUT_DIRNAME),
        outputStem: "refresh",
      });
      log.info("[host-controller] detached CLI child spawned", {
        command: "host service",
        pid: run.pid,
      });
      completion = run.completion;
    } catch (err) {
      log.warn("[host-controller] detached service refresh not spawned", {
        errorName: err instanceof Error ? err.name : typeof err,
      });
      return "failed";
    }
    void completion.then(parseServiceDefinitionRefresh).then(
      (refresh) => {
        log.info("[host-controller] detached service refresh settled", {
          result: refresh.result,
        });
      },
      (err: unknown) => {
        log.warn("[host-controller] detached service refresh failed", {
          reason: err instanceof TraycerCliError ? err.code : "threw",
        });
      },
    );
    return "spawned";
  }

  /**
   * Independent recovery deliberately uses the CLI's attempt-aware restart
   * path on every platform, including packaged macOS. A direct SMAppService
   * activation would be allowed to register whichever bundle is currently on
   * disk; that is not a recovery action when a parked update has reserved its
   * explicit activation continuation. The CLI returns `restarted: false` for
   * that case after safely stopping the current service. Do not run readiness
   * or stamp the parked bytes as though a new host had started.
   */
  private async runCliRecoveryServiceCycle(
    args: readonly string[],
    prePid: number | null,
  ): Promise<MutationOutcome<ActivateInstalledOk>> {
    let raw: unknown;
    try {
      raw = await this.streamBundled<unknown>(args);
    } catch (err) {
      await this.reloadAfterServiceCycleFailure();
      return this.classifyMutationSubprocessError(err, "retry-with-force");
    }
    const result = parseServiceStartResult(raw);
    if (result.deferredForParkedActivation) {
      // The command classified the record under ITS lock and refused without
      // touching the service, so the host is in whatever state it was in and
      // the activation continuation is still parked. `deferred` is the
      // truthful outcome: nothing was promised and nothing was broken.
      //
      // Reporting the `{kind:"ok", value:{activated:false}}` below instead
      // would be the stranding shape - it reads as "the restart ran and
      // achieved nothing", which is what the caller sees when a safe-stop
      // really did stop the host.
      await this.hostLifecycle.reloadSnapshotFromDisk();
      return { kind: "deferred", message: HOST_UPDATE_ACTIVATING_MESSAGE };
    }
    if (!result.restarted) {
      await this.hostLifecycle.reloadSnapshotFromDisk();
      return { kind: "ok", value: { activated: false } };
    }
    try {
      await this.completeServiceStart(
        prePid,
        result.runtimeWasNull ? result.installGeneration : null,
        result.runtimeVersion,
        false,
      );
    } catch (err) {
      return this.failedAfterServiceCycle(err);
    }
    return { kind: "ok", value: { activated: true } };
  }

  // ---- respawn / recoverIfDown --------------------------------------------

  // `respawn` takes its mode from the caller, never from a default.
  //
  // `force` (`host restart --force` / a force-activation cycle) is the
  // explicit "restart the host now" intent - Settings → Force restart on a
  // busy denial, a doctor-recommended restart, the tray and menu. The caller
  // deliberately asked for an immediate restart; silently downgrading to
  // "only if idle" would make the action a no-op exactly when the user is
  // trying to recover from a stuck host, which is the case it exists for.
  // `--force` on the CLI leg is load-bearing for the same reason: without it
  // `host restart` runs the cooperative shutdown claim, and the busy host
  // that made the user reach for Force restart denies it - the forced
  // restart would report the very declined outcome it exists to override.
  //
  // `if-idle` (`host restart --if-idle`) is the lifecycle card's restart for
  // an old supervisor: the host's cooperative
  // `host.restart` is an in-process CHILD respawn by whatever supervisor is
  // running, so only a service cycle puts this CLI in the supervisor's place.
  // It must not end work nobody disclosed, so it refuses busy, and the card
  // offers Force - this route's `force` mode - only after showing that work.
  // Bumped when a respawn lane job completes an actual restart. Coalescing
  // dedupes identical submissions (same key, still in flight), but the key is
  // intent- and target-discriminated, so a watched user repair and a
  // menu/tray background restart for the same slot are DIFFERENT jobs - the
  // renderer's mutation keys cannot dedupe across BrowserWindows either. The
  // generation closes that seam at the head of the lane: a respawn admitted
  // after another respawn already completed a restart that the caller's own
  // submission predates has its ask already satisfied, and running a second
  // forced cycle would kill the sessions that just reconnected to the fresh
  // host.
  private respawnGeneration = 0;

  /**
   * F3 - Force restart while a packaged-macOS activation is pending.
   *
   * ## The defect it closed
   *
   * At a byte-placement checkpoint, plain host restart --force can stop the
   * host without relaunching or activating the parked update.
   *
   * ## Live, and why the fall-through cannot strand
   *
   * The CLI cohort is on (`decideUpdateExecutorCohort` answers `eligible` on
   * every platform), so `host update` creates attempt records here and
   * `recoveryActionFor` does answer `stop-only` - for `applying`,
   * `preparing/activate` and `waiting-to-activate`. The Desktop cohort is still
   * static shadow, which this route meets in two ways:
   *
   *  - A record carrying an adopted `activate` continuation - the CLI's own
   *    park when a busy host declined its activation, `waiting-to-activate`
   *    with the host still RUNNING - skips the cohort gate
   *    (`hasAdoptedActivationContinuation`), and this continuation activates
   *    it: the bootout and the register that starts the placed bytes run in
   *    one segment.
   *  - Any other record is rejected `cohort-disabled` and falls through.
   *
   * The fall-through is `host restart --force --defer-if-parked`, not the
   * plain restart above: under `stop-only` the command refuses BEFORE it stops
   * anything, so a running host keeps running and a down one is left no worse.
   * A live executor holds the attempt lock, which this route reports as
   * `deferred` without falling through. The branch that stops without a
   * relaunch is reached only by a terminal `host restart` without the flag.
   *
   * ## Returning `null` means "fall through, byte-identical"
   *
   * Return success on completion and defer on a changed target, a busy
   * actuator lock or a busy executor. Recovery may re-enter once. Otherwise
   * fall through to `host restart --force --defer-if-parked` even on failure.
   * The user still wants a restart, and stop-only refuses before stopping.
   *
   * ## No new decision logic
   *
   * The phase filter skips inapplicable states. Keep claim policy in
   * decideAttemptClaim to avoid drift.
   */
  private async routeForceRestartContinuation(
    /**
     * Whether a `requires-recovery` refusal may dispatch the CLI recovery
     * claimant and re-enter once. False on the re-entry, so the recovery arm
     * can run at most once per Force restart - a recovery that lands something
     * still unclaimable must surface, not spin.
     */
    allowRecoveryDispatch: boolean,
    /** The host process the restart was confirmed for, or null for any. */
    target: RestartTargetHost | null,
  ): Promise<GuardedMutationOutcome<ActivateInstalledOk> | null> {
    const read = await readUpdateAttemptRecord(this.layout.rootDir);
    // Absent, or unreadable: nothing to continue. An unreadable record must
    // NOT block a restart - stale or faulted attempt evidence disabling
    // recovery controls is the exact deadlock this path exists to prevent.
    if (read.kind !== "valid") return null;
    const record = read.value;
    if (!FORCE_RESTART_CONTINUATION_PHASES.has(record.phase)) return null;

    const label = labelForEnvironment(this.environment);
    const owner = await readHostServiceOwner(
      this.layout,
      {
        cliLabelId: label.id,
        agentLabelId: smAppServiceAgentLabelId(label.id),
      },
      // Desktop cannot observe the RUNNING host's launchd label: it belongs to
      // the host's own job, not to this process. Unavailable is the honest
      // input, and the projection falls back to the durable substrate record.
      { kind: "unavailable" },
    );
    if (owner.kind !== "owned") return null;

    const identity: HostUpdateAttemptIdentity = {
      attemptId: record.attemptId,
      generation: record.generation,
      sequence: record.sequence,
    };
    const segment = await runDesktopActivationSegment(
      {
        targetVersion: record.targetVersion,
        trigger: record.trigger,
        action: "activate",
        expected: identity,
        // Unreachable: an identity-bound request never reaches a create path.
        newAttemptId: randomUUID(),
        // The user's Force-restart confirmation IS the drain override. It is
        // NOT update-force authorization - `action` above stays `activate`,
        // and the core refuses `force` for an activation continuation anyway,
        // so the two authorizations cannot be spent for one another.
        overrideDrain: true,
      },
      {
        layout: this.layout,
        substrate: owner.substrate,
        // Read at the decision rather than captured earlier: the CLI install
        // manifest is on disk and can move under a long-lived controller.
        // `null` when no CLI is installed beside this host, which the fence
        // ADMITS by documented asymmetry - this signal detects an old
        // *installed* CLI and is structurally silent about one invoked from
        // elsewhere on `PATH`, so refusing on absence would only refuse
        // machines that have no CLI at all.
        readCompatibilityIdentities: async () => ({
          installedCliVersion: (await readCliManifest())?.version ?? null,
          desktopVersion: app.getVersion(),
        }),
        contender: {
          hostHomeDir: this.layout.rootDir,
          lockPath: this.lockPath,
          reason: "desktop-force-restart-continuation",
          waitMs: this.desktopLockWaitMs,
          pollIntervalMs: this.desktopLockPollIntervalMs,
        },
        nowIso: () => new Date().toISOString(),
        drain: () => probeHostBusyVerdict(this.layout),
        confirmTarget: () =>
          target === null
            ? Promise.resolve(true)
            : this.restartTargetIsCurrent(target),
        commit: (capability: UpdateMutationCapability, intent) =>
          commitAttemptMutationWithCapability(
            capability,
            this.layout.rootDir,
            intent,
          ),
        publishTombstone: (capability: UpdateMutationCapability) =>
          publishRestartTombstoneWithAttempt(capability, this.layout),
        clearTombstone: (capability: UpdateMutationCapability) =>
          clearRestartTombstoneWithAttempt(capability, this.layout),
        // The actuator span. Acquisition sits BEFORE the write-ahead, so a
        // busy inner lock defers while the record is still `preparing` -
        // rather than terminalizing a staged activation that a park keeps.
        //
        // Scoped here and not inside `runMacActivationStepWithCapability`
        // deliberately: that actuator is also reached from the four
        // `withDesktopUpdateContender` callers, whose wrapper already holds
        // the cli-lock, and wrapping it there would re-acquire a held lock.
        withActuatorLock: async <T>(
          capability: UpdateMutationCapability,
          run: () => Promise<T>,
        ): Promise<DesktopActuatorSpan<T>> => {
          try {
            return {
              kind: "ran",
              value: await withDesktopAttemptMutation(
                capability,
                {
                  hostHomeDir: this.layout.rootDir,
                  lockPath: this.lockPath,
                  reason: "desktop-force-restart-continuation",
                  waitMs: this.desktopLockWaitMs,
                  pollIntervalMs: this.desktopLockPollIntervalMs,
                  admission: "attempt-executor",
                },
                async () => run(),
              ),
            };
          } catch (err) {
            if (err instanceof DesktopCliLockBusyError) {
              return { kind: "busy", message: LOCK_BUSY_MESSAGE };
            }
            throw err;
          }
        },
        registerActuator: async (
          capability: UpdateMutationCapability,
        ): Promise<DesktopActivationCycleOutcome> => {
          const step = await this.runMacActivationStepWithCapability(
            capability,
            // Force: the user's confirmation already overrode the drain, so a
            // second busy check here would re-ask a question they answered.
            true,
            "activate",
            false,
            // Its span checked the host before the write-ahead; this checks it
            // again at the bootout itself. A refusal here is terminal for the
            // segment, as a lost authority is: the tombstone is withdrawn and
            // the record terminalized with its bytes left placed.
            target,
            null,
            "caller-wrote",
          );
          if (step.phase === "registered") return { kind: "activated" };
          if (step.phase === "parked") {
            // The executor segment holds the actuator lock and the parked
            // fallback spawns the CLI, so it cannot run inline. A park with NO
            // host running that SMAppService can never resolve is finished
            // outside the lock by the same takeover a failed register uses
            // (the down-host rule of `takeOverParkedRegistrationIfDown`);
            // every other park is reported deferred: the record stays where
            // it is and the next continuation (or an explicit Restart)
            // performs the activation.
            const takeover = await this.parkedTakeoverVerdict(step.prePid);
            if (takeover.kind === "takeover") {
              log.warn(
                "[host-controller] login-item registration parked with no running host and no registration SMAppService can manage - finishing the continuation through the CLI-owned LaunchAgent",
                { loginItemStatus: takeover.status },
              );
              return {
                kind: "needs-takeover",
                recoverOutsideLock: this.mintedTakeoverContinuation(
                  capability,
                  {
                    failedStatus: takeover.status,
                    prePid: null,
                    expectedRuntimeVersion: step.expectedRuntimeVersion,
                    target,
                  },
                ),
              };
            }
            return {
              kind: "deferred",
              message:
                "Traycer Host's login item could not be re-registered right now; the update is installed and will finish when the host restarts.",
            };
          }
          if (step.phase === "register-failed") {
            // F3 MINT SITE - the only bundled-CLI child in this flow, and it
            // runs OUTSIDE the span. Adoption waives the attempt lock only;
            // the takeover child takes the cli-lock itself, so handing back a
            // thunk is what keeps the parent from blocking its own child.
            return {
              kind: "needs-takeover",
              recoverOutsideLock: this.mintedTakeoverContinuation(capability, {
                failedStatus: step.status,
                prePid: step.prePid,
                expectedRuntimeVersion: step.expectedRuntimeVersion,
                target,
              }),
            };
          }
          // Whether the host is READY on the new bytes is deliberately not
          // decided here - the verification claim answers that from real
          // installed-and-running evidence.
          return step.outcome.kind === "deferred"
            ? { kind: "deferred", message: step.outcome.message }
            : {
                kind: "failed",
                message:
                  "message" in step.outcome
                    ? step.outcome.message
                    : step.outcome.kind,
              };
        },
        // The claim succeeded and a restart is now imminent: that is exactly
        // what the renderer-facing respawn notification means, so the private
        // acknowledgement IS this call. The plain path below makes the same
        // announcement at the same point in its own sequence.
        acknowledge: async (): Promise<void> => {
          this.hostLifecycle.notifyRespawning();
        },
        dispatchVerification: (
          claimed: HostUpdateAttemptIdentity,
        ): Promise<DesktopVerificationOutcome> =>
          this.dispatchUpdateVerification(claimed, record.targetVersion),
        faults: NO_DESKTOP_EXECUTOR_FAULTS,
      },
    );

    if (segment.kind === "verified") {
      // Verified means the segment reached verification. Only complete proves
      // activation. Let restart decide how to recover from resumed, failed or
      // indeterminate.
      switch (segment.verification.kind) {
        case "complete":
          return { kind: "ok", value: { activated: true } };
        case "resumed":
        case "failed":
        case "indeterminate":
          // Fall through to the generic restart, which now carries
          // `--defer-if-parked` and so makes the parked-activation decision
          // ITSELF, from the record as it stands, under the same contender
          // lock that guards the stop/restart it authorizes.
          // A snapshot here can go stale if another contender parks before
          // restart. Duplicating recoveryActionFor could also block
          // restart-current during restarting/activate or verifying/activate
          // and prevent recovery. Log only.
          log.warn(
            "[host-controller] continuation verification did not complete",
            {
              attemptId: identity.attemptId,
              verification: segment.verification.kind,
              action: "generic-restart-decides",
            },
          );
          return null;
      }
    }
    if (segment.kind === "parked" && segment.reason === "target-changed") {
      // Another host was published in place of the confirmed one, and the
      // record is re-parked with nothing stopped. Not a fall-through: the
      // generic restart would refuse for the same reason.
      return { kind: "deferred", message: HOST_RESTART_TARGET_CHANGED_MESSAGE };
    }
    if (segment.kind === "parked" && segment.reason === "actuator-lock-busy") {
      // The INNER cli-lock was held elsewhere. Because acquisition now happens
      // before the `restarting` commit, nothing was promised and the record is
      // truthfully re-parked - so this is a real deferral, not a terminalized
      // activation. Falling through here would run a plain restart while
      // another process is mid-mutation of the install tree.
      return { kind: "deferred", message: LOCK_BUSY_MESSAGE };
    }
    if (
      segment.kind === "rejected" &&
      segment.reason === "requires-recovery" &&
      allowRecoveryDispatch
    ) {
      return this.recoverOrphanedContinuationThenResume(
        identity,
        record,
        target,
      );
    }
    if (segment.kind === "refused" && segment.outcome.kind === "busy") {
      // A live executor owns this attempt. Stopping its host mid-flight is the
      // one thing worse than not restarting, so this is the sole refusal that
      // does not fall through.
      return { kind: "deferred", message: HOST_UPDATE_ACTIVATING_MESSAGE };
    }
    return null;
  }

  /**
   * An orphaned continuation refused the plain claim as `requires-recovery`.
   * Dispatch the CLI recovery claimant, then resume normally if it parked one.
   *
   * ## Why Desktop dispatches instead of reconciling
   *
   * Only the CLI executor owns recover and gathers evidence under its lock. As
   * with post-restart verification, Desktop supplies no capability, proof or
   * evidence. An orphan has no live holder to name in an adoption proof.
   *
   * ## Why the record is the authority and the report is not
   *
   * The claimant returns the identity it parked, and this does NOT resume from
   * it. It re-enters the route, which re-reads the record and resumes from
   * what is on disk. The reported identity is used only to detect
   * DISAGREEMENT: if the record names a different attempt than the claimant
   * says it parked, something else moved it between the two reads and neither
   * value describes the machine. That is the same record-over-testimonial rule
   * the cohort scoping follows.
   *
   * Re-entry is capped at one pass (`allowRecoveryDispatch: false`). Recovery
   * that lands something still unclaimable must surface rather than spin.
   */
  private async recoverOrphanedContinuationThenResume(
    identity: HostUpdateAttemptIdentity,
    record: HostUpdateAttemptRecord,
    target: RestartTargetHost | null,
  ): Promise<GuardedMutationOutcome<ActivateInstalledOk> | null> {
    const report = await this.dispatchUpdateVerification(
      identity,
      record.targetVersion,
    );
    if (report.kind === "complete") {
      return { kind: "ok", value: { activated: true } };
    }
    if (report.kind !== "resumed" || report.parked === null) {
      // `failed`, `indeterminate`, or a `resumed` that could not name what it
      // parked. In every one of those the record stands as the claimant left
      // it and nothing here may claim otherwise - fall through to the generic
      // restart, which carries `--defer-if-parked` and so refuses rather than
      // stopping a host behind placed bytes.
      log.warn(
        "[host-controller] orphan recovery did not park a resumable attempt",
        {
          attemptId: identity.attemptId,
          report: report.kind,
          parked: report.kind === "resumed" ? "unnamed" : "n/a",
        },
      );
      return null;
    }
    const after = await readUpdateAttemptRecord(this.layout.rootDir);
    const parked = report.parked;
    const agrees =
      after.kind === "valid" &&
      after.value.attemptId === parked.attemptId &&
      after.value.generation === parked.generation;
    if (!agrees) {
      log.warn(
        "[host-controller] recovery parked an attempt the record does not name",
        {
          reportedAttemptId: parked.attemptId,
          reportedGeneration: parked.generation,
          onDisk: after.kind === "valid" ? after.value.attemptId : after.kind,
        },
      );
      return null;
    }
    return this.routeForceRestartContinuation(false, target);
  }

  private async dispatchUpdateVerification(
    identity: HostUpdateAttemptIdentity,
    targetVersion: string,
  ): Promise<DesktopVerificationOutcome> {
    try {
      return decodeVerificationReport(
        await this.streamBundled<unknown>([
          "host",
          "update-verify",
          "--attempt-id",
          identity.attemptId,
          "--generation",
          String(identity.generation),
          "--sequence",
          String(identity.sequence),
          "--target-version",
          targetVersion,
        ]),
      );
    } catch (err) {
      // A dispatch that could not complete carries NO evidence about the
      // update's fate. Reporting anything terminal here is how a `verifying`
      // record would become a false `complete`.
      return {
        kind: "indeterminate",
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async getHostStartStatus(): Promise<HostStartStatus | null> {
    // A slow read can finish after a newer takeover has failed.
    const observedTakeover = this.failedTakeover;
    const observedFailure = this.fallbackReports.openFailure();
    if (!(await this.isPackagedMacOwned())) return null;
    const [installed, reachable, removed] = await Promise.all([
      readDesktopHostInstallRecord(this.layout, null),
      readReachableHostIdentity(this.layout, this.reachabilityProbe, null),
      isHostRemovedByUser(),
    ]);
    const installedVersion = installed?.version ?? null;
    const installGeneration =
      installed === null ? null : attestedInstallGenerationFromDisk(installed);
    if (
      (removed || reachable !== null) &&
      this.failedTakeover === observedTakeover
    )
      this.failedTakeover = null;
    if (reachable !== null) {
      this.fallbackReports.hostReachable(observedFailure);
      return {
        state: "running",
        installedVersion,
        installGeneration,
        // An update can be refused before it stops a healthy host.
        reason:
          !removed && readHostStartLoginItemStatus() === "requires-approval"
            ? "requires-approval"
            : null,
        fallbackDisabled: false,
        details: null,
      };
    }
    if (removed) this.fallbackReports.hostRemoved(observedFailure);

    const [jobs, supervisorGone, processState] = await Promise.all([
      readHostLaunchdJobs(),
      this.supervisorRun.supervisorProvenGone(),
      readPublishedHostProcessLiveness(this.layout.pidMetadataFile),
    ]);
    const loginItem = readHostStartLoginItemStatus();
    const stopped =
      installed !== null &&
      !removed &&
      loginItem !== null &&
      jobs === "neither-loaded" &&
      supervisorGone &&
      processState === "dead";
    const failure =
      this.failedTakeover?.generation === installGeneration
        ? this.failedTakeover
        : null;
    const approval = loginItem === "requires-approval";
    const reason = approval
      ? "requires-approval"
      : failure?.status === "enabled-without-job"
        ? "enabled-without-job"
        : failure !== null
          ? "registration-failed"
          : null;
    return {
      state: stopped ? "stopped" : "indeterminate",
      reason,
      installedVersion,
      installGeneration,
      fallbackDisabled: stopped && !approval && failure?.disabled === true,
      details: removed
        ? HOST_REMOVED_BY_USER_MESSAGE
        : !stopped
          ? "Traycer couldn't confirm that the host and its background services have stopped."
          : reason === "enabled-without-job"
            ? "macOS reports the login item is enabled, but no background service was loaded."
            : reason === "registration-failed"
              ? "macOS couldn't register a background service for Traycer Host."
              : "No host process or background service is running.",
    };
  }

  private async startStoppedHost(
    expectedInstallGeneration: string,
    enableFallback: boolean,
  ): Promise<MutationOutcome<ActivateInstalledOk>> {
    const status = await this.getHostStartStatus();
    if (status?.reason === "requires-approval") {
      return {
        kind: "deferred",
        message: HOST_LOGIN_ITEM_APPROVAL_REQUIRED.message,
      };
    }
    if (
      status?.state !== "stopped" ||
      status.installGeneration !== expectedInstallGeneration
    )
      return START_REFUSED;
    if (!enableFallback) {
      // A confirmed Start permits one down-only cycle, with no promotion,
      // pre-floor restart, or retry that might interrupt a late arrival.
      const start = await this.runLockedMacActivationCycleOnce(
        false,
        "retry-with-force",
        false,
        true,
        null,
        { kind: "manual-start", expectedInstallGeneration },
      );
      return start.kind === "retryable-readiness-timeout"
        ? this.failedAfterServiceCycle<ActivateInstalledOk>(
            "Traycer couldn't confirm that the host started. Try again.",
          )
        : start;
    }
    const failure = this.failedTakeover;
    if (!status.fallbackDisabled || failure === null) return START_REFUSED;
    const attempt = await readUpdateAttemptRecordProvingAbsence(
      this.layout.rootDir,
    );
    if (
      attempt.kind !== "absent" &&
      (attempt.kind !== "valid" || attempt.value.execution !== "terminal")
    ) {
      return this.activeUpdateAttemptOutcome(
        attempt.kind === "valid" ? attempt.value : null,
      );
    }
    const recovery = await this.recoverRegistrationViaCliTakeover({
      failedStatus: failure.status,
      target: { kind: "enable-fallback", expectedInstallGeneration },
      adoptionArgs: [],
      prePid: null,
      expectedRuntimeVersion: null,
    });
    return recovery.recovered
      ? { kind: "ok", value: { activated: true } }
      : recovery.outcome;
  }

  async respawn(
    intent: LocalHostMutationIntent,
    mode: HostRespawnMode,
  ): Promise<GuardedMutationOutcome<ActivateInstalledOk>> {
    // A later restart satisfies a queued restart. Start or repair still
    // requires the empty slot and installation the person confirmed.
    const generationAtSubmit = this.respawnGeneration;
    const modeKey =
      typeof mode === "string"
        ? mode
        : JSON.stringify([mode.kind, mode.expectedInstallGeneration]);
    return this.enqueueHostStart<GuardedMutationOutcome<ActivateInstalledOk>>(
      "respawn",
      // Intent- and target-discriminated like the reprovision keys. Two
      // background respawns still collapse to one restart; a user repair is
      // its own job so it cannot join a background restart and skip the
      // guard question below. The cross-key dedupe that this key split gave
      // up is `respawnGeneration`'s job above. The mode is part of the key:
      // an idle-only restart joining a forced one would end work it promised
      // to leave alone, and a forced one joining an idle-only one would be
      // refused on the host's word after the person chose to override it.
      `respawn:${modeKey}:${this.reprovisionCoalesceKeySuffix(intent)}`,
      "defer",
      async () => {
        // Guard only - NOT `admitReprovision`. A restart is not a
        // reprovision: it must keep the removed-by-user deferral below and
        // clears nothing. Asked at the head of the lane because this intent
        // QUEUES behind whatever is running - a doctor-recommended restart
        // can wait minutes behind an install, and the host it named can be
        // replaced in that window; firing then would force-restart a host
        // nobody asked about, killing its active sessions. Runs before
        // `notifyRespawning`, which clears the renderer-facing snapshot - an
        // abandoned job must leave no trace it was ever admitted.
        const admission = await this.admitAtLaneHead(intent);
        if (admission.kind === "abandoned") return admission;
        // The host process the guard confirmed this restart for, if it named
        // one. Checked again by whichever step stops the host, under that
        // step's lock: the continuation and the CLI's lock wait below both
        // sit between this guard and the stop.
        const target = admission.target;
        const targetArgs = restartTargetArgs(target);
        // After the guard, before any effect: identity decides whether this
        // job may act at all; the generation only decides whether there is
        // anything left to do. A new host invalidates a down-only action.
        if (this.respawnGeneration !== generationAtSubmit) {
          if (typeof mode !== "string") return START_REFUSED;
          return { kind: "ok", value: { activated: true } };
        }
        // Fixup B14: Remove Traycer may have persisted the removed-by-user
        // sentinel but failed/been interrupted mid-uninstall, leaving
        // remaining bytes on disk - without this check, Restart/Retry would
        // resurrect them instead of respecting the removal.
        if (await isHostRemovedByUser()) {
          return { kind: "deferred", message: HOST_REMOVED_BY_USER_MESSAGE };
        }
        if (mode !== "if-idle" && mode !== "force") {
          if (intent.kind !== "user-repair") return START_REFUSED;
          const started = await this.startStoppedHost(
            mode.expectedInstallGeneration,
            mode.kind === "enable-fallback",
          );
          if (started.kind === "ok" && started.value.activated)
            this.respawnGeneration++;
          return started;
        }
        if (mode === "if-idle") {
          // No force-restart continuation: it overrides the drain on the strength of a
          // Force confirmation this mode never had. `--defer-if-parked`
          // leaves a parked activation to the command, under its own lock.
          //
          // No `notifyRespawning` either: a busy host refuses and keeps
          // running, and a refused restart must leave no trace it was tried.
          // A completed cycle publishes the NEW host itself
          // (`completeServiceStart`), and the identity verdict cache is keyed
          // by pid, so the replacement is judged on its own evidence - the
          // same shape `activateAroundParkedRegistration`'s idle cycle has.
          const prePid =
            (await readRunningHostIdentity(this.layout))?.pid ?? null;
          const recovery = await this.runCliRecoveryServiceCycle(
            [
              "host",
              "restart",
              "--if-idle",
              "--defer-if-parked",
              ...targetArgs,
            ],
            prePid,
          );
          if (recovery.kind === "ok" && recovery.value.activated) {
            this.respawnGeneration += 1;
          } else if (recovery.kind !== "ok") {
            await this.hostLifecycle.reloadSnapshotFromDisk();
          }
          return recovery;
        }
        // F3. Runs AFTER the removed-by-user deferral (a removed host is not
        // one to continue activating) and BEFORE `notifyRespawning`, because a
        // continuation makes that announcement itself at its own claim point.
        // Returns null for every state that is not a pending packaged-macOS
        // activation, so the sequence below stays byte-identical.
        const continuation = await this.routeForceRestartContinuation(
          true,
          target,
        );
        if (continuation !== null) {
          // A completed continuation IS a relaunch — verification reported
          // `complete`, so the host restarted onto the new bytes. It must
          // satisfy every respawn submitted before it, same rule as the
          // plain path below; otherwise the queued respawn still sees its
          // submission generation and force-restarts the host that just
          // came up, killing the sessions that reconnected to it.
          if (continuation.kind === "ok" && continuation.value.activated) {
            this.respawnGeneration += 1;
          }
          return continuation;
        }
        this.hostLifecycle.notifyRespawning();
        const prePid =
          (await readRunningHostIdentity(this.layout))?.pid ?? null;
        // `--defer-if-parked`: Desktop never wants a stop-without-relaunch.
        // The flag moves the parked-activation decision INSIDE the command's
        // own contender lock, so it is made from the record as it stands when
        // the action runs rather than from a snapshot taken here beforehand.
        const recovery = (await this.hasNoLaunchdJobToRestart())
          ? await this.registerAgentInsteadOfRestart(target)
          : await this.runCliRecoveryServiceCycle(
              [
                "host",
                "restart",
                "--force",
                "--defer-if-parked",
                ...targetArgs,
              ],
              prePid,
            );
        // Only a completed relaunch satisfies later-submitted respawns. A
        // parked-activation safe-stop, busy result, or failure leaves the
        // queued caller's restart request outstanding.
        if (recovery.kind === "ok" && recovery.value.activated) {
          this.respawnGeneration += 1;
        } else if (recovery.kind !== "ok") {
          await this.hostLifecycle.reloadSnapshotFromDisk();
        }
        return recovery;
      },
    );
  }

  /**
   * This recovery hook returns `suppressed` before submission if a mutation
   * owns the host or automatic starts are suspended. Recheck at the head of the
   * lane so a host that recovered meanwhile needs no second restart.
   */
  async recoverIfDown(): Promise<
    MutationOutcome<ActivateInstalledOk> | { readonly kind: "suppressed" }
  > {
    if (this.mutationStatus !== null || this.automaticIntentsSuspended) {
      return { kind: "suppressed" };
    }
    return this.enqueueHostStart<MutationOutcome<ActivateInstalledOk>>(
      "recoverIfDown",
      "recoverIfDown",
      "defer",
      async () => {
        const runningRuntimeVersion = await readRunningRuntimeVersion(
          this.layout,
          this.reachabilityProbe,
          null,
        );
        if (runningRuntimeVersion !== null) {
          return { kind: "ok", value: { activated: true } };
        }
        if (await isHostRemovedByUser()) {
          return { kind: "deferred", message: HOST_REMOVED_BY_USER_MESSAGE };
        }
        if (await this.hasNoLaunchdJobToRestart()) {
          return this.registerAgentInsteadOfRestart(null);
        }
        // The CLI attests the committed install record while it owns the
        // restart lock. Desktop only contributes its pre-cycle pid, then
        // stamps against that command result after readiness.
        const prePid =
          (await readRunningHostIdentity(this.layout))?.pid ?? null;
        // Same reason as `respawn`: the health monitor exists to bring a host
        // back, so stopping one without relaunching is the one result it must
        // never produce.
        return this.runCliRecoveryServiceCycle(
          ["host", "restart", "--defer-if-parked"],
          prePid,
        );
      },
    );
  }

  /**
   * Whether a restart here has no launchd job to restart: packaged macOS, no
   * host serving, and launchd answered not-found for BOTH host labels - the
   * agent this app registers was booted out by hand, or its registration went
   * missing. Every other answer, an unanswerable probe included, is `false`,
   * and the caller restarts through the CLI exactly as before.
   *
   * The CLI cannot restart a host in this state. Its relaunch starts whichever
   * label launchd has loaded. Neither label can be restarted after both are
   * unloaded, even if the login item still reads enabled after bootout. Ask
   * launchd directly.
   */
  private async hasNoLaunchdJobToRestart(): Promise<boolean> {
    if (!(await this.isPackagedMacOwned())) return false;
    if (
      (await readReachableHostIdentity(
        this.layout,
        this.reachabilityProbe,
        null,
      )) !== null
    ) {
      return false;
    }
    return (await readHostLaunchdJobs()) === "neither-loaded";
  }

  /**
   * The restart for a machine `hasNoLaunchdJobToRestart` describes: register
   * the login item again, which loads the agent and starts a host. That is what
   * the register cycle does. Its `desktop-activation-maintenance` admission
   * refuses while an update attempt is active or parked, under the same
   * lock the CLI's `--defer-if-parked` reads.
   *
   * The login item's status is read first. One the user switched off in
   * System Settings reads `requires-approval` and launchd unloads its agent,
   * which is this same state; turning it back on is theirs to do, so that is
   * reported with the approval guidance and nothing is registered.
   */
  private async registerAgentInsteadOfRestart(
    /**
     * The host process a force restart was confirmed for, or null. Reaching
     * here means none answered and no job is loaded, but the cycle waits for
     * its lock before it boots anything out, and another actor can start a
     * host in that wait.
     */
    target: RestartTargetHost | null,
  ): Promise<MutationOutcome<ActivateInstalledOk>> {
    const loginItemStatus = readHostLoginItemStatus();
    if (loginItemStatus === "requires-approval") {
      log.warn(
        "[host-controller] restart found no host label loaded in launchd and the login item requires approval in System Settings - not registering it",
      );
      return this.failedAfterServiceCycle(
        HOST_LOGIN_ITEM_APPROVAL_REQUIRED.message,
      );
    }
    log.warn(
      "[host-controller] restart found no host running and no host label loaded in launchd - registering the login item again instead of restarting through the CLI",
      { loginItemStatus },
    );
    return this.runLockedMacActivationCycle(
      true,
      "retry-with-force",
      false,
      true,
      target,
      null,
    );
  }

  // ---- freePortAndRestart --------------------------------------------------

  // Always force=true, for the same reason as `respawn`: by the time this
  // runs, the renderer's Doctor flow has already shown the user the foreign
  // process holding the host's port and gotten their explicit confirmation
  // to kill it and restart. `--if-idle` protecting "work in progress" makes
  // no sense here - the port conflict means the host isn't even bound yet,
  // so there is nothing in-flight on it to protect, and the whole point of
  // the confirmed action is to force the restart through.
  async freePortAndRestart(
    pid: number | null,
    port: number | null,
    intent: LocalHostMutationIntent,
  ): Promise<GuardedMutationOutcome<ActivateInstalledOk>> {
    return this.enqueueHostStart<GuardedMutationOutcome<ActivateInstalledOk>>(
      "freePortAndRestart",
      // Target-discriminated like the reprovision keys: `pid`/`port` alone
      // name a process, not the host that recorded it, so two repairs from
      // different hosts could otherwise collide on identical numbers.
      `freePortAndRestart:${pid}:${port}:${this.reprovisionCoalesceKeySuffix(intent)}`,
      "defer",
      async () => {
        // Guard only - NOT `admitReprovision`. This is a restart, so the
        // removed-by-user deferral stays. What it does need is the identity
        // re-ask: the queued route waits behind whatever holds the lane, and
        // `pid`/`port` were recorded against the host as it was THEN. Running
        // them after a replacement kills a process nobody pointed at, and
        // frees a port some other process may now hold.
        const abandoned = await this.runLaneHeadGuard(intent);
        if (abandoned !== null) return abandoned;
        if (await this.hasNoLaunchdJobToRestart()) {
          // The command below frees the port and then restarts, and with no
          // job loaded its restart half has nothing to start. So the port is
          // freed on its own - the half-repair `host free-port` exists for -
          // and the agent is registered again to bring the host up.
          if (pid !== null && port !== null) {
            try {
              await this.runBundled<unknown>([
                "host",
                "free-port",
                "--pid",
                String(pid),
                "--port",
                String(port),
              ]);
            } catch (err) {
              return this.classifyMutationSubprocessError(
                err,
                "retry-with-force",
              );
            }
          }
          return this.registerAgentInsteadOfRestart(null);
        }
        // The port repair reaches the identical `stop-only` branch, so it is
        // the same stop-without-relaunch hazard by another entry point.
        const args = ["host", "free-port-and-restart", "--defer-if-parked"];
        if (pid !== null) args.push("--pid", String(pid));
        if (port !== null) args.push("--port", String(port));
        // As in `recoverIfDown`, the command attests the record while it
        // owns the restart lock; Desktop stamps that result after readiness.
        const prePid =
          (await readRunningHostIdentity(this.layout))?.pid ?? null;
        return this.runCliRecoveryServiceCycle(args, prePid);
      },
    );
  }

  // ---- Teardown over a terminal run ------------------------------------------
  //
  // `host uninstall --all` under desktop origin refuses a host a person
  // started in a terminal, before it touches anything - but only once it
  // runs, and Desktop's own teardown steps come first: the removed-by-user
  // sentinel, and on packaged macOS the login-item unregister. So the
  // teardown routes read the supervisor record themselves before each of
  // those steps and refuse the same way, leaving that run - and this
  // machine's host - exactly as they were.

  /** Whether the live supervisor is a person's `traycer host start`. */
  private async isTerminalHostRun(): Promise<boolean> {
    const run = await this.supervisorRun.readSupervisorRun();
    return run.admittedAs === "foreground";
  }

  /**
   * The refusal a teardown route answers over a terminal run, or over a
   * supervisor record it could not read.
   */
  private terminalRunRefusal<T>(
    kind: "deregister" | "uninstallHost" | "removeTraycer",
    over: LoginItemTeardownOverRun,
  ): MutationOutcome<T> {
    log.info("[host-controller] host mutation refused", {
      kind,
      reason: over === "terminal-run" ? "not-service-run" : "run-unconfirmed",
    });
    return {
      kind: "deferred",
      message:
        over === "terminal-run"
          ? HOST_NOT_SERVICE_RUN_MESSAGE
          : HOST_RUN_UNCONFIRMED_MESSAGE,
    };
  }

  /**
   * Packaged macOS login-item teardown. Disable leaves a terminal run in
   * place, keeping the launchd job's own process as exit evidence
   * (`LoginItemTeardownTarget`). Uninstall and Remove refuse a terminal run
   * before touching the registration. Read under the update lock, so a
   * terminal run cannot begin between the check and unregistering the login
   * item.
   *
   * The run is classified from one proving read of `supervisor.json`
   * (`readSupervisorRunProvingAbsence`). A record a writer has in hand -
   * claimed aside, or appearing at the read - may be a terminal run's, so
   * all three refuse (`run-unconfirmed`). A record unreadable for a lasting
   * reason reads as no record, as it always has.
   */
  private async teardownMacLoginItem(
    reason: "host-controller-deregister",
    onBootout: null,
  ): Promise<
    DesktopUpdateContenderOutcome<LoginItemTeardownOutcome | "run-unconfirmed">
  >;
  private async teardownMacLoginItem(
    reason: "host-controller-uninstall" | "host-controller-remove",
    onBootout: () => void,
  ): Promise<
    DesktopUpdateContenderOutcome<
      LoginItemTeardownOutcome | LoginItemTeardownOverRun
    >
  >;
  private async teardownMacLoginItem(
    reason:
      | "host-controller-deregister"
      | "host-controller-uninstall"
      | "host-controller-remove",
    onBootout: (() => void) | null,
  ): Promise<
    DesktopUpdateContenderOutcome<
      LoginItemTeardownOutcome | LoginItemTeardownOverRun
    >
  > {
    return withDesktopLifecycleTeardownContender(
      {
        hostHomeDir: this.layout.rootDir,
        lockPath: this.lockPath,
        installRecordPath: this.layout.installRecordFile,
        reason,
        waitMs: this.desktopLockWaitMs,
        pollIntervalMs: this.desktopLockPollIntervalMs,
      },
      async (
        capability,
      ): Promise<LoginItemTeardownOutcome | LoginItemTeardownOverRun> => {
        const run = await this.supervisorRun.readSupervisorRunProvingAbsence();
        if (run === "in-motion") return "run-unconfirmed";
        const terminalRun = run.admittedAs === "foreground";
        if (terminalRun && reason !== "host-controller-deregister") {
          return "terminal-run";
        }
        return unregisterHostLoginItemWithAttempt(
          capability,
          this.layout.rootDir,
          terminalRun
            ? { kind: "launchd-job", read: readHostLaunchdJobTarget }
            : {
                kind: "pid-file",
                path: this.layout.pidMetadataFile,
                ...(onBootout === null
                  ? {}
                  : {
                      removal: {
                        readJob: readHostLaunchdJobTarget,
                        onBootout,
                      },
                    }),
              },
          this.environment,
        );
      },
    );
  }

  private loginItemTeardownRefusal<T>(
    result: Exclude<LoginItemTeardownOutcome, "unregistered">,
    removing: boolean,
  ): MutationOutcome<T> {
    switch (result) {
      case "removal-run-unconfirmed":
        return { kind: "deferred", message: "Couldn't check running sessions" };
      case "exit-evidence-unavailable":
      case "exit-evidence-not-saved":
        return {
          kind: "deferred",
          message:
            "Traycer couldn't confirm an earlier host stop finished. Restart the host, then try again.",
        };
      case "host-not-confirmed-stopped":
        return {
          kind: "deferred",
          message: removing
            ? HOST_UNINSTALL_HOST_RUNNING_MESSAGE
            : "Automatic start was turned off, but Traycer Host could not be confirmed as stopped. Try again in a moment.",
        };
      case "park-not-fenced":
        return {
          kind: "failed",
          message:
            "Automatic start was turned off, but the pending update could not be paused. Try again.",
          errorCode: null,
        };
    }
  }

  // Explicit reinstall also has a standalone IPC route. Its check and
  // the queued store write must be synchronous with respect to removal.
  async clearRemoval(): Promise<void> {
    if (
      this.automaticIntentsSuspended ||
      this.removal !== null ||
      this.uninstalling
    ) {
      throw new Error("Work in progress");
    }
    await clearHostRemovedByUser();
  }

  private removal: Promise<MutationOutcome<RemoveTraycerOk>> | null = null;
  private removalStarted = false;
  private uninstalling = false;

  private async prepareRemoval<T>(): Promise<MutationOutcome<T> | null> {
    try {
      const result = await this.streamBundled<unknown>([
        "host",
        "uninstall",
        "--prepare-removal",
      ]);
      if (
        typeof result === "object" &&
        result !== null &&
        "stopped" in result &&
        result.stopped === true
      )
        return null;
      return { kind: "deferred", message: "Couldn't check running sessions" };
    } catch (err) {
      return uninstallBusyAsDeferred(
        this.classifyMutationSubprocessError<T>(err, "retry-with-force"),
      );
    }
  }

  // ---- uninstallHost (Settings; no sentinel) -------------------------------

  async uninstallHost(all: boolean): Promise<MutationOutcome<UninstallOk>> {
    if (this.removal !== null || this.uninstalling)
      return { kind: "deferred", message: "Work in progress" };
    const hold = this.holdAutomaticIntents();
    this.uninstalling = true;
    try {
      this.abortInFlightDownload();
      return await this.runUninstallHost(all);
    } finally {
      this.uninstalling = false;
      hold.release();
    }
  }

  private async runUninstallHost(
    all: boolean,
  ): Promise<MutationOutcome<UninstallOk>> {
    return this.enqueueMutation<MutationOutcome<UninstallOk>>(
      "uninstallHost",
      `uninstallHost:${all}`,
      async () => {
        await this.awaitDownloadLaneIdle();
        // Off packaged macOS nothing precedes the CLI, which refuses a
        // terminal run itself before it touches anything.
        let loginItemBefore: HostLoginItemStatus = "not-supported";
        let removedLoginItem = false;
        let started = false;
        this.removalStarted = false;
        const partial = {
          kind: "failed",
          message: "Traycer removal incomplete. Try again.",
          errorCode: null,
        } as const;
        if (all && (await this.isPackagedMacOwned())) {
          const refusal = await this.prepareRemoval<UninstallOk>();
          if (refusal !== null) return refusal;
          loginItemBefore = readHostLoginItemStatus();
          const outcome = await this.teardownMacLoginItem(
            "host-controller-uninstall",
            () => {
              started = true;
            },
          );
          if (
            started &&
            (outcome.kind !== "acquired" || outcome.result !== "unregistered")
          )
            return partial;
          if (outcome.kind !== "acquired") {
            return this.desktopContenderRefusal(outcome);
          }
          if (
            outcome.result === "terminal-run" ||
            outcome.result === "run-unconfirmed"
          ) {
            return this.terminalRunRefusal("uninstallHost", outcome.result);
          }
          if (outcome.result !== "unregistered") {
            return this.loginItemTeardownRefusal(outcome.result, true);
          }
          removedLoginItem = true;
        }
        let raw: unknown;
        try {
          raw = await this.streamBundled<unknown>([
            "host",
            "uninstall",
            ...(all ? ["--all"] : []),
            ...(removedLoginItem ? ["--require-stopped"] : []),
          ]);
        } catch (err) {
          if (
            this.removalStarted ||
            (err instanceof TraycerCliError &&
              typeof err.details === "object" &&
              err.details !== null &&
              "removalStarted" in err.details &&
              err.details.removalStarted === true)
          )
            return partial;
          const refused = this.classifyMutationSubprocessError<UninstallOk>(
            err,
            "retry-with-force",
          );
          return withStartupTurnedOff(
            uninstallBusyAsDeferred(refused),
            removedLoginItem || (all && cliTurnedOffStartup(err)),
          );
        }
        const result = parseUninstallResult(
          raw,
          all,
          removedLoginItem && hostLoginItemRemoved(loginItemBefore),
        );
        this.hostLifecycle.ensureWatcherInstalled();
        await this.hostLifecycle.reloadSnapshotFromDisk();
        return {
          kind: "ok",
          value: {
            removedInstallDir: result.removedInstallDir,
            deregisteredService: result.serviceUninstalled,
            serviceRegistrationRetained: result.serviceRegistrationRetained,
            serviceWarning: result.serviceWarning,
          },
        };
      },
    );
  }

  // ---- removeTraycer (Danger Zone; sentinel + BTM cleanup) -----------------

  async removeTraycer(): Promise<MutationOutcome<RemoveTraycerOk>> {
    if (this.removal !== null) return this.removal;
    if (this.uninstalling)
      return { kind: "deferred", message: "Work in progress" };
    const hold = this.holdAutomaticIntents();
    this.removalStarted = false;
    this.removal = this.runRemoval();
    try {
      return await this.removal;
    } finally {
      this.removal = null;
      hold.release();
    }
  }

  private async runRemoval(): Promise<MutationOutcome<RemoveTraycerOk>> {
    // Over a terminal run the removal is refused before any step below.
    if (await this.isTerminalHostRun()) {
      return this.terminalRunRefusal("removeTraycer", "terminal-run");
    }
    this.abortInFlightDownload();
    return this.enqueueMutation<MutationOutcome<RemoveTraycerOk>>(
      "removeTraycer",
      "removeTraycer",
      async () => {
        await this.awaitDownloadLaneIdle();
        const packaged = await this.isPackagedMacOwned();
        const prior = await readHostRemovalState();
        const refusal = await this.prepareRemoval<RemoveTraycerOk>();
        if (refusal !== null) return refusal;

        // The host accepted and exited. Keep a retry across a crash from
        // here until both registration and file cleanup finish.
        await markRemovalIncomplete();
        let started = false;
        let loginItemBefore: HostLoginItemStatus = "not-supported";
        let removedLoginItem = false;
        const incomplete = (): MutationOutcome<RemoveTraycerOk> => ({
          kind: "ok",
          value: {
            removedHost: false,
            deregisteredService: false,
            serviceRegistrationRetained: null,
            removedLoginItem,
            serviceWarning: null,
          },
        });
        try {
          if (packaged) {
            loginItemBefore = readHostLoginItemStatus();
            const unregistered = await this.teardownMacLoginItem(
              "host-controller-remove",
              () => {
                started = true;
              },
            );
            if (unregistered.kind !== "acquired")
              return started
                ? incomplete()
                : this.desktopContenderRefusal(unregistered);
            if (
              unregistered.result === "terminal-run" ||
              unregistered.result === "run-unconfirmed"
            )
              return this.terminalRunRefusal(
                "removeTraycer",
                unregistered.result,
              );
            if (unregistered.result !== "unregistered")
              return started
                ? incomplete()
                : this.loginItemTeardownRefusal(unregistered.result, true);
            removedLoginItem = true;
            started = true;
          }
          const raw = await this.streamBundled<unknown>([
            "host",
            "uninstall",
            "--all",
            "--require-stopped",
          ]);
          started = true;
          const result = parseUninstallResult(
            raw,
            true,
            removedLoginItem && hostLoginItemRemoved(loginItemBefore),
          );
          this.hostLifecycle.ensureWatcherInstalled();
          await this.hostLifecycle.reloadSnapshotFromDisk();
          if (
            result.removedInstallDir &&
            (result.serviceRegistrationRetained !== true ||
              result.serviceWarning !== null)
          )
            await markHostRemovedByUser();
          return {
            kind: "ok",
            value: {
              removedHost: result.removedInstallDir,
              deregisteredService: result.serviceUninstalled,
              serviceRegistrationRetained: result.serviceRegistrationRetained,
              removedLoginItem,
              serviceWarning: result.serviceWarning,
            },
          };
        } catch (err) {
          started ||= this.removalStarted || cliTurnedOffStartup(err);
          if (started) return incomplete();
          return uninstallBusyAsDeferred(
            this.classifyMutationSubprocessError<RemoveTraycerOk>(
              err,
              "retry-with-force",
            ),
          );
        } finally {
          if (!started && !prior.removalIncomplete) {
            if (prior.removedByUser) await markHostRemovedByUser();
            else await clearHostRemovedByUser();
          }
        }
      },
    );
  }
}

/** What an apply or activation came to, or `null` when it says nothing new. */
function concludedOutcome(
  outcome: MutationOutcome<unknown>,
  hostRunning: boolean,
): "complete" | "parked" | "failed" | null {
  if (outcome.kind !== "ok" && outcome.message === HOST_REMOVED_BY_USER_MESSAGE)
    return null;
  switch (outcome.kind) {
    case "ok":
      return hostRunning ? "complete" : null;
    case "busy":
    case "deferred":
      return "parked";
    case "failed":
    case "installed-not-converged":
      return "failed";
    case "stage-fingerprint-mismatch":
      return null;
  }
}

/** A `host apply` of this version whose bytes have not been seen running. */
function waitingApply(
  recorded: HostUpdateLastAttempt | null,
  targetVersion: string,
): HostUpdateLastAttempt | null {
  return recorded?.command === "host apply" &&
    recorded.targetVersion === targetVersion &&
    (recorded.outcome === "applied" || recorded.outcome === "parked")
    ? recorded
    : null;
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Busy before shutdown changes no startup setting. */
function cliTurnedOffStartup(err: unknown): boolean {
  return (
    err instanceof TraycerCliError &&
    err.details !== null &&
    typeof err.details === "object" &&
    "serviceDeregistrationRequested" in err.details &&
    err.details.serviceDeregistrationRequested === true
  );
}

function uninstallBusyAsDeferred<T>(
  outcome: MutationOutcome<T>,
): MutationOutcome<T> {
  return outcome.kind === "busy"
    ? { kind: "deferred", message: HOST_UNINSTALL_HOST_BUSY_MESSAGE }
    : outcome;
}

/**
 * A refused uninstall that had already turned off the host's automatic start
 * says so. The host-running and host-busy refusals' own messages already do.
 */
function withStartupTurnedOff<T>(
  outcome: MutationOutcome<T>,
  turnedOff: boolean,
): MutationOutcome<T> {
  if (
    !turnedOff ||
    outcome.kind === "ok" ||
    !("message" in outcome) ||
    outcome.message === HOST_UNINSTALL_HOST_RUNNING_MESSAGE
  ) {
    return outcome;
  }
  // Automatic start was turned off, so "Nothing changed." would be false.
  const reason =
    outcome.message === HOST_RUN_UNCONFIRMED_MESSAGE
      ? HOST_RUN_UNCONFIRMED_DETAIL
      : outcome.message;
  return {
    ...outcome,
    message: `${HOST_STARTUP_TURNED_OFF_NOTE} ${reason}`,
  };
}
