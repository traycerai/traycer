import { useCallback, useSyncExternalStore } from "react";
import type { AuthService } from "@/lib/auth/auth-service";

/**
 * Signing out advances the generation before the account changes. If sign-out
 * fails, the same account and service can stay mounted. The standing signal
 * also covers the changes that have no corresponding auth store write.
 */
export function useIdentityGeneration(auth: AuthService | null): number {
  const subscribe = useCallback(
    (notify: () => void) => {
      const subscription = auth?.onVoiceCallStandingChange(notify);
      return () => subscription?.dispose();
    },
    [auth],
  );
  return useSyncExternalStore(
    subscribe,
    () => auth?.getIdentityGeneration() ?? 0,
  );
}
