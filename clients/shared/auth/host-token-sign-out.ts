import type { HostTokenSource } from "./host-token-source";

export interface SignedInWatch {
  readonly current: () => Promise<string | null>;
  readonly onChange: (listener: (userId: string | null) => void) => () => void;
}

// The first read can settle after changes: the first change is kept, and a person it
// names other than the read's is forgotten once. Signing out and back in as the same
// person still counts as leaving.
export function forgetHostTokensOnSignOut(
  signedIn: SignedInWatch,
  hostTokens: HostTokenSource,
): () => void {
  let held: string | null = null;
  let initialReadSettled = false;
  let disposed = false;
  let observedChanges = 0;
  let pendingSweep = false;
  let sweeping = false;
  let firstChange: { readonly userId: string | null } | null = null;
  const sweep = (): void => {
    if (disposed || !pendingSweep || sweeping) return;
    pendingSweep = false;
    if (hostTokens.forgetOtherUsers === undefined) return;
    sweeping = true;
    const startedAtChange = observedChanges;
    // A newer sign-in can land before persistence acquires the lock.
    void hostTokens
      .forgetOtherUsers(() => held)
      .then(
        () => {
          sweeping = false;
          sweep();
        },
        () => {
          sweeping = false;
          pendingSweep = true;
          if (observedChanges !== startedAtChange) sweep();
        },
      );
  };
  const forget = (userId: string): void => {
    const startedAtChange = observedChanges;
    void hostTokens.forgetUser(userId).catch(() => {
      if (disposed) return;
      // Use the authority at the later sweep. This account may have signed
      // back in by then, and its new tokens must survive.
      pendingSweep = true;
      if (observedChanges !== startedAtChange) sweep();
    });
  };
  void signedIn.current().then(
    (userId) => {
      if (disposed) return;
      initialReadSettled = true;
      if (firstChange === null) held = userId;
      else if (userId !== null && firstChange.userId !== userId) forget(userId);
      if (hostTokens.hasAuthoritativeUserRead === true) {
        pendingSweep = true;
        sweep();
      }
    },
    () => {
      if (disposed) return;
      initialReadSettled = true;
      pendingSweep = true;
      if (firstChange !== null) sweep();
    },
  );
  const unsubscribe = signedIn.onChange((userId) => {
    if (disposed) return;
    observedChanges += 1;
    const previous = held;
    held = userId;
    if (!initialReadSettled && firstChange === null) firstChange = { userId };
    if (previous !== null && previous !== userId) forget(previous);
    // A coalesced file notification can skip the account that wrote tokens.
    if (hostTokens.hasAuthoritativeUserRead === true) pendingSweep = true;
    sweep();
  });
  return () => {
    disposed = true;
    unsubscribe();
  };
}
