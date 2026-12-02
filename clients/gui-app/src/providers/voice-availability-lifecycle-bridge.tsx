import { useCallback, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  classifyAuthIdentity,
  useAuthIdentityTransition,
  type AuthIdentity,
  type AuthIdentityTransition,
} from "@/hooks/auth/use-auth-identity-transition";
import { voiceQueryKeys } from "@/lib/query-keys";
import { useAuthStore, type AuthState } from "@/stores/auth/auth-store";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

function identityOf(state: AuthState): AuthIdentity {
  return {
    status: state.status,
    userId: state.contextMetadata?.userId ?? null,
  };
}

/**
 * Forgets whether the deployment offers voice when the person signs out. The
 * answer is read once per sign-in and held as fresh for good, and the query
 * cache outlives a sign-out, so the same person signing back in would otherwise
 * never read it again. Lives above the shell, which is gone by then.
 *
 * Also retires the voice store's sign-in on a confirmed sign-out or a switch
 * of account, at the auth-store write itself rather than in an effect: the
 * last call's line is drawn only for the sign-in it belongs to, and the shell's
 * unmount, the call controller's own switch handling and a late answer to a
 * dial can then arrive in any order and still be judged against the sign-in
 * already current. A switch is seen here even while no call controller is
 * mounted.
 */
export function VoiceAvailabilityLifecycleBridge(): null {
  const queryClient = useQueryClient();
  const status = useAuthStore((state) => state.status);
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const onTransition = useCallback(
    (transition: AuthIdentityTransition) => {
      if (transition.kind !== "signedOut") return;
      queryClient.removeQueries({ queryKey: voiceQueryKeys.availabilityAll() });
    },
    [queryClient],
  );
  useAuthIdentityTransition(status, userId, onTransition);
  useEffect(() => {
    const initial = useAuthStore.getState();
    let prior = classifyAuthIdentity(
      null,
      identityOf(initial),
      initial.signedOutCause,
      true,
    ).compareNextAgainst;
    return useAuthStore.subscribe((state) => {
      const { transition, compareNextAgainst } = classifyAuthIdentity(
        prior,
        identityOf(state),
        state.signedOutCause,
        false,
      );
      prior = compareNextAgainst;
      if (
        transition?.kind === "signedOut" ||
        transition?.kind === "userSwitched"
      ) {
        useVoiceSessionStore.getState().retireSignIn();
      }
    });
  }, []);
  return null;
}
