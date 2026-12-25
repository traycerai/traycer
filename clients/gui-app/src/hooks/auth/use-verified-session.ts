import { useCallback, useSyncExternalStore } from "react";
import type { AuthService } from "@/lib/auth/auth-service";
import {
  signInLifetimeKey,
  subscribeSignInLifetime,
  verifiedSessionKey,
} from "@/lib/auth/sign-in-lifetime";
import { useHostBinding } from "@/lib/host";

const NOTHING_TO_FOLLOW = (): void => {};

function useFollowedSignIn(
  keyOf: (auth: AuthService) => string | null,
): string | null {
  const auth = useHostBinding()?.auth ?? null;
  const subscribe = useCallback(
    (onMove: () => void) =>
      auth === null ? NOTHING_TO_FOLLOW : subscribeSignInLifetime(auth, onMove),
    [auth],
  );
  return useSyncExternalStore(subscribe, () =>
    auth === null ? null : keyOf(auth),
  );
}

/** {@link verifiedSessionKey} of the window's auth, followed as it moves. */
export function useVerifiedSession(): string | null {
  return useFollowedSignIn(verifiedSessionKey);
}

/** {@link signInLifetimeKey} of the window's auth, followed as it moves. */
export function useSignInLifetime(): string | null {
  return useFollowedSignIn(signInLifetimeKey);
}
