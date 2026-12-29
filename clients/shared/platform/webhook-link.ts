import type { WebhookConnectorLink } from "@traycer/protocol/environment/connector-app-link";

/** Where the presses an app has taken outlive the page or run that took them. */
export interface TakenPressStorage {
  read(): string | null;
  write(text: string): void;
}

const KEPT_PRESSES = 64;

/**
 * The presses of the dashboard's Webhook tile that this app has taken. The
 * system can hand an app the address it was opened at again, after a reload or
 * another start, and only a press not taken yet may open Settings.
 */
export class WebhookLinkPresses {
  private taken: readonly string[] | null = null;

  constructor(private readonly storage: TakenPressStorage) {}

  /**
   * Whether `link` is still to be opened. One that names no press can't be
   * told from an old one, so it counts only when it arrives while the app runs
   * (`live`), not when it is read back as what started the app.
   */
  opens(link: WebhookConnectorLink, live: boolean): boolean {
    return link.press === null ? live : !this.known().includes(link.press);
  }

  take(link: WebhookConnectorLink): void {
    if (link.press === null) return;
    this.taken = [...this.known(), link.press].slice(-KEPT_PRESSES);
    this.storage.write(this.taken.join("\n"));
  }

  private known(): readonly string[] {
    this.taken ??= (this.storage.read() ?? "").split("\n").filter(Boolean);
    return this.taken;
  }
}
