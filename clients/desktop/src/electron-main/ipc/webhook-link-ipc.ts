import {
  RunnerHostEvent,
  RunnerHostSync,
} from "../../ipc-contracts/ipc-channels";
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
  private waiting = false;
  private wake: (() => void) | null = null;

  receive(): void {
    this.waiting = true;
    this.wake?.();
  }

  install(
    bridge: WebhookLinkBridge,
    windows: Windows,
    reopen: () => void,
  ): void {
    this.wake = () => {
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
      ({ sender, senderFrame }) => {
        const id = windows.getRecordByWebContentsId(sender.id)?.windowId;
        if (
          !this.waiting ||
          id === undefined ||
          sender.isDestroyed() ||
          !senderFrame ||
          senderFrame !== sender.mainFrame
        )
          return false;
        this.waiting = false;
        windows.focusById(id);
        return true;
      },
    );
    bridge.disposeFns.push(() => {
      this.wake = null;
    });
  }
}
