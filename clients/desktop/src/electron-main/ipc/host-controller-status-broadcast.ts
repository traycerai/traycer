import { isDeepStrictEqual } from "node:util";
import { scrubSupportText } from "@traycer/protocol/utils/text/support-scrub";
import { log } from "../app/logger";
import { RunnerHostEvent } from "../../ipc-contracts/ipc-channels";
import type {
  HostControllerStatus,
  LocalAttemptFacts,
  MutationLaneStatus,
} from "../host/host-controller-types";
import type { IpcHostController } from "./runner-ipc-bridge";

// The download lane has no live push observer on `HostController` (by
// design - `runDownloadLane` only mutates `this.downloadStatus` in place;
// see its cleanup-path comment anticipating this ticket). Poll tightly only
// while a download is actually in flight; a low-frequency idle floor
// catches any other externally-driven transition (e.g. a `stageLatest()`
// kicked off by the launch converge reconcile before any window subscribed).
// The floor stays armed for the bridge's life because several of those
// transitions have no event in this process: a host that dies, or that its
// service manager starts, changes `reachable` without writing anything this
// process watches, and the install, staged and attempt records are also
// written by the CLI and by the host itself.
//
// The tight cadence has a SECOND trigger since D13: a durable attempt whose
// holder Desktop has positively probed as live. That is the host-down window -
// no `host.status` is answering, so this poll is the renderer's only source of
// phase changes, and at the idle floor a whole restart can pass between two
// reads. Neither trigger knows about the other; either one arms the timer.
const ACTIVE_POLL_MS = 750;
const IDLE_POLL_MS = 5_000;

/**
 * How long the live cadence survives an attempt that stops ADVANCING.
 *
 * Liveness alone is not progress: a held lock with a record that never moves
 * is a wedged executor, and polling it at 750 ms forever costs a `getStatus`
 * (three JSON reads, a reachability probe and now a holder probe) every tick
 * for information that is not changing. So the fast lane is armed by liveness
 * and KEPT by movement - a fresh `(generation, sequence)`, or a new attempt
 * entirely - and otherwise falls back to the idle floor, which still observes
 * everything, just less often.
 */
const ATTEMPT_ADVANCE_WINDOW_MS = 60_000;

type MutationStatusObserver = {
  onMutationStatus(
    listener: (status: MutationLaneStatus | null) => void,
  ): () => void;
};

function hasMutationStatus(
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
  readonly options: { readonly hostController: IpcHostController };
  readonly disposeFns: Array<() => void>;
  readonly readActivationPollGeneration?:
    | ((status: HostControllerStatus) => number | null)
    | null;
  fanOut(channel: string, payload: unknown): void;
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
  };
}

// Extra in-process listeners keyed by bridge instance, so main-process code
// outside the IPC layer (the app-menu "Update to X" gating in
// `desktop-startup.ts`) can react to the same broadcast ticks that already
// drive the renderer push, instead of standing up a second poll loop.
const extraListeners = new WeakMap<
  HostControllerStatusBroadcastBridge,
  Set<StatusListener>
>();

// Per bridge, what `noteHostControllerStatusServed` runs.
const servedReadHooks = new WeakMap<
  HostControllerStatusBroadcastBridge,
  () => void
>();

/**
 * Tells the broadcast that a window was just answered a status read of its
 * own (the `traycerHostControllerStatusGet` invoke). Called from the invoke
 * handler, synchronously before it returns its answer.
 */
export function noteHostControllerStatusServed(
  bridge: HostControllerStatusBroadcastBridge,
): void {
  servedReadHooks.get(bridge)?.();
}

/**
 * Subscribes to every status tick this module already computes (mutation
 * push + download-lane poll), whether or not the status changed. Returns an
 * unsubscribe function. Safe to call before or after
 * `registerHostControllerStatusBroadcast` - the listener set is created
 * lazily.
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
 * `RunnerHostEvent.hostControllerStatusChange`. The mutation lane pushes
 * immediately via `HostController`'s own observers
 * (`onMutationProgress`/`onMutationStatus`); the download lane is polled
 * (see interval rationale above). A window is sent a status only when it
 * differs from the last one sent, or after a status read of its own. Returns
 * a disposer, wired into `bridge.disposeFns` by the caller like every other
 * subscription in this module.
 */
