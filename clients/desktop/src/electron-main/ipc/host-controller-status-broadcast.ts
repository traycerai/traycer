import { stat } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { scrubSupportText } from "@traycer/protocol/utils/text/support-scrub";
import { log } from "../app/logger";
import { RunnerHostEvent } from "../../ipc-contracts/ipc-channels";
import type {
  HostControllerStatus,
  IndeterminateHostStatusFiles,
  LocalAttemptFacts,
  MutationLaneStatus,
  UpdateDeferralBasis,
} from "../host/host-controller-types";
import { deriveActivationState, deriveUpdateReady } from "../host/host-state";
import { HOST_UPDATE_PARK_LATCH_TTL_MS } from "../host/host-update-park-latch";
import { appliedLocalHostCapability } from "../host/local-host-capability";
import type { IpcHostController, IpcHostLifecycle } from "./runner-ipc-bridge";
import { HOST_ENDPOINT_CHECK_TIMEOUT_MS } from "../host/host-endpoint-check-timeout";
import { probeLocalHostEndpoint } from "../host/local-host-endpoint";

// A status is re-read (`getStatus`: the status files, a WebSocket upgrade
// probe of the host and a `ps` for its identity) only when something it
// reads may have changed. The signals:
//
//   - mutation pushes (`onMutationProgress` / `onMutationStatus`);
//   - in-process inputs no mutation push follows (`onStatusInputsChanged`:
//     the latest version, a download starting or settling, the ensure
//     failure, the removed-by-user sentinel);
//   - the lifecycle's watcher edges and its published-snapshot changes (a
//     new pid, a reachability or availability verdict, an exit);
//   - a deadline the last read named, when the clock alone changes it
//     (`readTimedStatus().expiresAtMs`);
//   - a CHANGE CHECK every `CHANGE_CHECK_MS`, the backstop for every edge the
//     watcher drops or never reports: it `stat`s the status files (never
//     reads them) and asks the host a plain HTTP request, which its event
//     loop answers while it runs, with no upgrade and no `ps`. A different
//     fingerprint or a different answer re-reads. So does an answer that
//     disagrees with the last read (its own probe said otherwise), an answer
//     while the lifecycle still holds a `busy` verdict, a deadline the wall
//     clock passed while the machine slept, and a change in the activation
//     idle monitor's armed generation. Otherwise the check does nothing,
//     except while the last publication carried a probed attempt (below).
//     Under the `none` lifecycle policy, which has no snapshot, the request
//     goes to the endpoint the last read validated (`validatedEndpoint`).
//
// The download lane has no push observer for its progress (`runDownloadLane`
// mutates `downloadStatus` in place), so while a download is in flight the
// status is re-read every `ACTIVE_POLL_MS`. The same cadence runs while a
// durable attempt's holder is positively probed as live (D13): that is the
// host-down window, where no `host.status` answers and this read is the
// renderer's only source of phase changes. Neither trigger knows about the
// other; either one arms the timer.
//
// An attempt whose holder was probed (`live`, or indeterminate while the
// record is active) also re-reads on EVERY change check, changed or not, for
// as long as the last publication carried one. The renderer trusts a live holder
// proof for `LOCAL_LIVENESS_PROOF_MS` (5 s) from its probe, so the proof must
// be re-published within that window, including after the advance window
// below has dropped the 750 ms cadence. And a holder that crashed and left its
// lock behind changes no file: only the re-read's holder probe sees it.
const ACTIVE_POLL_MS = 750;
/**
 * Backstop interval for stat-only changes. Nominal budget from a hang seen only
 * here is this interval plus two {@link HOST_ENDPOINT_CHECK_TIMEOUT_MS} probes;
 * scheduling and I/O are not included.
 */
const CHANGE_CHECK_MS = 3_250;

/**
 * The full read's own endpoint budget, so a host that stops answering is seen
 * by the check exactly when a read would have seen it.
 */
