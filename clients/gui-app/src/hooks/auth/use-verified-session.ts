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
  follows: boolean,
): string | null {
  const windowAuth = useHostBinding()?.auth ?? null;
  const auth = follows ? windowAuth : null;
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
  return useFollowedSignIn(verifiedSessionKey, true);
}

/** {@link signInLifetimeKey} of the window's auth, followed as it moves. */
export function useSignInLifetime(): string | null {
  return useFollowedSignIn(signInLifetimeKey, true);
}

/** {@link useSignInLifetime} while `follows`; otherwise null, following nothing. */
export function useSignInLifetimeWhile(follows: boolean): string | null {
  return useFollowedSignIn(signInLifetimeKey, follows);
}
