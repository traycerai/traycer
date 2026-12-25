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

/** How close together the two announcements of one launch arrive. */
const SAME_LAUNCH_MS = 5_000;

interface Arrival {
  readonly url: string;
  readonly link: ConnectorLink;
}

/**
 * Links that open a connector. The last one waits here until the app can open
 * Settings, because the launch URL is read before the app is drawn.
 *
 * The OS announces a launch as an open link too, and announces both again to a
 * WebView it makes anew. So a launch handled before opens nothing, while a link
 * pressed in the running app always opens.
 */
export class MobileConnectorLinks {
  private pending: Arrival | null = null;
  private handler: ((link: ConnectorLink) => void) | null = null;
  private readonly handled = readHandled();
  /** Undefined until this start's launch has been read. */
  private launched:
    | { readonly url: string | null; readonly atMs: number }
    | undefined;
  /** Handled before, and either pressed again or this start's launch. */
  private unsure: Arrival | null = null;

  constructor(private readonly scheme: string) {}

  /** Whether `url` was such a link, which nothing else then reads. */
  offer(url: string): boolean {
    const arrival = this.read(url);
    if (arrival === null) return false;
    if (this.launched === undefined && this.wasHandled(url))
      this.unsure = arrival;
    else if (!this.isLaunch(url)) this.accept(arrival);
    return true;
  }

  /** The same for the URL that started the app. Null: none did. */
  launch(url: string | null): boolean {
    this.launched = { url, atMs: Date.now() };
    const { unsure } = this;
    this.unsure = null;
    if (unsure !== null && unsure.url !== url) this.accept(unsure);
    const arrival = url === null ? null : this.read(url);
    if (arrival === null) return false;
    if (!this.wasHandled(arrival.url)) this.accept(arrival);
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

  private read(url: string): Arrival | null {
    const link = parseConnectorLink(url, this.scheme);
    return link === null ? null : { url, link };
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

  private wasHandled(url: string): boolean {
    return isLive(this.handled.get(sha256Utf8Hex(url)), Date.now());
  }

  private isLaunch(url: string): boolean {
    const { launched } = this;
    return launched?.url === url && Date.now() - launched.atMs < SAME_LAUNCH_MS;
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
