import { useAuthStore } from "@/stores/auth/auth-store";

const clears = new Set<() => void>();
let subscribed = false;

/**
 * Runs `clear` whenever the signed-in account changes: a switch to another
 * person, a sign-out, or a new sign-in. A token refresh for the same person
 * changes nothing. Pass a stable function; registering it again is a no-op.
 */
export function clearOnAccountChange(clear: () => void): void {
  clears.add(clear);
  if (subscribed) return;
  subscribed = true;
  useAuthStore.subscribe((next, previous) => {
    if (
      next.contextMetadata?.userId !== previous.contextMetadata?.userId ||
      next.status === "signed-out" ||
      next.status === "signing-in"
    ) {
      for (const run of clears) run();
    }
  });
}
