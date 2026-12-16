import { useCallback, useSyncExternalStore } from "react";
import {
  subscribeSignInLifetime,
  verifiedSessionKey,
} from "@/lib/auth/sign-in-lifetime";
import { useHostBinding } from "@/lib/host";

const NOTHING_TO_FOLLOW = (): void => {};

/** {@link verifiedSessionKey} of the window's auth, followed as it moves. */
export function useVerifiedSession(): string | null {
  const auth = useHostBinding()?.auth ?? null;
  const subscribe = useCallback(
    (onMove: () => void) =>
      auth === null ? NOTHING_TO_FOLLOW : subscribeSignInLifetime(auth, onMove),
    [auth],
  );
  return useSyncExternalStore(subscribe, () =>
    auth === null ? null : verifiedSessionKey(auth),
  );
}