export function registerHostControllerStatusBroadcast(
  bridge: HostControllerStatusBroadcastBridge,
): void {
  const hostController = bridge.options.hostController;
  let activeTimer: NodeJS.Timeout | null = null;
  let disposed = false;
  let broadcastInFlight = false;
  let broadcastRequested = false;
  // What every window was last sent. A publication equal to it, `checkedAt`
  // aside, is not sent: the renderer stores a pushed status only when it
  // differs from the one it holds and never reads `checkedAt`, so the send
  // would only wake a hidden window. `null` after a failed read or send, so
  // the next publication goes out.
  let lastSent: HostControllerStatus | null = null;
  // A window's own status read can answer it with a status OLDER than the
  // last push (the read began before a change the push carried, and its
  // answer lands after the push), and that answer replaces the pushed one
  // there. So once a read has been answered, the next publication to BEGIN
  // is sent whatever it holds. It begins on a later macrotask than the
  // answer, after the invoke reply has left, so it reaches that window after
  // the reply.
  let resendOwed = false;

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
    // parks, interrupted and unknown reads all fall through to the idle floor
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

  const publish = async (): Promise<void> => {
    const forceSend = resendOwed;
    resendOwed = false;
    const source = await hostController.getStatus();
    const generation = bridge.readActivationPollGeneration?.(source) ?? null;
    const status =
      generation === null
        ? source
        : { ...source, activationPollGeneration: generation };
    if (disposed) return;
    const projected = projectHostControllerStatus(status);
    if (
      forceSend ||
      lastSent === null ||
      !isDeepStrictEqual(
        { ...lastSent, checkedAt: projected.checkedAt },
        projected,
      )
    ) {
      lastSent = projected;
      try {
        bridge.fanOut(RunnerHostEvent.hostControllerStatusChange, projected);
      } catch (err) {
        lastSent = null;
        // Isolated like the listener loop below so a dispatch failure (e.g. a
        // window destroyed mid-send) is never mistaken for an unhealthy
        // controller - the status read succeeded and polling cadence
        // decisions below still deserve to run on it.
        log.warn("[host-controller-status-broadcast] fanOut threw", { err });
      }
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
    // Both legs are evaluated on every publication, never short-circuited:
    // the advancement window has to see each observation to know whether the
    // record is still moving, and a download in flight must not hide that.
    const downloadInFlight =
      status.download !== null && status.download.lastError === null;
    const attemptLive = liveAttemptWantsFastPoll(
      status.localAttempt,
      Date.now(),
    );
    if (downloadInFlight || attemptLive) {
      ensureActivePolling();
    } else {
      stopActivePolling();
    }
  };

  // One `broadcast` fires per mutation-progress event, and a host install
  // streams thousands of them while it downloads. `getStatus()` is not cheap
  // (three JSON reads plus a TCP reachability probe), so letting those calls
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
  // terminal status) still gets its re-read instead of waiting out the idle
  // interval with the renderer stuck on a stale "active" status.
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
          lastSent = null;
          // Degrade to the idle floor while the controller is unhealthy - a
          // repeatedly-throwing getStatus must not keep the tight download
          // cadence (and its per-tick warn) alive indefinitely.
          stopActivePolling();
        }
      } while (broadcastRequested && !disposed);
    } finally {
      broadcastInFlight = false;
    }
  };

  const idleTimer = setInterval(() => {
    void broadcast();
  }, IDLE_POLL_MS);

  servedReadHooks.set(bridge, () => {
    setImmediate(() => {
      if (disposed) return;
      resendOwed = true;
      void broadcast();
    });
  });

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
    clearInterval(idleTimer);
    extraListeners.delete(bridge);
    servedReadHooks.delete(bridge);
  });
}
