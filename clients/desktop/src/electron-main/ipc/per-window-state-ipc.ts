import {
  desktopStateFaultMessage,
  loggableError,
} from "@traycer-clients/shared/platform/desktop-state-fault";
import { log } from "../app/logger";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../ipc-contracts/ipc-channels";
import {
  createEmptyPerWindowSnapshot,
  type PerWindowStateChange,
} from "../windows/per-window-state";
import { DesktopStateFileUnreadableError } from "../windows/desktop-state-store";
import type { PerWindowStateUnwritten } from "../../ipc-contracts/window-types";

import { parsePerWindowStatePatch } from "./ipc-parsers";
import type { RunnerIpcBridge } from "./runner-ipc-bridge";

/** A write the unreadable state file holds back is answered, not thrown. */
async function answerUnwritten<T>(
  write: T | Promise<T>,
): Promise<T | PerWindowStateUnwritten> {
  try {
    return await write;
  } catch (error) {
    if (error instanceof DesktopStateFileUnreadableError)
      return {
        unwritten: true,
        reason: desktopStateFaultMessage(loggableError(error)),
      };
    throw error;
  }
}

export function registerPerWindowStateIpc(bridge: RunnerIpcBridge): void {
  // A window authors its own per-window state, so it already holds whatever it
  // just sent us. Echoing that write straight back to the same window is at best
  // redundant and at worst harmful: the echo is in flight for a while (the
  // renderer debounces outbound writes), so one that lands after a newer local
  // edit clobbers it - e.g. it resurrects a landing draft the window closed a
  // moment earlier, leaving a phantom "New" tab. While we apply a window's own
  // update we suppress the "change" push back to that window; MAIN-initiated
  // changes carry their own origin and still push normally.
  //
  // `PerWindowState.update` emits only after its disk write succeeds. Keep the
  // suppression entry through that await so the durable acknowledgement cannot
  // race its own echo back into the renderer.
  //
  // This is a per-window DEPTH, not a set of ids: a set entry is idempotent, so
  // two overlapping updates from the same window shared one entry and whichever
  // settled first deleted it - un-suppressing the other update's own echo while
  // it was still in flight, which is exactly the clobber this guard exists to
  // prevent. Counting keeps a window suppressed until its last in-flight update
  // has drained, and keeps windows independent of each other.
  const echoSuppressionDepth = new Map<string, number>();
  const beginEchoSuppression = (windowId: string): void => {
    echoSuppressionDepth.set(
      windowId,
      (echoSuppressionDepth.get(windowId) ?? 0) + 1,
    );
  };
  const endEchoSuppression = (windowId: string): void => {
    const depth = echoSuppressionDepth.get(windowId);
    if (depth === undefined) return;
    if (depth <= 1) {
      echoSuppressionDepth.delete(windowId);
      return;
    }
    echoSuppressionDepth.set(windowId, depth - 1);
  };

  bridge.handleInvoke(RunnerHostInvoke.perWindowStateGet, (event) => {
    const windowId = bridge.resolveSenderWindowId(event);
    return windowId === null
      ? createEmptyPerWindowSnapshot()
      : bridge.perWindowState.landingProjection(windowId);
  });

  bridge.handleInvoke(RunnerHostInvoke.perWindowStateCapabilities, () =>
    bridge.perWindowState.capabilities(),
  );

  bridge.handleInvoke(
    RunnerHostInvoke.perWindowStateUpdate,
    async (event, patch: unknown) => {
      const windowId = bridge.resolveSenderWindowId(event);
      if (windowId === null) {
        log.warn("[runner-ipc] perWindowState.update from unknown window", {});
        return;
      }
      beginEchoSuppression(windowId);
      try {
        return await answerUnwritten(
          bridge.perWindowState.update(
            windowId,
            parsePerWindowStatePatch(patch),
          ),
        );
      } finally {
        endEchoSuppression(windowId);
      }
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.perWindowStateRequestWrite,
    (event, mode) => {
      const windowId = bridge.resolveSenderWindowId(event);
      if (windowId === null) return undefined;
      if (mode === "settle")
        return bridge.perWindowState.requestWrite?.(windowId, "settle");
      if (mode === "send" && echoSuppressionDepth.has(windowId))
        return bridge.perWindowState.requestWrite?.(windowId, "send");
      return undefined;
    },
  );

  bridge.handleInvoke(RunnerHostInvoke.perWindowStateClear, async (event) => {
    const windowId = bridge.resolveSenderWindowId(event);
    if (windowId === null) {
      log.warn("[runner-ipc] perWindowState.clear from unknown window", {});
      return;
    }
    const current = bridge.perWindowState.get(windowId);
    const { revision: _revision, ...empty } = createEmptyPerWindowSnapshot();
    const {
      landingDrafts: _drafts,
      activeLandingDraftId: _activeDraft,
      ...neutral
    } = empty;
    const canvasByTabId = Object.fromEntries(
      Object.keys(current.canvasByTabId).map((key) => [key, null]),
    );
    // Clearing local data leaves the native window open and restorable.
    beginEchoSuppression(windowId);
    try {
      const answer = await answerUnwritten(
        bridge.perWindowState.update(windowId, {
          ...(bridge.perWindowState.requiresLandingAdmission()
            ? neutral
            : empty),
          canvasByTabId,
          organizationLayoutRevision: current.organizationLayoutRevision,
        }),
      );
      return answer !== undefined && "unwritten" in answer ? answer : undefined;
    } finally {
      endEchoSuppression(windowId);
    }
  });

  const onPerWindowStateChange = (change: PerWindowStateChange): void => {
    // Don't bounce a window's own update back to it (see suppress note above).
    if (change.origin === "update" && echoSuppressionDepth.has(change.windowId))
      return;
    // A `clear` is a window-teardown wipe. Never push its empty snapshot to a
    // renderer: for a genuinely-closed window the send would no-op anyway, but a
    // window that dropped from the registry snapshot while its BrowserWindow is
    // still alive (a reload / re-registration) would be clobbered with an empty
    // snapshot — wiping a live draft and, downstream, reaping its image bytes.
    // The durable delete still happened for genuine close cleanup.
    if (change.origin === "clear") return;
    bridge.safeSendToWindow(
      change.windowId,
      RunnerHostEvent.perWindowStateChange,
      change.snapshot,
    );
  };
  bridge.perWindowState.on("change", onPerWindowStateChange);
  bridge.disposeFns.push(() => {
    bridge.perWindowState.off("change", onPerWindowStateChange);
  });
}