const LIVENESS_TIMEOUT_MS = HOST_ENDPOINT_CHECK_TIMEOUT_MS;

/** A path the host routes nowhere: it answers 404 from its own request handler. */
const LIVENESS_PATH = "/desktop-status-liveness";

/** `setTimeout`'s largest delay; a later deadline re-arms from the re-read. */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

/**
 * How long the live cadence survives an attempt that stops ADVANCING.
 *
 * Liveness alone is not progress: a held lock with a record that never moves
 * is a wedged executor, and polling it at 750 ms forever costs a `getStatus`
 * (three JSON reads, a reachability probe and now a holder probe) every tick
 * for information that is not changing. So the fast lane is armed by liveness
 * and KEPT by movement - a fresh `(generation, sequence)`, or a new attempt
 * entirely - and otherwise falls back to the change signals above.
 */
const ATTEMPT_ADVANCE_WINDOW_MS = 60_000;

type MutationStatusObserver = {
  onMutationStatus(
    listener: (status: MutationLaneStatus | null) => void,
  ): () => void;
};

export function hasMutationStatus(
  hostController: IpcHostController,
): hostController is IpcHostController & MutationStatusObserver {
  return "onMutationStatus" in hostController;
}

type StatusListener = (status: HostControllerStatus) => void;

// Structural surface of `RunnerIpcBridge` this module depends on - declared
// here (like `IpcHostController` itself) so tests can pass a lightweight
// double instead of constructing the real class, whose private members make
// it unsatisfiable structurally.
export interface HostControllerStatusBroadcastBridge {
  readonly options: {
    readonly hostController: IpcHostController;
    readonly host: Pick<
      IpcHostLifecycle,
      "getSnapshot" | "on" | "off" | "onLifecycleRecordsChanged"
    >;
  };
  readonly disposeFns: Array<() => void>;
  readonly readActivationPollGeneration?:
    | ((status: HostControllerStatus) => number | null)
    | null;
  fanOut(channel: string, payload: unknown): void;
}

interface UnreadableStatusInputs {
  readonly install: boolean;
  readonly staged: boolean;
  readonly updateDeferral: boolean;
}

function unreadableStatusInputs(
  indeterminateFiles: IndeterminateHostStatusFiles | undefined,
  retryStatusFiles: boolean,
): UnreadableStatusInputs {
  return indeterminateFiles !== undefined
    ? {
        install: indeterminateFiles.install,
        staged: indeterminateFiles.staged,
        updateDeferral: indeterminateFiles.updateDeferral,
      }
    : {
        install: retryStatusFiles,
        staged: retryStatusFiles,
        updateDeferral: retryStatusFiles,
      };
}

/**
 * What a failed read of one input may still stand on. Each retained fact keeps
 * the evidence it was read with: the attempt facts their own deadline, an
 * activation binding the install's attested generation, and the deferral the
 * stage it stands for and its validity window. A fact whose evidence is
 * missing, names another stage or install, or falls outside its window is
 * dropped, never carried.
 */
interface RetentionEvidence {
  readonly nowMs: number;
  readonly attemptExpiresAtMs: number | null;
  readonly installedGeneration: string | null;
  readonly deferralBasis: UpdateDeferralBasis | null;
  readonly stagedStageId: string | null;
}

interface RetainedStatus {
  readonly status: HostControllerStatus;
  readonly attemptKept: boolean;
  readonly deferralKept: boolean;
}

