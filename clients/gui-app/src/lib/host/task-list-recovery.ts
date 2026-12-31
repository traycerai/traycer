import type { Query, QueryClient } from "@tanstack/react-query";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  readyRemoteSessionServes,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import { hostQueryKeys } from "@/lib/query-keys";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { subscribeWakeSignals } from "./stream-wake-reconnect";

function viewerNow(): string | null {
  const state = useAuthStore.getState();
  return authorizesCloudCapability(state.status)
    ? (state.contextMetadata?.userId ?? null)
    : null;
}

// A remote computer has its own recovery sweep. The local computer can
// stay connected for the entire time both it and this window are offline.
function readsThroughThisNetwork(
  query: Query,
  viewer: string,
  localHostId: string | null,
  includeDirectory: boolean,
): boolean {
  const key = query.queryKey;
  if (key[4] !== viewer) return false;
  if (hostQueryKeys.matchesMethodOnAnyHost(key, "environment.list"))
    return includeDirectory;
  return (
    localHostId !== null &&
    key[1] === localHostId &&
    (hostQueryKeys.matchesMethodOnAnyHost(key, "epic.listCloudChats") ||
      hostQueryKeys.matchesMethodOnAnyHost(key, "epic.listChatRecords"))
  );
}

/** Only a failed list the person is still looking at needs another answer. */
export function subscribeTaskListRecovery<
  Registry extends VersionedRpcRegistry,
>(
  binding: HostRuntimeBinding<Registry>,
  runnerHost: IRunnerHost,
  client: QueryClient,
): () => void {
  const { hostClient, directory, auth } = binding;
  let disposed = false;
  const waiting = new WeakSet<Promise<unknown>>();
  // Readiness and availability can both announce the same pool recovery.
  // A later recovery can still overtake this one's request.
  let poolReads = new WeakSet<Promise<unknown>>();
  const recover = (source: "pool" | "wake" | "verified") => {
    const startedHere = source === "pool" ? poolReads : null;
    const viewer = viewerNow();
    if (disposed || viewer === null) return;
    const localHostId = directory.getLocalHostId();
    const cache = client.getQueryCache();
    const retry = (query: Query): void => {
      if (
        query.state.status !== "error" ||
        query.state.fetchStatus !== "idle" ||
        !(query.state.error instanceof HostRpcError) ||
        query.state.error.code !== "RPC_ERROR"
      )
        return;
      void client.refetchQueries(
        { type: "active", queryKey: query.queryKey, exact: true },
        { cancelRefetch: false },
      );
      if (query.promise !== undefined) startedHere?.add(query.promise);
    };
    for (const query of cache.findAll({
      type: "active",
      queryKey: hostQueryKeys.base(),
    })) {
      if (
        !readsThroughThisNetwork(
          query,
          viewer,
          localHostId,
          source !== "verified",
        )
      )
        continue;
      const attempt = query.promise;
      // The companion signal can arrive after this pool's retry has failed.
      if (attempt !== undefined && startedHere?.has(attempt)) continue;
      if (query.state.fetchStatus === "idle") retry(query);
      else if (attempt !== undefined && !waiting.has(attempt)) {
        waiting.add(attempt);
        // A read sent before the network returned may fail just after it.
        // Let that attempt settle, and never replace a newer read.
        void attempt.catch((error: unknown) => {
          if (
            !disposed &&
            viewerNow() === viewer &&
            cache.get(query.queryHash) === query &&
            query.promise === attempt &&
            query.state.error === error
          )
            retry(query);
        });
      }
    }
  };
  const stopWake = subscribeWakeSignals(runnerHost, () => recover("wake"));
  const stopHost = hostClient.onChange((event) => {
    if (
      event.reason === "availability-recovered" &&
      event.currentHostId === POOL_HOST_ID
    )
      recover("pool");
  });
  // An outage can end without an OS network change. Readiness notifications
  // include other sessions, so only react to this viewer's pool coming back.
  const readyViewer = () => {
    const viewer = viewerNow();
    return viewer !== null && readyRemoteSessionServes(POOL_HOST_ID, viewer, [])
      ? viewer
      : null;
  };
  let ready = readyViewer();
  const stopPool = subscribeRemoteSessionReadiness(() => {
    const previous = ready;
    ready = readyViewer();
    if (ready === previous) return;
    if (previous !== null) poolReads = new WeakSet();
    if (ready !== null) recover("pool");
  });
  const stopVerified = auth
    .getRequestContextProvider()
    .onSessionVerified((era) => {
      // subscribeSignInReadsReask already covers the directory on this edge.
      if (era.identity === viewerNow()) recover("verified");
    });
  return () => {
    disposed = true;
    stopVerified();
    stopPool();
    stopHost();
    stopWake();
  };
}
