const listeners = new Set<(accountId: string) => void>();

/** Hear a named retirement in the turn it is raised. The account id is the event's. */
export function subscribeNamedAccountRetirement(
  listener: (accountId: string) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Tell every subscriber that `accountId`'s records are being retired. */
export function emitNamedAccountRetirement(accountId: string): void {
  for (const listener of [...listeners]) {
    try {
      listener(accountId);
    } catch (error) {
      // One subscriber's storage fault must not skip the others or reject the sign-out.
      console.error("named account retirement subscriber failed", error);
    }
  }
}
