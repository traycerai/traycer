import type { QueryKey } from "@tanstack/react-query";

// A single wire retry has one deadline. Its members are still fetching in
// TanStack until it settles. Let recovery interrupt that delay just as it
// interrupts a retry owned by TanStack. Use the actual keys from the fetch
// contexts so a later query under the same logical key cannot inherit it.
const waiting = new WeakMap<QueryKey, AbortSignal>();

export function isWaitingForTaskRetry(key: QueryKey): boolean {
  return waiting.get(key)?.aborted === false;
}

export async function waitForTaskRetry(
  members: readonly {
    readonly queryKey: QueryKey;
    readonly signal: AbortSignal;
  }[],
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  for (const member of members) waiting.set(member.queryKey, member.signal);
  try {
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(finish, 1_000);
      function finish() {
        window.clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolve();
      }
      signal.addEventListener("abort", finish, { once: true });
    });
  } finally {
    for (const member of members) {
      if (waiting.get(member.queryKey) === member.signal)
        waiting.delete(member.queryKey);
    }
  }
}
