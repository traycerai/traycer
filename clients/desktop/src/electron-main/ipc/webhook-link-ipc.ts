import {
  RunnerHostEvent,
  RunnerHostSync,
} from "../../ipc-contracts/ipc-channels";
import type { OpenedWebhookLink } from "@traycer-clients/shared/platform/runner-host";
import type { WebhookLinkPresses } from "@traycer-clients/shared/platform/webhook-link";
import type { WebhookConnectorLink } from "@traycer/protocol/environment/connector-app-link";
import type { WindowRegistry } from "../windows/window-registry";

interface WebhookLinkBridge {
  readonly disposeFns: Array<() => void>;
  handleSync(
    channel: string,
    compute: (event: {
      readonly sender: {
        readonly id: number;
        readonly mainFrame: object;
        isDestroyed(): boolean;
      };
      readonly senderFrame: object | null | undefined;
    }) => unknown,
  ): void;
  safeSendToWindow(
    windowId: string,
    channel: string,
    payload: unknown,
  ): boolean;
}

type Windows = Pick<WindowRegistry, "windowIdsByRecency" | "focusById"> & {
  getRecordByWebContentsId(id: number): { readonly windowId: string } | null;
};

/**
 * The address that opens Settings at Webhook, kept from before the app is
 * ready until a window can show it. The event only tells a window to ask, and
 * the first one to ask takes it, so one press moves one window.
 */
export class WebhookLinkInbox {
  private arrived: {
    readonly link: WebhookConnectorLink;
    readonly live: boolean;
  } | null = null;
  private wake: (() => void) | null = null;

  receive(link: WebhookConnectorLink, live: boolean): void {
    this.arrived = { link, live };
    this.wake?.();
  }

  install(
    bridge: WebhookLinkBridge,
    windows: Windows,
    reopen: () => void,
    presses: WebhookLinkPresses,
  ): void {
    const waiting = (): WebhookConnectorLink | null =>
      this.arrived !== null &&
      presses.opens(this.arrived.link, this.arrived.live)
        ? this.arrived.link
        : null;
    this.wake = () => {
      if (waiting() === null) return;
      const [latest] = windows.windowIdsByRecency();
      if (latest === undefined) {
        reopen();
        return;
      }
      windows.focusById(latest);
      bridge.safeSendToWindow(
        latest,
        RunnerHostEvent.webhookLinkAvailable,
        undefined,
      );
    };
    bridge.handleSync(
      RunnerHostSync.takeWebhookLink,
      ({ sender, senderFrame }): OpenedWebhookLink | null => {
        const link = waiting();
        const id = windows.getRecordByWebContentsId(sender.id)?.windowId;
        if (
          link === null ||
          id === undefined ||
          sender.isDestroyed() ||
          !senderFrame ||
          senderFrame !== sender.mainFrame
        )
          return null;
        this.arrived = null;
        presses.take(link);
        windows.focusById(id);
        return { environmentId: link.environmentId };
      },
    );
    bridge.disposeFns.push(() => {
      this.wake = null;
    });
  }
}
