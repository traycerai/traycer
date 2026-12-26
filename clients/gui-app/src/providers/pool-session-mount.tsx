import {
  useCallback,
  useEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { RequestContext } from "@traycer/protocol/auth/request-context";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useHostClient } from "@/lib/host";
import {
  clearPoolSessionOpenState,
  openPoolSessionIfNeeded,
  recoverPoolSession,
  watchClosedPoolSession,
} from "@/lib/host/pool-session-opener";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { isMobileApp } from "@/lib/mobile-app";
import { subscribeWakeSignals } from "@/lib/host/stream-wake-reconnect";
import { onWakeReconnect } from "@/lib/host/wake-reconnect";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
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
 * terminally or is parked on reconnect backoff.
 */
export function PoolSessionMount(): ReactNode {
  const hostClient = useHostClient();
  const runnerHost = useRunnerHostOrNull();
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
  // Set when cloud authorization drops so a same-context promotion back to
  // `signed-in` clears any kept terminal refusal before re-dialing the pool.
  const needsRecoveryAfterDeauthRef = useRef(false);
  useEffect(() => {
    if (!authorized || userId === null || requestContext === null) {
      clearPoolSessionOpenState(requestContext);
      if (!authorized) {
        needsRecoveryAfterDeauthRef.current = true;
      }
      return;
    }
    if (needsRecoveryAfterDeauthRef.current) {
      needsRecoveryAfterDeauthRef.current = false;
      recoverPoolSession(hostClient, "auth-reauthorized");
    } else {
      openPoolSessionIfNeeded(hostClient);
    }
    if (runnerHost !== null) {
      return subscribeWakeSignals(runnerHost, (reason) => {
        recoverPoolSession(hostClient, reason);
      });
    }
    return onWakeReconnect(() => {
      recoverPoolSession(hostClient, "wake-online");
    });
  }, [hostClient, runnerHost, authorized, userId, requestContext]);

  if (
    !isMobileApp() ||
    !authorized ||
    userId === null ||
    requestContext === null
  )
    return null;
  return (
    <PhonePoolRecovery
      hostClient={hostClient}
      requestContext={requestContext}
    />
  );
}

function PhonePoolRecovery({
  hostClient,
  requestContext,
}: {
  readonly hostClient: HostClient<HostRpcRegistry>;
  readonly requestContext: RequestContext;
}): null {
  const activeTask = useEpicCanvasStore((state) => state.activeTabId !== null);
  const waitingForPeer = useSelectionAuthorityStore(
    (state) => activeTask && state.servingPeer === null,
  );
  useEffect(() => {
    if (!waitingForPeer) return;
    return watchClosedPoolSession(hostClient, requestContext);
  }, [waitingForPeer, requestContext, hostClient]);
  return null;
}
