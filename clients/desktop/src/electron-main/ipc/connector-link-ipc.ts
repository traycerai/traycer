import type { ConnectorLink } from "@traycer-clients/shared/platform/connector-link";
import {
  RunnerHostEvent,
  RunnerHostSync,
} from "../../ipc-contracts/ipc-channels";
import type { WindowRegistry } from "../windows/window-registry";
import type { RunnerIpcBridge } from "./runner-ipc-bridge";

type Windows = Pick<WindowRegistry, "windowIdsByRecency" | "focusById"> & {
  getRecordByWebContentsId(id: number): { readonly windowId: string } | null;
};

type Bridge = Pick<RunnerIpcBridge, "disposeFns" | "safeSendToWindow"> & {
  handleSync(
    channel: string,
    compute: (event: { readonly sender: { readonly id: number } }) => unknown,
  ): void;
};

/**
 * Holds the last link to a connector until a window takes it, from before the
 * first one exists. A window asks once it can open Settings, and again on each
 * wake-up.
 */
export class ConnectorLinkInbox {
  private pending: ConnectorLink | null = null;
  private wake: (() => void) | null = null;

  receive(link: ConnectorLink): void {
    this.pending = link;
    this.wake?.();
  }

  install(bridge: Bridge, windows: Windows, reopen: () => void): void {
    this.wake = () => {
      const latest = windows.windowIdsByRecency().at(0);
      if (latest === undefined) {
        reopen();
        return;
      }
      windows.focusById(latest);
      bridge.safeSendToWindow(
        latest,
        RunnerHostEvent.connectorLinkAvailable,
        undefined,
      );
    };
    bridge.handleSync(RunnerHostSync.takeConnectorLink, ({ sender }) => {
      const taker = windows.getRecordByWebContentsId(sender.id);
      if (taker === null || this.pending === null) return null;
      const link = this.pending;
      this.pending = null;
      windows.focusById(taker.windowId);
      return link;
    });
    bridge.disposeFns.push(() => {
      this.wake = null;
    });
  }
}
