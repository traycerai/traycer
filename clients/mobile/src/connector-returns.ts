import {
  parseConnectorReturn,
  type ConnectorReturnDelivery,
} from "@traycer-clients/shared/platform/connector-return";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import { sha256Utf8Hex } from "@traycer/protocol/environment/canonical-sha256";
import type { ReturnSchemeRegistration } from "./auth-sheet";
import { privateConnectorStorage } from "./connector-return-store";
import {
  formatHistory,
  HISTORY_MS,
  isLive,
  parseHistory,
  trimOldest,
} from "./delivery-history";

// The OS accepts links from any sender. Bound both the pre-mount queue and
// the duplicate history, retaining only a digest after each delivery.
export class MobileConnectorReturns {
  private readonly arrivals = new Map<string, ConnectorReturnDelivery>();
  private readonly delivered = new Map<string, number>();
  private history = privateConnectorStorage();
  private writing = false;
  private dirty = false;
  private draining = false;
  private cleanup: number | undefined;
  private subscriber: {
    readonly receive: (delivery: ConnectorReturnDelivery) => void;
  } | null = null;
  private registered = false;
  private scheme: string | null;

  constructor(
    config: Pick<TraycerMobileBakedConfig, "environment" | "returnScheme">,
  ) {
    const { environment, returnScheme } = config;
    this.scheme =
      (environment === "production" && returnScheme === "traycer") ||
      (environment === "staging" && returnScheme === "traycer-staging")
        ? returnScheme
        : null;
  }

  get connectorReturnScheme(): string | null {
    return this.registered ? this.scheme : null;
  }

  // The launch URL can arrive before the native probe answers. Capture it
  // immediately, but never advertise or deliver until this install matches.
  async checkRegistration(plugin: ReturnSchemeRegistration): Promise<void> {
    if (this.scheme === null) return;
    let registered = false;
    try {
      const result = await plugin.hasReturnScheme({ scheme: this.scheme });
      registered = result.registered === true;
    } catch {
      // An older shell cannot confirm the baked scheme. Use manual return.
    }
    if (!registered) {
      this.scheme = null;
      this.arrivals.clear();
      return;
    }
    await this.loadHistory();
    this.registered = true;
    this.flush();
  }

  offer(url: string): boolean {
    const delivery = parseConnectorReturn(url, this.scheme);
    if (delivery === null) return false;
    // A later phase can return a different receipt for this same attempt.
    const key = sha256Utf8Hex(url);
    if (this.arrivals.has(key) || isLive(this.delivered.get(key), Date.now())) {
      return true;
    }
    this.arrivals.set(key, delivery);
    trimOldest(this.arrivals);
    this.flush();
    return true;
  }

  onConnectorReturn(
    receive: (delivery: ConnectorReturnDelivery) => void,
  ): Disposable {
    const subscriber = { receive };
    this.subscriber = subscriber;
    this.flush();
    return {
      dispose: () => {
        if (this.subscriber === subscriber) this.subscriber = null;
      },
    };
  }

  private flush(): void {
    if (!this.registered || this.draining) return;
    this.draining = true;
    try {
      for (const [key, delivery] of this.arrivals) {
        if (this.subscriber === null) break;
        // The launch may have arrived before the history read completed.
        if (isLive(this.delivered.get(key), Date.now())) {
          this.arrivals.delete(key);
          continue;
        }
        try {
          this.subscriber.receive(delivery);
        } catch {
          // A subscriber error may contain the proof. Never report its text.
          console.warn("[mobile] connector return handler failed");
          continue;
        } finally {
          this.arrivals.delete(key);
        }
        this.delivered.set(key, Date.now() + HISTORY_MS);
        trimOldest(this.delivered);
        this.pruneHistory(true);
      }
    } finally {
      this.draining = false;
    }
  }

  // Only whole-link digests and their deadlines survive a handoff. The
  // attempt store has a separate sign-out lifetime.
  private async loadHistory(): Promise<void> {
    if (this.history === null) return;
    try {
      const { history } = await this.history.readDeliveryHistory();
      if (!history) return;
      for (const [digest, expiry] of parseHistory(history))
        this.delivered.set(digest, expiry);
      trimOldest(this.delivered);
      this.pruneHistory(false);
    } catch {
      // A failed read must not overwrite history we could not recover.
      this.history = null;
    }
  }

  private pruneHistory(changed: boolean): void {
    window.clearTimeout(this.cleanup);
    let dirty = changed;
    const now = Date.now();
    let first = Infinity;
    for (const [key, expiry] of this.delivered) {
      if (!isLive(expiry, now)) {
        this.delivered.delete(key);
        dirty = true;
        continue;
      }
      // A clock rollback must not replay a return or extend its retention.
      const deadline = Math.min(expiry, now + HISTORY_MS);
      if (deadline !== expiry) {
        this.delivered.set(key, deadline);
        dirty = true;
      }
      first = Math.min(first, deadline);
    }
    if (first !== Infinity) {
      this.cleanup = window.setTimeout(
        () => this.pruneHistory(false),
        Math.max(1, first - now),
      );
    }
    if (dirty) void this.saveHistory();
  }

  // Keep one write in flight. A burst needs only the newest snapshot after it.
  private async saveHistory(): Promise<void> {
    if (this.history === null) return;
    this.dirty = true;
    if (this.writing) return;
    this.writing = true;
    while (this.dirty) {
      this.dirty = false;
      const history = formatHistory(this.delivered);
      try {
        await this.history.writeDeliveryHistory({ history });
      } catch {
        // The in-memory history remains authoritative for this WebView.
      }
    }
    this.writing = false;
  }
}
