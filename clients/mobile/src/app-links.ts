import { sha256Utf8Hex } from "@traycer/protocol/environment/canonical-sha256";
import type { ConnectorAppLink } from "@traycer/protocol/environment/connector-app-links";
import {
  parseAppLink,
  type AppLink,
} from "@traycer-clients/shared/platform/app-link";
import type { ChatLink } from "@traycer-clients/shared/platform/chat-link";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";

/** Where this phone keeps that it opened a link. */
interface OpenedRecord {
  readonly storage: Storage;
  readonly key: string;
  readonly value: string;
}

/** Null for a link that opens however often it comes. */
function openedRecord(link: AppLink, url: string): OpenedRecord | null {
  switch (link.kind) {
    case "chatLink":
      // After the page reloads in a running app, Capacitor reports a URL this
      // run already opened as the launch again (the first one on Android, the
      // last one on iOS). Session storage ends with the run.
      return {
        storage: window.sessionStorage,
        key: `traycer.chat-link.opened:${url}`,
        value: "true",
      };
    case "telegram-ticket":
      // Android hands the launch URL over again whenever it restores the app.
      return {
        storage: window.localStorage,
        key: "traycer:telegram-ticket-opened",
        value: sha256Utf8Hex(link.ticket),
      };
    case "telegram-settings":
      return null;
  }
}

/**
 * The places in this app that the OS hands it a link to. A chat opens at once;
 * the last of the others is held until the signed-in app listens.
 */
export class MobileAppLinks {
  private pending: ConnectorAppLink | null = null;
  private handler: ((link: ConnectorAppLink) => void) | null = null;

  constructor(
    private readonly scheme: string | null,
    private readonly openChat: (link: ChatLink) => void,
  ) {}

  /** Whether `url` was such a link; a launch opened before is not opened again. */
  offer(url: string, arrival: "launch" | "open"): boolean {
    const link = parseAppLink(url, this.scheme);
    if (link === null) return false;
    const opened = openedRecord(link, url);
    if (opened !== null) {
      const { storage, key, value } = opened;
      if (arrival === "launch" && storage.getItem(key) === value) return true;
      storage.setItem(key, value);
    }
    if (link.kind === "chatLink") this.openChat(link);
    else if (this.handler === null) this.pending = link;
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
