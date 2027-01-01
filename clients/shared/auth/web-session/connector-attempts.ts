/**
 * Where the website keeps a tab's connector attempts in `sessionStorage`, one
 * entry for each person's sign-in. Imports nothing: the signed-out start, which
 * loads none of the app, clears them too.
 */
const PREFIX = "traycer.connector-returns:";

export function webConnectorAttemptsKey(
  userId: string,
  familyId: string,
): string {
  return `${PREFIX}${userId}:${familyId}`;
}

/**
 * Removes this tab's attempts, of every sign-in but the one under `keptKey`.
 * `null` keeps none. A sign-out made in another tab cannot reach them, so each
 * tab drops its own.
 */
export function removeWebConnectorAttempts(keptKey: string | null): void {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(PREFIX) && key !== keptKey) {
        sessionStorage.removeItem(key);
      }
    }
  } catch {
    // A tab that keeps nothing has nothing to remove.
  }
}
