import { notifyManager } from "@tanstack/react-query";

/**
 * Waits until the page shows the answers already in the cache. It is told of an
 * answer in a later turn, so a dialog that closes on one waits behind that.
 */
export function answersShown(): Promise<void> {
  return new Promise((resolve) => notifyManager.schedule(resolve));
}
