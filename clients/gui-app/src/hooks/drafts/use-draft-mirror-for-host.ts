import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { subscribeHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostDirectoryEntryForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useHostStreamClientBindingFor } from "@/hooks/host/use-host-stream-client-for";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import { remoteAwareOwnerIdentityKey } from "@/lib/host/transport-key";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useStreamAuthRevalidator } from "@/lib/host/stream-auth-revalidator";
import {
  holdDraftMirrorSession,
  readDesktopDraftMirrorAccountLifetime,
  readDraftMirrorRetryVersion,
  retryDraftMirrorSession,
  type AcquireDraftMirrorArgs,
  subscribeDraftMirrorSessions,
  subscribeDraftMirrorStopped,
} from "@/lib/drafts/draft-mirror-coordinator";

/**
 * Acquires a refcounted `drafts.list` + `drafts.subscribe` session for
 * `hostId`. No-ops when the host is unreachable or predates the methods
 * (`E_HOST_UNSUPPORTED` / missing manifest) — stores stay device-local.
 */
export function useDraftMirrorForHost(hostId: string | null): void {
  const client = useHostClientForHostId(hostId);
  const entry = useHostDirectoryEntryForHostId(hostId);
  const auth = useStreamAuthRevalidator();
  const streamBinding = useHostStreamClientBindingFor(entry, auth);
  const accountLifetime = useSyncExternalStore(
    subscribeDraftMirrorSessions,
    readDesktopDraftMirrorAccountLifetime,
    () => null,
  );
  const desktop = accountLifetime !== null;
  const accountId = useAuthStore((state) =>
    desktop ? (state.contextMetadata?.userId ?? null) : null,
  );
  const requestUserId = useRequestContextUserId(client);
  const requestAccountId = desktop ? requestUserId : null;
  const transportKey = remoteAwareOwnerIdentityKey(entry, accountId);
  const unarySupport = useHostMethodSupport(hostId, "drafts.upsert");
  const readiness = useReactiveHostReadiness(client);
  const subscribe = useCallback(
    (listener: () => void) => {
      if (hostId === null || hostId === POOL_HOST_ID) return () => undefined;
      const unsubscribeRow = subscribeHostRowChanged(hostId, listener);
      const unsubscribeStopped = subscribeDraftMirrorStopped(listener);
      return () => {
        unsubscribeRow();
        unsubscribeStopped();
      };
    },
    [hostId],
  );
  const retryVersion = useSyncExternalStore(
    subscribe,
    () =>
      hostId === null || hostId === POOL_HOST_ID
        ? null
        : readDraftMirrorRetryVersion(hostId),
    () => null,
  );
  const mirror = useMemo((): AcquireDraftMirrorArgs | null => {
    if (
      hostId === null ||
      hostId === POOL_HOST_ID ||
      client === null ||
      streamBinding === null ||
      (desktop &&
        (accountId === null ||
          accountId !== requestAccountId ||
          streamBinding.transportKey !== transportKey))
    )
      return null;
    if (unarySupport !== true || !readiness.isReady) return null;
    return {
      hostId,
      client,
      streamClient: streamBinding.client,
      timing: undefined,
    };
  }, [
    accountId,
    client,
    desktop,
    hostId,
    readiness.isReady,
    requestAccountId,
    streamBinding,
    transportKey,
    unarySupport,
  ]);

  useEffect(() => {
    if (mirror === null || !stillOwnsMirror(client, accountId, accountLifetime))
      return;
    return holdDraftMirrorSession(mirror);
  }, [accountId, accountLifetime, client, mirror]);

  useEffect(() => {
    if (
      mirror !== null &&
      retryVersion !== null &&
      stillOwnsMirror(client, accountId, accountLifetime)
    )
      retryDraftMirrorSession(mirror);
  }, [accountId, accountLifetime, client, mirror, retryVersion]);
}

function stillOwnsMirror(
  client: HostClient<HostRpcRegistry> | null,
  accountId: string | null,
  accountLifetime: number | null,
): boolean {
  return (
    (accountLifetime === null &&
      readDesktopDraftMirrorAccountLifetime() === null) ||
    (accountId !== null &&
      readDesktopDraftMirrorAccountLifetime() === accountLifetime &&
      useAuthStore.getState().contextMetadata?.userId === accountId &&
      client?.getRequestContextUserId() === accountId)
  );
}
