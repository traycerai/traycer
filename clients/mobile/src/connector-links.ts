import {
  parseConnectorLink,
  type ConnectorLink,
} from "@traycer-clients/shared/platform/connector-link";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import { sha256Utf8Hex } from "@traycer/protocol/environment/canonical-sha256";
import {
  formatHistory,
  HISTORY_MS,
  isLive,
  parseHistory,
  trimOldest,
} from "./delivery-history";

const HANDLED_KEY = "traycer.mobile.connectorLinksHandled";

interface Arrival {
  readonly url: string;
  readonly link: ConnectorLink;
}

/**
 * Links that open a connector. The last one waits here until the app can open
 * Settings, because the launch URL is read before the app is drawn.
 *
 * The OS announces a launch as an open link too, and announces both again to a
 * WebView it makes anew. Each press makes a link of its own, so one that was
 * handled before is such a repeat.
 */
export class MobileConnectorLinks {
  private pending: Arrival | null = null;
  private handler: ((link: ConnectorLink) => void) | null = null;
  private readonly handled = readHandled();

  constructor(private readonly scheme: string) {}

  /** Whether `url` was such a link, which nothing else then reads. */
  offer(url: string): boolean {
    const link = parseConnectorLink(url, this.scheme);
    if (link === null) return false;
    if (!isLive(this.handled.get(sha256Utf8Hex(url)), Date.now()))
      this.accept({ url, link });
    return true;
  }

  onConnectorLink(handler: (link: ConnectorLink) => void): Disposable {
    this.handler = handler;
    const { pending } = this;
    this.pending = null;
    if (pending !== null) this.accept(pending);
    return {
      dispose: () => {
        if (this.handler === handler) this.handler = null;
      },
    };
  }

  private accept(arrival: Arrival): void {
    if (this.handler === null) {
      this.pending = arrival;
      return;
    }
    this.handler(arrival.link);
    const digest = sha256Utf8Hex(arrival.url);
    // The newest is last, so that the oldest goes first.
    this.handled.delete(digest);
    this.handled.set(digest, Date.now() + HISTORY_MS);
    trimOldest(this.handled);
    saveHandled(this.handled);
  }
}

function readHandled(): Map<string, number> {
  try {
    return parseHistory(window.localStorage.getItem(HANDLED_KEY) ?? "");
  } catch {
    return new Map();
  }
}

function saveHandled(handled: ReadonlyMap<string, number>): void {
  try {
    window.localStorage.setItem(HANDLED_KEY, formatHistory(handled));
  } catch {
    // This WebView still knows them.
  }
}
