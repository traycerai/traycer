import { opensReleasedWayOnThisMachine } from "@traycer-clients/shared/host-transport/released-sign-on";
import { useReactiveLocalHostEntry } from "@/hooks/host/use-reactive-local-host-entry";
import type { WindowNarrationVariant } from "@/lib/host/window-narration";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";

/**
 * Whether a computer's cover offers Sign in again beside switching accounts:
 * the computer the app runs on refused this account, and the account's list
 * names no other owner for it. A computer removed from the account is not in
 * the list, and a new sign-in on it adds it back.
 */
export function useOffersSignInAgain(
  hostId: string | null,
  coverKind: WindowNarrationVariant["kind"] | null,
): boolean {
  const local = useReactiveLocalHostEntry();
  const userId = useAuthStore(accountUserId);
  return (
    coverKind === "not-admitted" &&
    local !== null &&
    local.hostId === hostId &&
    userId !== null &&
    opensReleasedWayOnThisMachine(local, userId)
  );
}
