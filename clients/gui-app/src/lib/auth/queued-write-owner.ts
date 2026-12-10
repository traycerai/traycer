import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";

/** What a queued write goes out on: the account its request takes. */
export interface QueuedWriteSender {
  getRequestContextUserId(): string | null;
}

/**
 * A write queued to finish later finishes only for the account that queued
 * it, once that account signs back in or the app reloads, and never goes out
 * under another. While another account is signed in the write is not sent:
 * its queue holds it or drops it as it always has. This covers the settings
 * save's replay, a pending sandbox send, the initial chat handoff and queued
 * epic writes.
 *
 * Asked at every send the queue makes, retries included, with no await
 * between this and the request taking its context, so the account compared
 * is the one the request goes out under. `null` sender or owner: no account
 * to send as, so nothing goes out.
 */
export function sendsAsQueueOwner(
  sender: QueuedWriteSender | null,
  owner: string | null,
): boolean {
  const account = sender?.getRequestContextUserId() ?? null;
  return account !== null && account === owner;
}

/**
 * A service operation as a queued write's sender: it goes out under the
 * account its sign-in was chosen with, and under none once that sign-in ends.
 */
export function cloudWriteSender(
  cloud: EnvironmentCloud,
  chosenAccountId: string | null,
): QueuedWriteSender {
  return {
    getRequestContextUserId: () =>
      cloud.onOriginSignIn() ? chosenAccountId : null,
  };
}
