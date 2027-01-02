/**
 * The App Store country of the person's Apple account, which decides what the
 * app may say about buying. It can change while the app runs, so the app reads
 * it at its start and each time it comes back to the front, and follows
 * StoreKit's own updates. It is `null` while a read runs and on a phone that
 * can't say: an old country must not outlive a move to another store.
 *
 * iOS only: `ios/App/App/AppStorefrontPlugin.swift`.
 */
import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import type {
  IAppStorefrontHost,
  SystemResumeEvent,
} from "@traycer-clients/shared/platform/runner-host";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";

/** ISO 3166-1 alpha-3, as StoreKit spells it; `null` where it can't say. */
interface StorefrontAnswer {
  readonly country: string | null;
}

/** The native plugin's surface. Tests fake this boundary. */
export interface AppStorefrontPluginSlice {
  get(): Promise<StorefrontAnswer>;
  addListener(
    eventName: "change",
    listener: (answer: StorefrontAnswer) => void,
  ): Promise<PluginListenerHandle>;
}

export const AppStorefront =
  registerPlugin<AppStorefrontPluginSlice>("AppStorefront");

/** The app coming back to the front. */
export interface AppStorefrontForegroundSource {
  subscribe(handler: (event: SystemResumeEvent) => void): Disposable;
}

export class MobileAppStorefront implements IAppStorefrontHost {
  private answer: string | null = null;
  /** The newest read or update. An older read's answer is dropped. */
  private newest = 0;
  private readonly handlers = new Set<() => void>();

  constructor(
    private readonly plugin: AppStorefrontPluginSlice,
    foreground: AppStorefrontForegroundSource,
  ) {
    plugin
      .addListener("change", ({ country }) => {
        this.newest += 1;
        this.take(country);
      })
      // Without updates the reads still follow the store.
      .catch(() => undefined);
    foreground.subscribe(() => {
      this.take(null);
      void this.read();
    });
    void this.read();
  }

  country(): string | null {
    return this.answer;
  }

  subscribe(handler: () => void): Disposable {
    this.handlers.add(handler);
    return { dispose: () => this.handlers.delete(handler) };
  }

  private async read(): Promise<void> {
    this.newest += 1;
    const mine = this.newest;
    const country = await this.plugin.get().then(
      (answer) => answer.country,
      () => null,
    );
    if (mine === this.newest) this.take(country);
  }

  private take(country: string | null): void {
    if (country === this.answer) return;
    this.answer = country;
    for (const handler of [...this.handlers]) handler();
  }
}
