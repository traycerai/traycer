import { useId, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useHostCapabilityProbe } from "@/hooks/host/use-host-capability-probe";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useHostQuery } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import { sandboxSettingsEvidence } from "@traycer/protocol/host/sandbox-settings";
import { sandboxSettingsReadiness } from "@/lib/sandboxes/sandbox-readiness";

/**
 * A wake or connection change needs its own receipt; background polls keep
 * that receipt valid. `reading` false sends nothing and keeps the last answer,
 * which a read refreshes once `reading` is true again.
 */
export function useSandboxSettingsStatus(
  sandbox: SandboxSummary | null,
  reading: boolean,
) {
  const hostId = sandbox?.hostId ?? null;
  const client = useHostClientForHostId(hostId);
  const cache = useQueryClient().getQueryCache();
  const episode = useSettingsEpisode(sandbox, client);
  const supported = useHostMethodSupport(hostId, "environment.status");
  const capability = useHostCapabilityProbe({
    client,
    stale: reading && episode.awake && hostId !== null && supported !== true,
    incarnation: episode.cacheIdentity,
  });
  const query = useHostQuery<HostRpcRegistry, "environment.status">({
    cacheKeyIdentity: episode.cacheIdentity,
    client,
    method: "environment.status",
    params: {},
    options: {
      enabled:
        reading && episode.awake && hostId !== null && supported === true,
      poll: true,
      staleTime: 0,
      gcTime: 0,
    },
  });
  const legacyReady = supported === false && capability.data !== undefined;
  const readiness =
    supported === true && query.data !== undefined
      ? sandboxSettingsReadiness(query.data)
      : { ready: legacyReady, failure: null };
  const failure =
    sandbox?.guestConfigured === false
      ? sandboxSettingsEvidence(query.data?.items ?? [], false)
      : readiness.failure;
  // A receipt can change in the cache before React renders the next poll.
  function readyNow(): boolean {
    if (supported !== true) return legacyReady;
    const current = cache.get<typeof query.data>(query.entryHash)?.state.data;
    return current !== undefined && sandboxSettingsReadiness(current).ready;
  }
  return { ...query, ready: readiness.ready, failure, readyNow };
}

/** Cache identity fences both a prior mount's evidence and requests from an earlier wake. */
function useSettingsEpisode(
  sandbox: SandboxSummary | null,
  client: HostClient<HostRpcRegistry> | null,
) {
  const host = useHostDirectoryEntry(sandbox?.hostId ?? null);
  const awake = sandbox?.state === "awake";
  const identity = JSON.stringify([
    sandbox?.hostId,
    awake,
    sandbox?.lastTransitionAt,
    host?.websocketUrl,
    host?.version,
    host?.transportDialability,
    client?.getRequestContextUserId(),
  ]);
  const mountId = useId();
  const [episode, setEpisode] = useState(() => ({ identity, generation: 0 }));
  let current = episode;
  if (episode.identity !== identity) {
    current = { identity, generation: episode.generation + 1 };
    setEpisode(current);
  }
  return {
    awake,
    cacheIdentity: ["sandbox-settings", mountId, identity, current.generation],
  };
}