function retainHealthyPublishedStatusFields(
  fresh: HostControllerStatus,
  prior: HostControllerStatus,
  unreadable: UnreadableStatusInputs,
  retryAttemptFacts: boolean,
  evidence: RetentionEvidence,
): RetainedStatus {
  const installUnreadable = unreadable.install;
  const stagedUnreadable = unreadable.staged;
  const deferralUnreadable = unreadable.updateDeferral;

  const installedVersion = installUnreadable
    ? prior.installedVersion
    : fresh.installedVersion;
  const installedRuntimeVersion = installUnreadable
    ? prior.installedRuntimeVersion
    : fresh.installedRuntimeVersion;
  const stagedVersion = stagedUnreadable
    ? prior.stagedVersion
    : fresh.stagedVersion;
  const updateReady =
    !installUnreadable && !stagedUnreadable
      ? fresh.updateReady
      : installedVersion === prior.installedVersion &&
          stagedVersion === prior.stagedVersion
        ? prior.updateReady
        : deriveUpdateReady(installedVersion, stagedVersion);
  let deferralKept = false;
  let updateDeferral: HostControllerStatus["updateDeferral"] = null;
  if (updateReady) {
    if (!deferralUnreadable && !stagedUnreadable) {
      updateDeferral = fresh.updateDeferral;
    } else if (
      prior.updateDeferral !== null &&
      evidence.deferralBasis !== null &&
      evidence.stagedStageId !== null &&
      evidence.deferralBasis.stageId === evidence.stagedStageId &&
      evidence.nowMs >=
        evidence.deferralBasis.expiresAtMs - HOST_UPDATE_PARK_LATCH_TTL_MS &&
      evidence.nowMs < evidence.deferralBasis.expiresAtMs
    ) {
      updateDeferral = prior.updateDeferral;
      deferralKept = true;
    }
  }
  const attemptKept =
    retryAttemptFacts &&
    prior.localAttempt !== null &&
    (evidence.attemptExpiresAtMs === null ||
      evidence.nowMs < evidence.attemptExpiresAtMs);
  let localAttempt = retryAttemptFacts
    ? attemptKept
      ? prior.localAttempt
      : null
    : fresh.localAttempt;
  if (
    retryAttemptFacts &&
    localAttempt !== null &&
    localAttempt.activationInstallGeneration !== undefined &&
    (localAttempt.phase !== "waiting-to-activate" ||
      (!installUnreadable &&
        evidence.installedGeneration !==
          localAttempt.activationInstallGeneration))
  ) {
    const { activationInstallGeneration: _dropped, ...unboundAttempt } =
      localAttempt;
    localAttempt = unboundAttempt;
  }
  if (
    !retryAttemptFacts &&
    installUnreadable &&
    localAttempt !== null &&
    localAttempt.phase === "waiting-to-activate" &&
    localAttempt.activationInstallGeneration === undefined &&
    prior.localAttempt !== null &&
    prior.localAttempt.activationInstallGeneration !== undefined &&
    prior.localAttempt.attemptId === localAttempt.attemptId &&
    prior.localAttempt.generation === localAttempt.generation &&
    prior.localAttempt.sequence === localAttempt.sequence
  ) {
    localAttempt = {
      ...localAttempt,
      activationInstallGeneration:
        prior.localAttempt.activationInstallGeneration,
    };
  }
  const activation =
    !installUnreadable || !fresh.reachable
      ? fresh.activation
      : fresh.runningRuntimeVersion === prior.runningRuntimeVersion &&
          prior.activation !== "unavailable"
        ? prior.activation
        : deriveActivationState(
            installedRuntimeVersion,
            fresh.runningRuntimeVersion,
          );
  return {
    status: {
      ...fresh,
      localAttempt,
      installedVersion,
      stagedVersion,
      installedRuntimeVersion,
      updateReady,
      activation,
      updateDeferral,
    },
    attemptKept,
    deferralKept,
  };
}

