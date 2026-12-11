import { vi } from "vitest";
import {
  CLIENT_REAUTH_INTERVAL_MS,
  CLIENT_REAUTH_JITTER_MS,
} from "@traycer/protocol/host-transport/remote/config";
import { settleNoise } from "@traycer/protocol/host-transport/remote/__tests__/web-crypto-completion-fixture";

const FEED_STROKE_MS = 5 * 60 * 1000;
const REAUTH_COVERED_MS = CLIENT_REAUTH_INTERVAL_MS + CLIENT_REAUTH_JITTER_MS;

/** Advances to relay reauth while keeping the fake host inside its standing window. */
export async function advanceFeedingHost(
  condition: () => boolean,
  sendSignOfLife: () => Promise<void>,
): Promise<void> {
  const earliestReauthMs = CLIENT_REAUTH_INTERVAL_MS - CLIENT_REAUTH_JITTER_MS;
  let elapsed = 0;
  while (elapsed + FEED_STROKE_MS < earliestReauthMs) {
    await vi.advanceTimersByTimeAsync(FEED_STROKE_MS);
    elapsed += FEED_STROKE_MS;
    await settleNoise();
    // The step itself can finish the condition, and a host that has gone has
    // no connection to feed.
    if (condition()) return;
    await sendSignOfLife();
    await settleNoise();
  }
  let sinceHostSpoke = 0;
  while (elapsed < REAUTH_COVERED_MS) {
    if (condition()) return;
    await vi.advanceTimersByTimeAsync(1_000);
    elapsed += 1_000;
    sinceHostSpoke += 1_000;
    await settleNoise();
    if (condition()) return;
    if (sinceHostSpoke >= FEED_STROKE_MS) {
      sinceHostSpoke = 0;
      await sendSignOfLife();
      // Its Noise work finishes before the next timer step.
      await settleNoise();
    }
  }
  if (!condition()) throw new Error("condition was not reached in time");
}
