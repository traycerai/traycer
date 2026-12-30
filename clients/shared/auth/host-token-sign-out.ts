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
  // Session stores retire the captured family at credential commit. A delayed
  // user-only notification could otherwise retire that person's next login.
  if (hostTokens.sessionScoped === true) return () => undefined;
  let held: string | null = null;
  let initialReadSettled = false;
  let disposed = false;
  let firstChange: { readonly userId: string | null } | null = null;
  const forget = (userId: string): void => {
    void hostTokens.forgetUser(userId).catch(() => undefined);
  };
  void signedIn.current().then(
    (userId) => {
      if (disposed) return;
      initialReadSettled = true;
      if (firstChange === null) held = userId;
      else if (userId !== null && firstChange.userId !== userId) forget(userId);
    },
    () => {
      if (disposed) return;
      initialReadSettled = true;
    },
  );
  const unsubscribe = signedIn.onChange((userId) => {
    if (disposed) return;
    const previous = held;
    held = userId;
    if (!initialReadSettled && firstChange === null) firstChange = { userId };
    if (previous !== null && previous !== userId) forget(previous);
  });
  return () => {
    disposed = true;
    unsubscribe();
  };
}
