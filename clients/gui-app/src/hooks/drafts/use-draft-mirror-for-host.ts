import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { subscribeHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import { useHeldHostEntry } from "@/hooks/host/use-held-host-entry";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostDirectoryEntryForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useHostStreamClientBindingFor } from "@/hooks/host/use-host-stream-client-for";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import { remoteAwareOwnerIdentityKey } from "@/lib/host/transport-key";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useDraftPlacePeer } from "./use-draft-place-peer";
import { useStreamAuthRevalidator } from "@/lib/host/stream-auth-revalidator";
import {
  holdDraftMirrorSession,
  readDraftMirrorAccountLifetime,
  readDraftMirrorRetryVersion,
  retryDraftMirrorSession,
  type AcquireDraftMirrorArgs,
  subscribeDraftMirrorSessions,
  subscribeDraftMirrorStopped,
} from "@/lib/drafts/draft-mirror-coordinator";

/**
 * Acquires a refcounted session for the drafts for `hostId`: a `drafts.list` +
 * `drafts.subscribe` one with that computer, or one with the pool while they
 * are kept in the cloud. No-ops when that peer is unreachable or predates the
 * methods (`E_HOST_UNSUPPORTED` / missing manifest) — stores stay device-local.
 */
export function useDraftMirrorForHost(hostId: string | null): void {
  const { peerHostId, client } = useDraftPlacePeer(
    hostId,
    useHostClientForHostId(hostId),
  );
  const inCloud = peerHostId === POOL_HOST_ID;
  const entry = useHostDirectoryEntryForHostId(hostId);
  const auth = useStreamAuthRevalidator();
  const streamBinding = useHostStreamClientBindingFor(entry, auth);
  const accountLifetime = useSyncExternalStore(
    subscribeDraftMirrorSessions,
    readDraftMirrorAccountLifetime,
    readDraftMirrorAccountLifetime,
  );
  const accountId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  const requestAccountId = useRequestContextUserId(client);
  const transportKey = remoteAwareOwnerIdentityKey(
    useHeldHostEntry(entry, accountId),
    accountId,
  );
  const unarySupport = useHostMethodSupport(hostId, "drafts.upsert");
  const cloudSupport = useHostMethodSupport(POOL_HOST_ID, "drafts.saveForHost");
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
      accountId === null ||
      accountId !== requestAccountId
    )
      return null;
    if (inCloud) {
      // The first listing is what asks the pool, so not knowing yet is no no.
      if (cloudSupport === false) return null;
      return { hostId, client, streamClient: null, timing: undefined };
    }
    if (
      streamBinding === null ||
      streamBinding.transportKey !== transportKey ||
      unarySupport !== true ||
      !readiness.isReady
    )
      return null;
    return {
      hostId,
      client,
      streamClient: streamBinding.client,
      timing: undefined,
    };
  }, [
    accountId,
    client,
    cloudSupport,
    hostId,
    inCloud,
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
  accountLifetime: number,
): boolean {
  return (
    accountId !== null &&
    readDraftMirrorAccountLifetime() === accountLifetime &&
    useAuthStore.getState().contextMetadata?.userId === accountId &&
    client?.getRequestContextUserId() === accountId
  );
}
