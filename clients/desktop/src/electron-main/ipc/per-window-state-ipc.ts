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
  // Each overlapping update suppresses its own echo until its receipt. Keep
  // their identities so a drain can't inherit a later update's lifetime.
  type Receipt = { readonly projection: boolean };
  const updates = new Map<string, Set<Receipt>>();
  const suppressEcho = (
    windowId: string,
    projection: boolean,
  ): (() => void) => {
    const pending = updates.get(windowId) ?? new Set<Receipt>();
    const receipt = { projection };
    pending.add(receipt);
    updates.set(windowId, pending);
    return () => {
      pending.delete(receipt);
      if (pending.size === 0) updates.delete(windowId);
    };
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
    async (event, patch: unknown, source: unknown) => {
      const windowId = bridge.resolveSenderWindowId(event);
      if (windowId === null) {
        log.warn("[runner-ipc] perWindowState.update from unknown window", {});
        return;
      }
      const changes = parsePerWindowStatePatch(patch);
      const release = suppressEcho(windowId, source === "projection");
      let waiting = true;
      try {
        const written = bridge.perWindowState.update(windowId, changes);
        // A window asks with an empty write whether its tabs can be saved,
        // and shows none before the answer.
        if (Object.keys(changes).length === 0)
          bridge.perWindowState.requestWrite(() => waiting);
        return await answerUnwritten(written);
      } finally {
        waiting = false;
        release();
      }
    },
  );

  bridge.handleInvoke(RunnerHostInvoke.perWindowStateRequestWrite, (event) => {
    const windowId = bridge.resolveSenderWindowId(event);
    if (windowId === null) return;
    const pending = updates.get(windowId);
    if (pending === undefined) return;
    // Tab layout and other independent writers use the same update handler.
    const awaited = [...pending].filter((update) => update.projection);
    if (awaited.length === 0) return;
    bridge.perWindowState.requestWrite(() =>
      awaited.some((update) => pending.has(update)),
    );
  });

  bridge.handleInvoke(RunnerHostInvoke.perWindowStateClear, async (event) => {
    const windowId = bridge.resolveSenderWindowId(event);
    if (windowId === null) {
      log.warn("[runner-ipc] perWindowState.clear from unknown window", {});
      return;
    }
    // The accepted Clear emptied the pressing window and every window's drafts.
    // Replaying this delayed renderer call could erase a later account's work.
    if (bridge.perWindowState.requiresLandingAdmission()) return;
    const current = bridge.perWindowState.get(windowId);
    const { revision: _revision, ...empty } = createEmptyPerWindowSnapshot();
    const canvasByTabId = Object.fromEntries(
      Object.keys(current.canvasByTabId).map((key) => [key, null]),
    );
    // Clearing local data leaves the native window open and restorable.
    const release = suppressEcho(windowId, false);
    try {
      const answer = await answerUnwritten(
        bridge.perWindowState.update(windowId, {
          ...empty,
          canvasByTabId,
        }),
      );
      return answer !== undefined && "unwritten" in answer ? answer : undefined;
    } finally {
      release();
    }
  });

  const onPerWindowStateChange = (change: PerWindowStateChange): void => {
    // Don't bounce a window's own update back to it (see suppress note above).
    if (change.origin === "update" && updates.has(change.windowId)) return;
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
