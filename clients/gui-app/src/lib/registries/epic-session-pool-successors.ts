import type { SessionRebuildBackoff } from "@/lib/host/session-rebuild-backoff";
import {
  attributeEpicSessionTransportClose,
  isEpicSessionHandleDead,
} from "./epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

interface PoolSuccessorOptions {
  readonly open: () => OpenEpicStoreHandle;
  readonly backoff: SessionRebuildBackoff;
  readonly deadline: number;
  readonly onDelay: (atCapacity: boolean) => void;
  readonly onBuildError: (cause: unknown) => void;
  readonly onDecision: (handle: OpenEpicStoreHandle) => void;
}

/**
 * The outgoing editor owns the document until one pool worker has both
 * matching snapshots. Give a slow first attempt one concurrent alternative.
 * A clock never retires a live subscription. Terminal verdicts also win so
 * the controller applies its usual access-loss, deletion and refusal policy.
 */
export function createPoolSuccessors(options: PoolSuccessorOptions) {
  const attempts = new Map<OpenEpicStoreHandle, () => void>();
  let active = true;
  let delayed = false;
  let deadlineTimer: number | undefined;

  function showDelay(): void {
    if (active && delayed) options.onDelay(attempts.size === 2);
  }

  function remove(handle: OpenEpicStoreHandle): void {
    attempts.get(handle)?.();
    attempts.delete(handle);
    attributeEpicSessionTransportClose(handle, "repoint");
    handle.dispose();
  }

  function stop(winner: OpenEpicStoreHandle | undefined): void {
    if (!active) return;
    active = false;
    window.clearTimeout(deadlineTimer);
    options.backoff.cancel();
    if (winner !== undefined) {
      attempts.get(winner)?.();
      attempts.delete(winner);
    }
    for (const handle of attempts.keys()) remove(handle);
  }

  function decide(handle: OpenEpicStoreHandle): void {
    if (!active || !attempts.has(handle)) return;
    const state = handle.store.getState();
    if (
      state.accessLost ||
      state.epicDeleted !== null ||
      state.poolTaskStatus === "replace" ||
      state.poolTaskStatus === "failed" ||
      (delayed &&
        state.snapshotFetchError !== null &&
        state.snapshotFetchError.code !== "EPIC_ACCESS_DENIED") ||
      (state.snapshotLoaded && state.poolTaskStatus === "status-ready")
    ) {
      stop(handle);
      options.onDecision(handle);
    } else if (
      isEpicSessionHandleDead(handle) ||
      (state.hostTransportStatus === "closed" &&
        state.snapshotFetchError === null)
    ) {
      remove(handle);
      showDelay();
      options.backoff.request(handle, open);
    }
  }

  function open(): void {
    if (!active || attempts.size === 2) return;
    let handle: OpenEpicStoreHandle;
    try {
      handle = options.open();
    } catch (cause) {
      options.onBuildError(cause);
      delayed = true;
      showDelay();
      options.backoff.request({}, open);
      return;
    }
    attempts.set(
      handle,
      handle.store.subscribe(() => decide(handle)),
    );
    decide(handle);
    showDelay();
  }

  return {
    start(): void {
      deadlineTimer = window.setTimeout(
        () => {
          delayed = true;
          // A terminal response can already be waiting for a corroborating lane.
          for (const handle of attempts.keys()) decide(handle);
          if (attempts.size > 0) open();
          showDelay();
        },
        Math.max(0, options.deadline - Date.now()),
      );
      open();
    },
    pending: () => active,
    retry: (): void => {
      if (!active || attempts.size === 2) return;
      options.backoff.cancel();
      open();
    },
    runtimeFailed: (handle: OpenEpicStoreHandle | null): boolean => {
      if (handle === null || !attempts.has(handle)) return false;
      // Let the spawner finish terminating the worker first.
      queueMicrotask(() => decide(handle));
      return true;
    },
    stop: () => stop(undefined),
  };
}
