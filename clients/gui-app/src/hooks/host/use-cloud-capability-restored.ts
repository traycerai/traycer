import { useEffect } from "react";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/**
 * Runs `onRestored` on the strictly-once false -> true edge of
 * {@link authorizesCloudCapability}.
 *
 * Same-user demotion closes remote sessions and retries can back off to
 * 30s. Restoring access may leave the transport key unchanged. Rotating
 * the bearer cannot wake closed sessions, so reset backoff on restoration.
 *
 * ## Why the auth store rather than `onSessionVerified`
 *
 * Observe the authorization transition in the store for two reasons.
 *
 * 1. Compare previous and current authorization so repeated store writes
 *    cannot keep clearing backoff and cause a hot rebuild loop.
 * 2. This observes the store commit directly. applyExternalSession
 *    announces verification after committing a promotion.
 *
 * The ordering the signal exists to protect still holds here: the auth store's
 * verdict is committed AFTER the context call that carries the new bearer (see
 * `RequestContextProvider.announceSessionVerified`), so by the time this edge
 * is observed a rebuild mints against the restored credential rather than the
 * one it replaced.
 *
 * `onRestored` must be stable across renders - pass a `useCallback`. It is a
 * dependency rather than a ref read so that a caller whose closure genuinely
 * changes is honoured; the resubscribe happens within one commit's cleanup and
 * setup, so no store write can land in the gap.
 */
export function useCloudCapabilityRestored(onRestored: () => void): void {
  useEffect(() => {
    return useAuthStore.subscribe((state, previousState) => {
      if (
        authorizesCloudCapability(previousState.status) ||
        !authorizesCloudCapability(state.status)
      ) {
        return;
      }
      onRestored();
    });
  }, [onRestored]);
}
