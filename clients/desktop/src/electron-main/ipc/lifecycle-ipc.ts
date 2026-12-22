import { app, type Event, type WebContents } from "electron";
import { log } from "../app/logger";
import { RunnerHostInvoke } from "../../ipc-contracts/ipc-channels";
import type {
  CrossWindowUnsyncableReport,
  UnsyncedEditsSnapshot,
  UnsyncedEditsSnapshotEntry,
} from "../../ipc-contracts/app-lifecycle-types";
import {
  parseFreshSnapshotResponse,
  parseQuitDecisionResponse,
  parseRequestId,
  parseUnsyncedSnapshot,
} from "./ipc-parsers";
import type { RunnerIpcBridge } from "./runner-ipc-bridge";

/**
 * How long the update/move door waits for ready windows to answer a
 * `reviewOnly: true` snapshot poll before falling back to cached ambient rows.
 */
const UPDATE_FRESH_UNSYNCED_SNAPSHOT_TIMEOUT_MS = 500;
const ERR_ABORTED = -3;

export function registerLifecycleIpc(bridge: RunnerIpcBridge): void {
  const windowListeners = new Map<string, () => void>();
  const detachWindow = (windowId: string): void => {
    windowListeners.get(windowId)?.();
    windowListeners.delete(windowId);
  };
  const observeWindow = (windowId: string, contents: WebContents): void => {
    if (windowListeners.has(windowId)) return;
    const target: Partial<Pick<WebContents, "on" | "removeListener">> =
      contents;
    if (target.on === undefined || target.removeListener === undefined) return;
    const reset = (): void => bridge.markRendererUnavailable(windowId);
    const failLoad = (
      _event: Event,
      errorCode: number,
      _errorDescription: string,
      _validatedURL: string,
      isMainFrame: boolean,
    ): void => {
      if (isMainFrame && errorCode !== ERR_ABORTED) reset();
    };
    const destroyed = (): void => detachWindow(windowId);
    contents.on("render-process-gone", reset);
    contents.on("did-navigate", reset);
    contents.on("did-fail-load", failLoad);
    contents.on("destroyed", destroyed);
    windowListeners.set(windowId, () => {
      contents.removeListener("render-process-gone", reset);
      contents.removeListener("did-navigate", reset);
      contents.removeListener("did-fail-load", failLoad);
      contents.removeListener("destroyed", destroyed);
    });
  };
  const prune = (): void => {
    for (const windowId of Array.from(windowListeners.keys())) {
      if (bridge.windowRegistry.getRecordById(windowId) === null) {
        detachWindow(windowId);
      }
    }
  };
  bridge.windowRegistry.on("change", prune);
  bridge.disposeFns.push(() => {
    bridge.windowRegistry.off("change", prune);
    for (const windowId of Array.from(windowListeners.keys())) {
      detachWindow(windowId);
    }
  });

  bridge.handleInvoke(RunnerHostInvoke.appLifecycleQuit, () => {
    log.info("[runner-ipc] app quit requested by renderer");
    app.quit();
  });

  bridge.handleInvoke(
    RunnerHostInvoke.setUnsyncedEditsSnapshot,
    (event, snapshot: unknown) => {
      const windowId = bridge.resolveSenderWindowId(event);
      if (windowId === null) {
        log.warn(
          "[runner-ipc] setUnsyncedEditsSnapshot from unknown window",
          {},
        );
        return;
      }
      bridge.appLifecycleReadyWindowIds.add(windowId);
      observeWindow(windowId, event.sender);
      bridge.recordUnsyncedSnapshot(windowId, parseUnsyncedSnapshot(snapshot));
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.respondToQuitRequest,
    (event, response: unknown) => {
      const windowId = bridge.resolveSenderWindowId(event);
      if (windowId === null) {
        log.warn("[runner-ipc] respondToQuitRequest from unknown window", {});
        return;
      }
      const parsed = parseQuitDecisionResponse(response);
      if (parsed === null) {
        log.warn("[runner-ipc] quit decision missing request ID", { windowId });
        return;
      }
      const waiter = bridge.quitDecisions.take(windowId, parsed.requestId);
      if (waiter !== null) {
        const decision =
          parsed.decision === "userConfirmedDiscard" &&
          (parsed.snapshotRevision ?? 0) < waiter.requiredSnapshotRevision
            ? "userCancelled"
            : parsed.decision;
        const close =
          decision === "userCancelled" && waiter.retryable
            ? bridge.windowCloseAttempts.get(windowId)
            : undefined;
        waiter.resolve(decision);
        return close;
      } else {
        log.warn("[runner-ipc] respondToQuitRequest received with no waiter", {
          decision: parsed.decision,
          requestId: parsed.requestId,
          windowId,
        });
      }
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.acknowledgeQuitRequest,
    (event, requestId: unknown) => {
      const windowId = bridge.resolveSenderWindowId(event);
      if (windowId === null) {
        log.warn("[runner-ipc] acknowledgeQuitRequest from unknown window", {});
        return;
      }
      const parsedRequestId = parseRequestId(requestId);
      if (parsedRequestId === null) {
        log.warn("[runner-ipc] acknowledgeQuitRequest payload malformed", {
          requestId,
          windowId,
        });
        return;
      }
      if (bridge.quitDecisions.acknowledge(windowId, parsedRequestId)) {
        return;
      }
      log.warn("[runner-ipc] acknowledgeQuitRequest received with no waiter", {
        requestId: parsedRequestId,
        windowId,
      });
    },
  );

  bridge.handleInvoke(RunnerHostInvoke.unsyncableWorkAcrossWindows, () =>
    readCrossWindowUnsyncableReport(bridge),
  );

  bridge.handleInvoke(
    RunnerHostInvoke.freshUnsyncedSnapshotResponse,
    (event, payload: unknown) => {
      const windowId = bridge.resolveSenderWindowId(event);
      if (windowId === null) {
        log.warn(
          "[runner-ipc] freshUnsyncedSnapshotResponse from unknown window",
          {},
        );
        return;
      }
      const parsed = parseFreshSnapshotResponse(payload);
      if (parsed === null) {
        log.warn(
          "[runner-ipc] freshUnsyncedSnapshotResponse payload malformed",
          { payload },
        );
        return;
      }
      const waiter = bridge.freshSnapshotWaiters.get(parsed.requestId);
      if (waiter === undefined) {
        // A reply that arrived after main's timeout may have cancelled the
        // renderer's debounced ambient push. Still refresh the cached snapshot
        // when the window is ready and no newer poll is in flight for it.
        const hasActiveWaiter = Array.from(
          bridge.freshSnapshotWaiters.values(),
        ).some((entry) => entry.windowId === windowId);
        if (
          bridge.appLifecycleReadyWindowIds.has(windowId) &&
          !hasActiveWaiter
        ) {
          bridge.recordUnsyncedSnapshot(windowId, parsed.snapshot);
        }
        return;
      }
      if (waiter.windowId !== windowId) {
        log.warn(
          "[runner-ipc] freshUnsyncedSnapshotResponse from wrong window",
          { expectedWindowId: waiter.windowId, windowId },
        );
        return;
      }
      bridge.freshSnapshotWaiters.delete(parsed.requestId);
      bridge.appLifecycleReadyWindowIds.add(windowId);
      observeWindow(windowId, event.sender);
      bridge.recordUnsyncedSnapshot(windowId, parsed.snapshot);
      waiter.resolve(parsed.snapshot);
    },
  );
}

export async function readCrossWindowUnsyncableReport(
  bridge: RunnerIpcBridge,
): Promise<CrossWindowUnsyncableReport> {
  const snapshot = await bridge.requestFreshUnsyncedSnapshotForReview(
    UPDATE_FRESH_UNSYNCED_SNAPSHOT_TIMEOUT_MS,
  );
  return {
    epics: snapshot.filter((entry) => entry.unsyncable),
  };
}

export function aggregateUnsyncedSnapshots(
  snapshots: readonly UnsyncedEditsSnapshot[],
): UnsyncedEditsSnapshot {
  const byEpicId = new Map<string, UnsyncedEditsSnapshotEntry>();
  for (const snapshot of snapshots) {
    for (const entry of snapshot) {
      const current = byEpicId.get(entry.epicId);
      byEpicId.set(
        entry.epicId,
        current === undefined
          ? entry
          : {
              epicId: entry.epicId,
              title: entry.title,
              queueSize: Math.max(current.queueSize, entry.queueSize),
              isDirty: current.isDirty || entry.isDirty,
              // OR, like `isDirty`: one window holding a retained buffer for
              // this Epic makes the Epic unsyncable for the whole app, and the
              // app is what an update install restarts.
              unsyncable: current.unsyncable || entry.unsyncable,
            },
      );
    }
  }
  return Array.from(byEpicId.values());
}
