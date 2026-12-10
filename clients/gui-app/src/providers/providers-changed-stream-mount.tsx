import { useEffect, type ReactNode } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { ProvidersChangedStreamClient } from "@traycer-clients/shared/host-transport/providers-changed-stream-client";
import { acquireHostConnection } from "@traycer-clients/shared/host-client/host-connection-registry";
import { isReopenableHostStreamClose } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import type { ProviderId } from "@traycer/protocol/host/provider-ids";
import {
  PROVIDER_CATALOG_INVALIDATIONS,
  PROVIDER_INVALIDATIONS,
} from "@/hooks/providers/invalidations";
import {
  useProvidersChangedHost,
  useProvidersChangedHostIds,
} from "@/hooks/providers/use-providers-changed-host";
import { useSurfaceHostStreamBinding } from "@/hooks/host/use-surface-host-stream-binding";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import {
  StreamRuntimeContext,
  useStreamHostId,
  useStreamMethodSupport,
  useWsStreamClient,
} from "@/lib/host/stream-runtime-context";
import { observeProfileUsageRetirements } from "@/lib/rate-limits/observe-profile-usage-retirements";
import { hostQueryKeys } from "@/lib/query-keys";

const HEALTHY_SESSION_RESET_MS = 30_000;

export function ProfileUsageRetirementsMount(): ReactNode {
  const queryClient = useQueryClient();
  useEffect(() => observeProfileUsageRetirements(queryClient), [queryClient]);
  return null;
}

/**
 * The window's default computer keeps its subscription with no list on
 * screen: its harness, guide and judge reads are refreshed by the same event.
 */
export function ProvidersChangedDefaultHostMount(): ReactNode {
  useProvidersChangedHost(useStreamHostId());
  return null;
}

/** One provider-change subscription per computer the window holds reads for. */
export function ProvidersChangedStreamMount(): ReactNode {
  return useProvidersChangedHostIds().map((hostId) => (
    <ProvidersChangedHostStream key={hostId} hostId={hostId} />
  ));
}

function ProvidersChangedHostStream(props: {
  readonly hostId: string;
}): ReactNode {
  // The app-wide binding when it is this computer's, so the default computer
  // keeps riding the window's own socket; null while another computer's
  // transport is being built, which opens nothing.
  const binding = useSurfaceHostStreamBinding(props.hostId);
  return (
    <StreamRuntimeContext.Provider value={binding}>
      <ProvidersChangedSubscription />
    </StreamRuntimeContext.Provider>
  );
}

function ProvidersChangedSubscription(): ReactNode {
  const wsStreamClient = useWsStreamClient();
  const support = useStreamMethodSupport("providers.changed");
  const unsupported = support === "unsupported";
  const hostId = useStreamHostId();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (wsStreamClient === null || hostId === null || unsupported) {
      return;
    }
    const hostConnection = acquireHostConnection(hostId);
    const streamClient = wsStreamClient;
    let disposed = false;
    let currentClient: ProvidersChangedStreamClient | null = null;
    const reopenScheduler = hostConnection.reconnect.openReopenLane(() => {
      currentClient?.close();
      currentClient = null;
      openClient();
    }, isReopenableHostStreamClose);
    // A provider event names its provider, so only that harness's model and
    // command catalogs are refetched (a cold `listModels` can spawn its
    // server); the catch-up on open names none and refreshes every harness's,
    // since any provider may have changed during the disconnect.
    const refreshProviderQueries = (changed: ProviderId | null): void => {
      const queryKeys: Array<QueryKey> = PROVIDER_INVALIDATIONS.map((method) =>
        hostQueryKeys.methodScope(hostId, method),
      );
      for (const method of PROVIDER_CATALOG_INVALIDATIONS) {
        const scope = hostQueryKeys.methodScope(hostId, method);
        queryKeys.push(
          changed === null
            ? scope
            : [...scope, { harnessId: providerIdToGuiHarnessId(changed) }],
        );
      }
      for (const queryKey of queryKeys) {
        // Invalidation alone joins a first fetch with no cached data, whose
        // answer may predate the change. Cancelling first makes the refetch a
        // read sent after it. Only observed reads are cancelled, as only they
        // are refetched; a caller that must keep its own answer reads under a
        // key of its own. A read that already holds data is left to the
        // invalidation, whose own cancel hands anyone awaiting it the
        // replacement's answer rather than the data it held. The refetch is
        // not fenced by `disposed`: the cancel has already dropped that first
        // fetch, and only it replaces it.
        void queryClient
          .cancelQueries({
            queryKey,
            type: "active",
            predicate: (query) => query.state.data === undefined,
          })
          .then(() => queryClient.invalidateQueries({ queryKey }));
      }
    };

    function openClient(): void {
      if (disposed) return;
      let client: ProvidersChangedStreamClient | null = null;
      let openedAtMs = 0;
      client = new ProvidersChangedStreamClient({
        wsStreamClient: streamClient,
        onChanged: (providerId) => {
          if (currentClient !== client) return;
          reopenScheduler.resetBackoff();
          refreshProviderQueries(providerId);
        },
        onConnectionStatus: (status, reason) => {
          if (currentClient !== client) return;
          if (status === "open") {
            openedAtMs = Date.now();
            // Catch up after any disconnect window even when the host emitted
            // no later provider event to wake this renderer.
            refreshProviderQueries(null);
            return;
          }
          if (status !== "closed") return;
          if (
            openedAtMs !== 0 &&
            Date.now() - openedAtMs >= HEALTHY_SESSION_RESET_MS
          ) {
            reopenScheduler.resetBackoff();
          }
          reopenScheduler.scheduleAfterClose(reason);
        },
      });
      currentClient = client;
    }

    openClient();
    return () => {
      disposed = true;
      reopenScheduler.dispose();
      currentClient?.close();
      currentClient = null;
      hostConnection.release();
    };
  }, [hostId, queryClient, unsupported, wsStreamClient]);

  return null;
}
