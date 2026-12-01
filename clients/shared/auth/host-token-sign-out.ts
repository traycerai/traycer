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
  let initialRead: "pending" | "failed" | "settled" = "pending";
  let disposed = false;
  let observedChanges = 0;
  let forgettingUnknown = false;
  let firstChange: { readonly userId: string | null } | null = null;
  const forget = (userId: string): void => {
    void hostTokens.forgetUser(userId).catch(() => undefined);
  };
  const forgetUnknown = (): void => {
    if (disposed || forgettingUnknown) return;
    if (hostTokens.forgetOtherUsers === undefined) {
      initialRead = "settled";
      return;
    }
    forgettingUnknown = true;
    const startedAtChange = observedChanges;
    // A newer sign-in can land before persistence acquires the lock.
    void hostTokens
      .forgetOtherUsers(() => held)
      .then(
        () => {
          forgettingUnknown = false;
          initialRead = "settled";
        },
        () => {
          forgettingUnknown = false;
          // A read or a write fault leaves the retirement outstanding. Try
          // again only after a new confirmed change, including one that arrived
          // while this sweep was still in flight.
          if (observedChanges !== startedAtChange) forgetUnknown();
        },
      );
  };
  void signedIn.current().then(
    (userId) => {
      if (disposed) return;
      initialRead = "settled";
      if (firstChange === null) held = userId;
      else if (userId !== null && firstChange.userId !== userId) forget(userId);
    },
    () => {
      if (disposed) return;
      initialRead = "failed";
      if (firstChange !== null) forgetUnknown();
    },
  );
  const unsubscribe = signedIn.onChange((userId) => {
    if (disposed) return;
    observedChanges += 1;
    const previous = held;
    held = userId;
    if (initialRead === "failed") forgetUnknown();
    if (initialRead === "pending" && firstChange === null)
      firstChange = { userId };
    if (previous !== null && previous !== userId) forget(previous);
  });
  return () => {
    disposed = true;
    unsubscribe();
  };
}