export function projectHostControllerStatus(
  status: HostControllerStatus,
): HostControllerStatus {
  const {
    localAttempt,
    download,
    mutation,
    lastEnsureFailure,
    updateDeferral,
    olderHostUpdate,
  } = status;
  return {
    ...status,
    localAttempt:
      localAttempt?.error == null
        ? localAttempt
        : {
            ...localAttempt,
            error: {
              ...localAttempt.error,
              message: scrubSupportText(localAttempt.error.message),
            },
          },
    download:
      download?.lastError == null
        ? download
        : {
            ...download,
            lastError: scrubSupportText(download.lastError),
          },
    mutation:
      mutation?.progress?.message == null
        ? mutation
        : {
            ...mutation,
            progress: {
              ...mutation.progress,
              message: scrubSupportText(mutation.progress.message),
            },
          },
    lastEnsureFailure:
      lastEnsureFailure === null
        ? null
        : {
            ...lastEnsureFailure,
            message: scrubSupportText(lastEnsureFailure.message),
          },
    updateDeferral:
      updateDeferral === null
        ? null
        : {
            ...updateDeferral,
            message: scrubSupportText(updateDeferral.message),
          },
    ...(olderHostUpdate?.kind === "failed"
      ? {
          olderHostUpdate: {
            ...olderHostUpdate,
            message: scrubSupportText(olderHostUpdate.message),
          },
        }
      : {}),
  };
}

function earliestDeadline(
  ...deadlines: readonly (number | null)[]
): number | null {
  let earliest: number | null = null;
  for (const deadline of deadlines) {
    if (deadline !== null && (earliest === null || deadline < earliest)) {
      earliest = deadline;
    }
  }
  return earliest;
}

/** `stat` identity of each file, in order; a missing file reads as its error code. */
async function fingerprintFiles(paths: readonly string[]): Promise<string> {
  const parts = await Promise.all(
    paths.map(async (path) => {
      try {
        const stats = await stat(path);
        return `${stats.ino}:${stats.size}:${stats.mtimeMs}`;
      } catch (err) {
        return err instanceof Error && "code" in err
          ? `!${String(err.code)}`
          : "!";
      }
    }),
  );
  return parts.join("|");
}

type HostLiveness = "none" | "answering" | "silent";

/**
 * Whether the host's HTTP server answers at all: a `HEAD` of
 * {@link LIVENESS_PATH} on this computer's own address
 * ({@link probeLocalHostEndpoint}), where any response is an answer. The
 * published `reachable` always comes from the full status read this check
 * triggers, never from the check itself.
 */
async function probeHostLiveness(
  websocketUrl: string | null,
): Promise<HostLiveness> {
  if (websocketUrl === null) return "none";
  const answered = await probeLocalHostEndpoint(
    websocketUrl,
    { kind: "answer", path: LIVENESS_PATH },
    LIVENESS_TIMEOUT_MS,
  );
  return answered ? "answering" : "silent";
}

// Extra in-process listeners keyed by bridge instance, so main-process code
// outside the IPC layer (the app-menu "Update to X" gating in
// `desktop-startup.ts`) can react to the same broadcast ticks that already
// drive the renderer push, instead of standing up a second poll loop.
const extraListeners = new WeakMap<
  HostControllerStatusBroadcastBridge,
  Set<StatusListener>
>();

/**
 * Subscribes to every status publication this module already computes (see
 * the signals at the top of this file). Returns an unsubscribe function. Safe to call
 * before or after `registerHostControllerStatusBroadcast` - the listener
 * set is created lazily.
 */
