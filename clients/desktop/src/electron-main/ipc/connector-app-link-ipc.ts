import type { ConnectorAppLink } from "@traycer/protocol/environment/connector-app-links";
import {
  RunnerHostEvent,
  RunnerHostSync,
} from "../../ipc-contracts/ipc-channels";
import type { WindowRegistry } from "../windows/window-registry";
import type { RunnerIpcBridge } from "./runner-ipc-bridge";

/** Long enough to sign in first; a link nobody took by then is forgotten. */
const HOLD_MS = 10 * 60_000;

/**
 * The last place the website opened, held until a signed-in window takes it:
 * at a cold start no window is there yet, and in a signed-out one nobody
 * listens. Only a wake-up crosses the event channel.
 */
export class ConnectorAppLinkInbox {
  private held: {
    readonly link: ConnectorAppLink;
    readonly until: number;
  } | null = null;
  private wake: (() => void) | null = null;

  receive(link: ConnectorAppLink): void {
    this.held = { link, until: performance.now() + HOLD_MS };
    this.wake?.();
  }

  private take(): ConnectorAppLink | null {
    const held = this.held;
    this.held = null;
    return held !== null && held.until > performance.now() ? held.link : null;
  }

  install(
    bridge: Pick<
      RunnerIpcBridge,
      "disposeFns" | "handleSync" | "safeSendToWindow"
    >,
    windows: Pick<WindowRegistry, "windowIdsByRecency" | "focusById">,
    reopen: () => void,
  ): void {
    this.wake = () => {
      const id = windows.windowIdsByRecency().at(0);
      if (id === undefined) {
        reopen();
        return;
      }
      windows.focusById(id);
      bridge.safeSendToWindow(
        id,
        RunnerHostEvent.connectorAppLinkAvailable,
        undefined,
      );
    };
    bridge.handleSync(RunnerHostSync.takeConnectorAppLink, () => this.take());
    bridge.disposeFns.push(() => {
      this.wake = null;
      this.held = null;
    });
  }
}
