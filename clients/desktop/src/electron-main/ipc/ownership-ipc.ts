import { log } from "../app/logger";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../ipc-contracts/ipc-channels";
import type { OwnershipEntry } from "../../ipc-contracts/window-types";
import { assertString } from "./ipc-parsers";
import type { RunnerIpcBridge } from "./runner-ipc-bridge";

export function registerOwnershipIpc(bridge: RunnerIpcBridge): void {
  const admitted = (windowId: string, admission: unknown): boolean => {
    const id = typeof admission === "number" ? admission : undefined;
    return bridge.perWindowState.landingMoveLifetime(windowId, id)();
  };

  bridge.handleInvoke(
    RunnerHostInvoke.ownershipSnapshot,
    (event, admission: unknown) => {
      const windowId = bridge.resolveSenderWindowId(event);
      return windowId !== null && admitted(windowId, admission)
        ? bridge.ownership.snapshot()
        : null;
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.ownershipClaim,
    (event, tabId: unknown, epicId: unknown, admission: unknown) => {
      assertString(tabId, "ownership.claim");
      assertString(epicId, "ownership.claim");
      const windowId = bridge.resolveSenderWindowId(event);
      if (windowId === null) {
        log.warn("[runner-ipc] ownership.claim from unknown window", {});
        return { ok: false, currentOwner: "" };
      }
      if (!admitted(windowId, admission))
        return { ok: false, unadmitted: true };
      const result = bridge.ownership.claim(tabId, epicId, windowId);
      if ("currentOwner" in result) {
        bridge.windowRegistry.focusById(result.currentOwner);
      }
      return result;
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.ownershipRelease,
    (event, tabId: unknown, admission: unknown) => {
      assertString(tabId, "ownership.release");
      const windowId = bridge.resolveSenderWindowId(event);
      if (windowId === null) {
        log.warn("[runner-ipc] ownership.release from unknown window", {});
        return { released: false };
      }
      // A refusal is answered, so the window sends it again once admitted.
      if (!admitted(windowId, admission)) return { released: false };
      bridge.ownership.release(tabId, windowId);
      return { released: true };
    },
  );

  const onOwnershipChange = (snapshot: readonly OwnershipEntry[]): void => {
    bridge.fanOut(RunnerHostEvent.ownershipChange, snapshot);
  };
  bridge.ownership.on("change", onOwnershipChange);
  bridge.disposeFns.push(() => {
    bridge.ownership.off("change", onOwnershipChange);
  });

  bridge.fanOut(RunnerHostEvent.ownershipChange, bridge.ownership.snapshot());
}
