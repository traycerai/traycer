import { app } from "electron";
import { z } from "zod";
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
 * How long the update door waits for every window to answer before treating
 * the unanswered ones as unknown.
 *
 * Deliberately more generous than the quit path's 200ms. That budget is set
 * by an OS shutdown the app is already inside, and overrunning it risks the
 * quit itself; this one is a user who just clicked Install on an app that is
 * about to restart anyway, so the only cost of waiting is the wait. Spending
 * it buys a real answer instead of a "could not check the other windows"
 * prompt, which - being the fail-closed direction - is what a too-short
 * timeout would show on every click.
 */
const UPDATE_FRESH_UNSYNCED_SNAPSHOT_TIMEOUT_MS = 500;

export function registerLifecycleIpc(bridge: RunnerIpcBridge): void {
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
        const close =
          parsed.decision === "userCancelled" &&
          waiter.answerTimeoutMs !== undefined
            ? bridge.windowCloseAttempts.get(windowId)
            : undefined;
        waiter.resolve(parsed.decision);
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
        // Late reply or a reply from a prior request whose timeout already
        // fired. Safe to drop.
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
      bridge.recordUnsyncedSnapshot(windowId, parsed.snapshot);
      if (parsed.supportsExitFence)
        bridge.exitFenceCapableWindowIds.add(windowId);
      waiter.resolve(parsed.snapshot, parsed.heldFenceId);
    },
  );
}

export async function readCrossWindowUnsyncableReport(
  bridge: RunnerIpcBridge,
): Promise<CrossWindowUnsyncableReport> {
  const result = await bridge.requestFreshUnsyncedSnapshotWithFidelity(
    UPDATE_FRESH_UNSYNCED_SNAPSHOT_TIMEOUT_MS,
  );
  return {
    epics: result.snapshot.filter((entry) => entry.unsyncable),
    otherWindowsUnknown: result.anyWindowStale,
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