export function onHostControllerStatusBroadcast(
  bridge: HostControllerStatusBroadcastBridge,
  listener: StatusListener,
): () => void {
  let listeners = extraListeners.get(bridge);
  if (listeners === undefined) {
    listeners = new Set();
    extraListeners.set(bridge, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners?.delete(listener);
  };
}

/**
 * Broadcasts the canonical two-lane `HostControllerStatus` (Host Update
 * Layer Redesign Tech Plan) to every renderer window on
 * `RunnerHostEvent.hostControllerStatusChange`, on the signals listed at the
 * top of this file. Its subscriptions and timers are disposed through
 * `bridge.disposeFns`, like every other subscription on the bridge.
 */
export function registerHostControllerStatusBroadcast(
  bridge: HostControllerStatusBroadcastBridge,
): void {
  const hostController = bridge.options.hostController;
  const host = bridge.options.host;
  let activeTimer: NodeJS.Timeout | null = null;
  let expiryTimer: NodeJS.Timeout | null = null;
  // The deadline the timer above is armed for. The timer counts only time the
  // machine is awake, so each check also re-reads once the wall clock has
  // passed it (after sleep). A step back can also revive an expired latch
  // or put a standing one in the future, even with no deadline armed.
  let deadlineAtMs: number | null = null;
  let lastClockMs = Date.now();
  // Retry partial reads on the next check, with separate backoff for
  // status files and for the attempt record so unrelated file errors do not
  // delay a probed restart read. Persistent failures back off to 16 checks.
  let statusFilesRetryInterval = 0;
  let statusFilesChecksUntilRetry = 0;
  let attemptFactsRetryInterval = 0;
  let attemptFactsChecksUntilRetry = 0;
  // The evidence each retained fact stands on, taken from the last read that
  // saw its input whole: the attempt facts' own deadline and the stage and
  // expiry of the standing deferral. A failed read keeps them, never extends
  // them, and a fact past its deadline is dropped instead of being re-armed.
  let attemptExpiresAtMs: number | null = null;
  let deferralBasis: UpdateDeferralBasis | null = null;
  // Direct partial reads already answered by a publication.
  let deliveredDirectRepairs = 0;
  // What the last publication said, for the check to compare against: whether
  // it holds an attempt whose holder is being probed, whether the host was
  // reachable, the status it was read from and its activation poll generation.
  let lastPublishedProbing = false;
  let lastPublished: {
    readonly source: HostControllerStatus;
    readonly status: HostControllerStatus;
    readonly reachable: boolean;
    readonly generation: number | null;
  } | null = null;
  // What the last change check saw. A failed status read clears it, so the
  // next check re-reads rather than waiting for another change.
  let lastObserved: {
    readonly fingerprint: string;
    readonly liveness: HostLiveness;
  } | null = null;
  // The local endpoint the last full read validated. Under the `none`
  // lifecycle policy the snapshot stays null for the life of the process
  // (`disableLocalHostTracking`), so the check asks this instead: a host
  // started separately is then seen to stop answering, and to answer, within
  // a check, at no read while the answer holds. Only the read decides
  // reachability and identity.
  let validatedEndpoint: string | null = null;
  let disposed = false;
  let broadcastInFlight = false;
  let broadcastRequested = false;

  const stopActivePolling = (): void => {
    if (activeTimer === null) return;
    clearInterval(activeTimer);
    activeTimer = null;
  };

  const ensureActivePolling = (): void => {
    if (activeTimer !== null || disposed) return;
    activeTimer = setInterval(() => {
      void broadcast();
    }, ACTIVE_POLL_MS);
  };

  // The advancement window, per BRIDGE (this closure is one registration).
  // Two windows watching the same host each keep their own, which is correct:
  // the window is about what THIS broadcaster has published, and a bridge
  // registered mid-attempt has seen no advance yet and must not inherit
  // another's.
  let attemptAdvance: {
    readonly attemptId: string;
    readonly generation: number;
    readonly sequence: number;
    readonly atMs: number;
  } | null = null;

  const liveAttemptWantsFastPoll = (
    localAttempt: LocalAttemptFacts | null,
    nowMs: number,
  ): boolean => {
    // `live` already implies an active record - it is minted only for one - so
    // parks, interrupted and unknown reads all fall through to the change signals
    // without a second test of the phase here.
    if (localAttempt === null || localAttempt.liveness !== "live") return false;
    const seen = attemptAdvance;
    const advanced =
      seen === null ||
      seen.attemptId !== localAttempt.attemptId ||
      localAttempt.generation > seen.generation ||
      (localAttempt.generation === seen.generation &&
        localAttempt.sequence > seen.sequence);
    if (advanced) {
      attemptAdvance = {
        attemptId: localAttempt.attemptId,
        generation: localAttempt.generation,
        sequence: localAttempt.sequence,
        atMs: nowMs,
      };
      return true;
    }
    const elapsedMs = nowMs - seen.atMs;
    if (elapsedMs < 0) {
      // A backward wall-clock step (the pitfall the holder cache's own TTL
      // guards) would otherwise hold the window open until the clock caught
      // up - hours, on an unchanging record. Re-anchor and let the 60 s run
      // again from here.
      attemptAdvance = { ...seen, atMs: nowMs };
      return true;
    }
    return elapsedMs < ATTEMPT_ADVANCE_WINDOW_MS;
  };

  // One timer, for the deadline the latest read named. A read that names none
  // (or a later one) replaces it, so a superseded deadline never fires.
  const armExpiry = (expiresAtMs: number | null): void => {
    if (expiryTimer !== null) {
      clearTimeout(expiryTimer);
      expiryTimer = null;
    }
    deadlineAtMs = expiresAtMs;
    if (expiresAtMs === null || disposed) return;
    const delayMs = Math.min(
      Math.max(expiresAtMs - Date.now(), 0),
      MAX_TIMER_DELAY_MS,
    );
    expiryTimer = setTimeout(() => {
      expiryTimer = null;
      void broadcast();
    }, delayMs);
  };

  const publish = async (): Promise<void> => {
    lastClockMs = Date.now();
    const {
      status: rawSource,
      expiresAtMs,
      indeterminateStatusFiles,
      retryStatusFilesOnChangeCheck,
      retryAttemptFactsOnChangeCheck,
      localAttemptExpiresAtMs,
      installedGeneration,
      stagedStageId,
      updateDeferralBasis,
      directRepairs,
      hostEndpoint,
    } = await hostController.readTimedStatus();
    if (disposed) return;
    validatedEndpoint = hostEndpoint ?? null;
    const nowMs = Date.now();
    const retryStatusFiles = Boolean(
      retryStatusFilesOnChangeCheck ||
      indeterminateStatusFiles?.install ||
      indeterminateStatusFiles?.staged ||
      indeterminateStatusFiles?.updateDeferral ||
      indeterminateStatusFiles?.reachability,
    );
    const retryAttemptFacts = Boolean(retryAttemptFactsOnChangeCheck);
    const indeterminateRead = retryStatusFiles || retryAttemptFacts;
    statusFilesRetryInterval = retryStatusFiles
      ? Math.min(16, Math.max(1, statusFilesRetryInterval * 2))
      : 0;
    statusFilesChecksUntilRetry = statusFilesRetryInterval;
    attemptFactsRetryInterval = retryAttemptFacts
      ? Math.min(16, Math.max(1, attemptFactsRetryInterval * 2))
      : 0;
    attemptFactsChecksUntilRetry = attemptFactsRetryInterval;
    const rawAttempt = rawSource.localAttempt;
    lastPublishedProbing =
      rawAttempt !== null &&
      rawAttempt.livenessObservedAtMs !== null &&
      rawAttempt.liveness !== "interrupted";
    const unreadable = unreadableStatusInputs(
      indeterminateStatusFiles,
      retryStatusFiles,
    );
    const retained =
      indeterminateRead && lastPublished !== null
        ? retainHealthyPublishedStatusFields(
            rawSource,
            lastPublished.source,
            unreadable,
            retryAttemptFacts,
            {
              nowMs,
              attemptExpiresAtMs,
              installedGeneration: installedGeneration ?? null,
              deferralBasis,
              stagedStageId: stagedStageId ?? null,
            },
          )
        : null;
    const source = retained === null ? rawSource : retained.status;
    if (!retryAttemptFacts) {
      attemptExpiresAtMs = localAttemptExpiresAtMs ?? null;
    } else if (retained === null || !retained.attemptKept) {
      attemptExpiresAtMs = null;
    }
    if (!unreadable.staged && !unreadable.updateDeferral) {
      deferralBasis = updateDeferralBasis ?? null;
    } else if (retained === null || !retained.deferralKept) {
      deferralBasis = null;
    }
    // Only the deadlines of facts this publication still carries are armed: a
    // fact past its deadline was dropped above, so repeated read failures never
    // re-arm an expired timer.
    armExpiry(
      earliestDeadline(
        expiresAtMs,
        retained?.attemptKept === true ? attemptExpiresAtMs : null,
        retained?.deferralKept === true && deferralBasis !== null
          ? deferralBasis.expiresAtMs
          : null,
      ),
    );
    const generation = bridge.readActivationPollGeneration?.(source) ?? null;
    const status =
      generation === null
        ? source
        : { ...source, activationPollGeneration: generation };
    // A direct read that came back partial holds an answer the renderer may
    // still show even though this publication equals the last one. Deliver the
    // publication once for those, however many inputs are still unreadable.
    const directRepairDue = (directRepairs ?? 0) > deliveredDirectRepairs;
    deliveredDirectRepairs = Math.max(
      deliveredDirectRepairs,
      directRepairs ?? 0,
    );
    const unchangedIndeterminate =
      indeterminateRead &&
      !directRepairDue &&
      lastPublished !== null &&
      isDeepStrictEqual(lastPublished.status, {
        ...status,
        checkedAt: lastPublished.status.checkedAt,
      });
    if (!unchangedIndeterminate) {
      lastPublished = {
        source,
        status,
        reachable: status.reachable,
        generation,
      };
      try {
        bridge.fanOut(
          RunnerHostEvent.hostControllerStatusChange,
          projectHostControllerStatus(status),
        );
      } catch (err) {
        // Isolated like the listener loop below so a dispatch failure (e.g. a
        // window destroyed mid-send) is never mistaken for an unhealthy
        // controller - the status read succeeded and polling cadence decisions
        // below still deserve to run on it.
        log.warn("[host-controller-status-broadcast] fanOut threw", { err });
      }
      for (const listener of extraListeners.get(bridge) ?? []) {
        try {
          listener(status);
        } catch (err) {
          log.warn("[host-controller-status-broadcast] listener threw", {
            err,
          });
        }
      }
    }
    // Both legs are evaluated on every publication, never short-circuited:
    // the advancement window has to see each observation to know whether the
    // record is still moving, and a download in flight must not hide that.
    const downloadInFlight =
      rawSource.download !== null && rawSource.download.lastError === null;
    const attemptLive = liveAttemptWantsFastPoll(rawAttempt, Date.now());
    if (downloadInFlight || attemptLive) {
      ensureActivePolling();
    } else {
      stopActivePolling();
    }
  };

  // One `broadcast` fires per mutation-progress event, and a host install
  // streams thousands of them while it downloads. `getStatus()` is not cheap
  // (four file reads, a WebSocket upgrade probe and a `ps`), so letting those calls
  // overlap buried libuv's four-thread pool under thousands of concurrent fs
  // operations and starved the main process event loop - the "Traycer is not
  // responding" dialogs seen while installing.
  //
  // Serializing collapses a burst into the only status the renderer actually
  // needs: whatever holds once the burst settles. The trailing re-run keeps
  // the last event from being the one dropped. Ordering is structural now,
  // so the publication-generation counters this used to carry are gone -
  // nothing can arrive out of order when only one read is ever in flight.
  //
  // A failed read costs only its own publication: the drain loop keeps going,
  // so a tick queued behind the failure (which may carry the mutation's
  // terminal status) still gets its re-read instead of waiting for the next
  // change signal with the renderer stuck on a stale "active" status.
  const broadcast = async (): Promise<void> => {
    if (disposed) return;
    if (broadcastInFlight) {
      broadcastRequested = true;
      return;
    }
    broadcastInFlight = true;
    try {
      do {
        broadcastRequested = false;
        try {
          await publish();
        } catch (err) {
          log.warn("[host-controller-status-broadcast] getStatus failed", {
            err,
          });
          // Degrade to the change signals while the controller is unhealthy - a
          // repeatedly-throwing getStatus must not keep the tight download
          // cadence (and its per-tick warn) alive indefinitely.
          stopActivePolling();
          lastObserved = null;
        }
      } while (broadcastRequested && !disposed);
    } finally {
      broadcastInFlight = false;
    }
  };

  // The first check has nothing to compare against and always re-reads, so
  // the first publication lands one interval after registration.
  let checkInFlight = false;
  const checkForChanges = async (): Promise<void> => {
    if (checkInFlight || disposed) return;
    checkInFlight = true;
    try {
      const [fingerprint, liveness] = await Promise.all([
        fingerprintFiles(hostController.statusInputFiles()),
        probeHostLiveness(
          host.getSnapshot()?.websocketUrl ??
            (appliedLocalHostCapability() === "none"
              ? validatedEndpoint
              : null),
        ),
      ]);
      if (disposed) return;
      const previous = lastObserved;
      lastObserved = { fingerprint, liveness };
      const published = lastPublished;
      const nowMs = Date.now();
      const clockMovedBack = nowMs < lastClockMs;
      lastClockMs = nowMs;
      const statusFilesRetryDue = statusFilesChecksUntilRetry === 1;
      if (statusFilesChecksUntilRetry > 0) statusFilesChecksUntilRetry -= 1;
      const attemptFactsRetryDue = attemptFactsChecksUntilRetry === 1;
      if (attemptFactsChecksUntilRetry > 0) attemptFactsChecksUntilRetry -= 1;
      if (
        statusFilesRetryDue ||
        attemptFactsRetryDue ||
        clockMovedBack ||
        lastPublishedProbing ||
        previous === null ||
        previous.fingerprint !== fingerprint ||
        previous.liveness !== liveness ||
        // The check's answer and the last full read can disagree (the read's
        // upgrade probe failed where this request was answered, or the other
        // way): the published answer stays current only if each check reads
        // again until they agree.
        published === null ||
        (liveness === "answering") !== published.reachable ||
        // A read's endpoint probe is also what repairs the lifecycle's
        // `busy` verdict (`noteEndpointAnswered`): while the host answers
        // and that verdict stands, read again so the repair still lands
        // within a check.
        (liveness === "answering" &&
          host.getSnapshot()?.availability === "busy") ||
        (deadlineAtMs !== null && nowMs >= deadlineAtMs) ||
        // The activation idle monitor's armed generation lives in memory
        // and changes with no file or push behind it.
        (bridge.readActivationPollGeneration?.(published.source) ?? null) !==
          published.generation
      ) {
        void broadcast();
      }
    } finally {
      checkInFlight = false;
    }
  };
  const changeCheckTimer = setInterval(() => {
    void checkForChanges();
  }, CHANGE_CHECK_MS);

  const onSnapshotChange = (): void => {
    void broadcast();
  };
  host.on("change", onSnapshotChange);
  bridge.disposeFns.push(() => {
    host.off("change", onSnapshotChange);
  });
  bridge.disposeFns.push(
    host.onLifecycleRecordsChanged(() => {
      void broadcast();
    }),
  );
  bridge.disposeFns.push(
    hostController.onStatusInputsChanged(() => {
      void broadcast();
    }),
  );

  bridge.disposeFns.push(
    hostController.onMutationProgress(() => {
      void broadcast();
    }),
  );
  if (hasMutationStatus(hostController)) {
    bridge.disposeFns.push(
      hostController.onMutationStatus(() => {
        void broadcast();
      }),
    );
  }
  bridge.disposeFns.push(() => {
    disposed = true;
    stopActivePolling();
    clearInterval(changeCheckTimer);
    armExpiry(null);
    extraListeners.delete(bridge);
  });
}
