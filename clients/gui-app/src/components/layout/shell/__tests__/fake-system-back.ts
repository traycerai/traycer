import { vi } from "vitest";
import type { ISystemBackHost } from "@traycer-clients/shared/platform/runner-host";

/** Test stand-in for the shell's OS back request capability. */
export class FakeSystemBack implements ISystemBackHost {
  private readonly handlers = new Set<() => void>();
  readonly minimize = vi.fn(async (): Promise<void> => {});

  onBack(handler: () => void): { dispose: () => void } {
    this.handlers.add(handler);
    return { dispose: () => this.handlers.delete(handler) };
  }

  press(): void {
    for (const handler of this.handlers) handler();
  }
}
