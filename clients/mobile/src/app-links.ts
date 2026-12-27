import { sha256Utf8Hex } from "@traycer/protocol/environment/canonical-sha256";
import type { ConnectorAppLink } from "@traycer/protocol/environment/connector-app-links";
import {
  parseAppLink,
  type AppLink,
  type WindowLink,
} from "@traycer-clients/shared/platform/app-link";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";

/** Long enough to sign in first; a link nobody took by then is forgotten. */
const HOLD_MS = 10 * 60_000;

/** Where this phone keeps that it opened a link. */
interface OpenedRecord {
  readonly storage: Storage;
  readonly key: string;
  readonly value: string;
}

function openedRecord(link: AppLink, url: string): OpenedRecord {
  switch (link.kind) {
    case "chatLink":
    case "connectorLink":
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
    case "discord-new-bot":
    case "telegram-settings":
      return {
        storage: window.sessionStorage,
        key: `traycer.connector-link.opened:${url}`,
        value: "true",
      };
  }
}

/**
 * The places in this app that the OS hands it a link to. One that opens as a
 * notification does goes on at once; the last of the others is held until the
 * signed-in app listens.
 */
export class MobileAppLinks {
  private pending: {
    readonly link: ConnectorAppLink;
    readonly opened: OpenedRecord;
    readonly until: number;
  } | null = null;
  private handler: ((link: ConnectorAppLink) => void) | null = null;

  constructor(
    private readonly scheme: string | null,
    private readonly open: (link: WindowLink) => void,
  ) {}

  /** Whether `url` was such a link; a launch opened before is not opened again. */
  offer(url: string, arrival: "launch" | "open"): boolean {
    const link = parseAppLink(url, this.scheme);
    if (link === null) return false;
    const opened = openedRecord(link, url);
    if (
      arrival === "launch" &&
      opened.storage.getItem(opened.key) === opened.value
    )
      return true;
    if (link.kind === "chatLink" || link.kind === "connectorLink") {
      opened.storage.setItem(opened.key, opened.value);
      this.open(link);
    } else if (this.handler === null) {
      this.pending = { link, opened, until: performance.now() + HOLD_MS };
    } else {
      opened.storage.setItem(opened.key, opened.value);
      this.handler(link);
    }
    return true;
  }

  onConnectorAppLink(handler: (link: ConnectorAppLink) => void): Disposable {
    this.handler = handler;
    const pending = this.pending;
    this.pending = null;
    if (pending !== null && pending.until > performance.now()) {
      pending.opened.storage.setItem(pending.opened.key, pending.opened.value);
      handler(pending.link);
    }
    return {
      dispose: () => {
        if (this.handler === handler) this.handler = null;
      },
    };
  }
}
