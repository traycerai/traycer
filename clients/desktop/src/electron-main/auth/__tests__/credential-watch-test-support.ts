import { existsSync } from "node:fs";
import { isCredentialsReserveComplete } from "@traycer/protocol/config/credentials-reserve";
import { expect, vi } from "vitest";

/** Finish the initial fill before a second store or a fake clock can contend. */
export async function waitForCredentialReserve(path: string): Promise<void> {
  await expect
    .poll(
      async () =>
        (await isCredentialsReserveComplete(path)) &&
        !existsSync(`${path}.lock`),
      { timeout: 10_000 },
    )
    .toBe(true);
}

export async function advanceCredentialWatchRetry(
  delayMs: number,
): Promise<void> {
  await vi.advanceTimersByTimeAsync(delayMs + 50);
}

export function trackCredentialWatchRetries() {
  let armed = Promise.withResolvers<number>();
  const setTimer = globalThis.setTimeout;
  const timer = vi
    .spyOn(globalThis, "setTimeout")
    .mockImplementation((callback, delay, ...args) => {
      if (delay !== undefined && delay >= 1_000) armed.resolve(delay);
      return setTimer(callback, delay, ...args);
    });
  return {
    async next(): Promise<number> {
      const delay = await armed.promise;
      armed = Promise.withResolvers<number>();
      return delay;
    },
    dispose: () => timer.mockRestore(),
  };
}
