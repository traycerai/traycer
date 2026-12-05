import { useAuthStore } from "@/stores/auth/auth-store";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { subscribeHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostDirectoryEntryForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useHostStreamClientBindingFor } from "@/hooks/host/use-host-stream-client-for";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  accountPlacementReady,
  accountPreferencesServedByMainProcess,
  subscribeAccountPlacement,
} from "@/lib/persist/preference-storage";
import { useStreamAuthRevalidator } from "@/lib/host/stream-auth-revalidator";
import {
  holdDraftMirrorSession,
  readDraftMirrorRetryVersion,
  retryDraftMirrorSession,
  type AcquireDraftMirrorArgs,
  subscribeDraftMirrorStopped,
} from "@/lib/drafts/draft-mirror-coordinator";

/**
 * Acquires a refcounted `drafts.list` + `drafts.subscribe` session for
 * `hostId`. No-ops when the host is unreachable or predates the methods
 * (`E_HOST_UNSUPPORTED` / missing manifest) — stores stay device-local.
 */
export function useDraftMirrorForHost(hostId: string | null): void {
  const accountId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  const accountReady = useSyncExternalStore(
    subscribeAccountPlacement,
    () =>
      !accountPreferencesServedByMainProcess() ||
      accountPlacementReady(accountId),
  );
  const client = useHostClientForHostId(hostId);
  const entry = useHostDirectoryEntryForHostId(hostId);
  const auth = useStreamAuthRevalidator();
  const streamBinding = useHostStreamClientBindingFor(entry, auth);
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
      !accountReady ||
      hostId === null ||
      hostId === POOL_HOST_ID ||
      client === null ||
      streamBinding === null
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
    accountReady,
    client,
    hostId,
    readiness.isReady,
    streamBinding,
    unarySupport,
  ]);

  useEffect(() => {
    if (mirror === null) return;
    return holdDraftMirrorSession(mirror);
  }, [accountId, mirror]);

  useEffect(() => {
    if (mirror !== null && retryVersion !== null)
      retryDraftMirrorSession(mirror);
  }, [mirror, retryVersion]);
}
