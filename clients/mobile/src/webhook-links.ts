import type { IWebhookLinkSource } from "@traycer-clients/shared/platform/runner-host";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import { isWebhookConnectorLink } from "@traycer/protocol/environment/connector-app-link";

/** The address that opens Settings at Webhook, kept until the app can show it. */
export class MobileWebhookLinks implements IWebhookLinkSource {
  private waiting = false;
  private handler: (() => void) | null = null;

  constructor(private readonly scheme: string) {}

  /** Whether `url` is that address, which this then takes. */
  offer(url: string): boolean {
    if (!isWebhookConnectorLink(url, this.scheme)) return false;
    if (this.handler === null) this.waiting = true;
    else this.handler();
    return true;
  }

  onOpened(handler: () => void): Disposable {
    this.handler = handler;
    if (this.waiting) {
      this.waiting = false;
      handler();
    }
    return {
      dispose: () => {
        if (this.handler === handler) this.handler = null;
      },
    };
  }
}
