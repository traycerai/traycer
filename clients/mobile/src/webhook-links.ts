import type {
  IWebhookLinkSource,
  OpenedWebhookLink,
} from "@traycer-clients/shared/platform/runner-host";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import {
  WebhookLinkPresses,
  type TakenPressStorage,
} from "@traycer-clients/shared/platform/webhook-link";
import {
  parseWebhookConnectorLink,
  type WebhookConnectorLink,
} from "@traycer/protocol/environment/connector-app-link";

const STORAGE_KEY = "traycer.webhook-link-presses";

/** The taken presses, beside the page: a reload keeps them. */
const pageStorage: TakenPressStorage = {
  read: () => {
    try {
      return window.localStorage.getItem(STORAGE_KEY);
    } catch {
      return null;
    }
  },
  write: (text) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, text);
    } catch {
      // The presses in memory still hold until the page goes.
    }
  },
};

/** The address that opens Settings at Webhook, kept until the app can show it. */
export class MobileWebhookLinks implements IWebhookLinkSource {
  private readonly presses = new WebhookLinkPresses(pageStorage);
  private waiting: WebhookConnectorLink | null = null;
  private handler: ((link: OpenedWebhookLink) => void) | null = null;

  constructor(private readonly scheme: string) {}

  /**
   * Whether `url` is that address, which this then takes. Every reload of the
   * page reads the address the app was launched with again.
   */
  offer(url: string, arrival: "launch" | "open"): boolean {
    const link = parseWebhookConnectorLink(url, this.scheme);
    if (link === null) return false;
    if (this.presses.opens(link, arrival === "open")) {
      this.waiting = link;
      this.handOver();
    }
    return true;
  }

  onOpened(handler: (link: OpenedWebhookLink) => void): Disposable {
    this.handler = handler;
    this.handOver();
    return {
      dispose: () => {
        if (this.handler === handler) this.handler = null;
      },
    };
  }

  private handOver(): void {
    const { waiting, handler } = this;
    if (waiting === null || handler === null) return;
    this.waiting = null;
    this.presses.take(waiting);
    handler({ environmentId: waiting.environmentId });
  }
}
