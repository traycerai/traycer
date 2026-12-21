import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useHostClient } from "@/lib/host";
import {
  clearPoolSessionOpenState,
  openPoolSessionIfNeeded,
  recoverPoolSession,
} from "@/lib/host/pool-session-opener";
import { onWakeReconnect } from "@/lib/host/wake-reconnect";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/**
 * Keeps this build's server pool session open across auth transitions and
 * wake/network recoveries, mounted once per app. `HostRuntimeProvider` starts
 * the initial dial immediately on runtime start using the same idempotent
 * opener; this mount handles subsequent context transitions, re-authorization
 * of an in-place rotated context, and recovery if the session closed
 * terminally.
 */
export function PoolSessionMount(): null {
  const hostClient = useHostClient();
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const requestContext = useSyncExternalStore(
    useCallback(
      (onStoreChange: () => void) => hostClient.onChange(onStoreChange),
      [hostClient],
    ),
    useCallback(() => hostClient.getRequestContext(), [hostClient]),
    () => null,
  );
  useEffect(() => {
    if (!authorized || userId === null || requestContext === null) {
      clearPoolSessionOpenState(requestContext);
      return;
    }
    openPoolSessionIfNeeded(hostClient);
    return onWakeReconnect(() => {
      recoverPoolSession(hostClient, "wake-reconnect");
    });
  }, [hostClient, authorized, userId, requestContext]);
  return null;
}
