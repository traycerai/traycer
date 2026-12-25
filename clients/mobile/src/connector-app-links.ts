import { sha256Utf8Hex } from "@traycer/protocol/environment/canonical-sha256";
import {
  parseConnectorAppLink,
  type ConnectorAppLink,
} from "@traycer/protocol/environment/connector-app-links";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";

const LAST_TICKET_KEY = "traycer:telegram-ticket-opened";

/**
 * The places the website opens this app at. The last one is held until the
 * signed-in app listens.
 */
export class MobileConnectorAppLinks {
  private pending: ConnectorAppLink | null = null;
  private handler: ((link: ConnectorAppLink) => void) | null = null;

  constructor(private readonly scheme: string | null) {}

  /** Whether `url` was one of these. `launch` marks the URL the app started with. */
  offer(url: string, launch: boolean): boolean {
    const link = parseConnectorAppLink(url, this.scheme);
    if (link === null) return false;
    if (link.kind === "telegram-ticket") {
      // Android hands the launch URL over again whenever it restores the app.
      const opened = sha256Utf8Hex(link.ticket);
      if (launch && window.localStorage.getItem(LAST_TICKET_KEY) === opened)
        return true;
      window.localStorage.setItem(LAST_TICKET_KEY, opened);
    }
    if (this.handler === null) this.pending = link;
    else this.handler(link);
    return true;
  }

  onConnectorAppLink(handler: (link: ConnectorAppLink) => void): Disposable {
    this.handler = handler;
    const link = this.pending;
    this.pending = null;
    if (link !== null) handler(link);
    return {
      dispose: () => {
        if (this.handler === handler) this.handler = null;
      },
    };
  }
}
