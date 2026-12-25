import {
  parseConnectorLink,
  type ConnectorLink,
} from "@traycer-clients/shared/platform/connector-link";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";

/**
 * Links that open a connector. The last one waits here until the app can open
 * Settings, because the launch URL is read before the app is drawn.
 */
export class MobileConnectorLinks {
  private pending: ConnectorLink | null = null;
  private handler: ((link: ConnectorLink) => void) | null = null;

  constructor(private readonly scheme: string) {}

  /** Whether `url` was such a link, which nothing else then reads. */
  offer(url: string): boolean {
    const link = parseConnectorLink(url, this.scheme);
    if (link === null) return false;
    if (this.handler === null) this.pending = link;
    else this.handler(link);
    return true;
  }

  onConnectorLink(handler: (link: ConnectorLink) => void): Disposable {
    this.handler = handler;
    const { pending } = this;
    this.pending = null;
    if (pending !== null) handler(pending);
    return {
      dispose: () => {
        if (this.handler === handler) this.handler = null;
      },
    };
  }
}
