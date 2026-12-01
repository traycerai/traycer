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
  let firstChange: { readonly userId: string | null } | null = null;
  const forget = (userId: string): void => {
    void hostTokens.forgetUser(userId).catch(() => undefined);
  };
  const forgetUnknown = (): void => {
    // A newer sign-in can land before persistence acquires the lock.
    void hostTokens.forgetOtherUsers?.(() => held).catch(() => undefined);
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
      initialRead = firstChange === null ? "failed" : "settled";
      if (firstChange !== null) forgetUnknown();
    },
  );
  const unsubscribe = signedIn.onChange((userId) => {
    const previous = held;
    held = userId;
    if (initialRead === "failed") {
      initialRead = "settled";
      forgetUnknown();
    }
    if (initialRead === "pending" && firstChange === null)
      firstChange = { userId };
    if (previous !== null && previous !== userId) forget(previous);
  });
  return () => {
    disposed = true;
    unsubscribe();
  };
}
