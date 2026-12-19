import { setupFor, useSetupAfter } from "./use-sandbox-setup-held";
import { useId, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useHostCapabilityProbe } from "@/hooks/host/use-host-capability-probe";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import type { HostRpcRegistry } from "@/lib/host";
import { sandboxSettingsEvidence } from "@traycer/protocol/host/sandbox-settings";
import { sandboxSettingsReadiness } from "@/lib/sandboxes/sandbox-readiness";

/** A wake or connection change needs its own receipt; background polls keep that receipt valid. */
export function useSandboxSettingsStatus(sandbox: SandboxSummary | null) {
  const hostId = sandbox?.hostId ?? null;
  const client = useHostClientForHostId(hostId);
  const cache = useQueryClient().getQueryCache();
  const stamp = useSetupAfter((setup) => setup.get(hostId ?? "")?.stamp);
  const episode = useSettingsEpisode(sandbox, client, stamp);
  const supported = useHostMethodSupport(hostId, "environment.status");
  const capability = useHostCapabilityProbe({
    client,
    stale: episode.awake && hostId !== null && supported !== true,
    incarnation: episode.cacheIdentity,
  });
  const query = useHostQuery<HostRpcRegistry, "environment.status">({
    cacheKeyIdentity: episode.cacheIdentity,
    client,
    method: "environment.status",
    params: {},
    options: {
      enabled: episode.awake && hostId !== null && supported === true,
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
  // A receipt can change in the cache before React renders the next poll, and a
  // setup change since this render begins an episode this receipt does not answer.
  function statusNow(): SandboxSettingsStatusNow {
    if (setupFor(hostId ?? "")?.stamp !== stamp) return "pending";
    if (supported !== true) return legacyReady ? "ready" : "pending";
    const current = cache.get<typeof query.data>(query.entryHash)?.state.data;
    if (current === undefined) return "pending";
    return sandboxSettingsReadiness(current).ready ? "ready" : "unready";
  }
  function readyNow(): boolean {
    return statusNow() === "ready";
  }
  return {
    ...query,
    ready: readiness.ready,
    failure,
    readyNow,
    statusNow,
    legacyReady,
    episode: episode.identity,
  };
}

export type SandboxSettingsStatusNow = "ready" | "unready" | "pending";

let nextSettingsEpisodeToken = 0;
const settingsEpisodeByHost = new Map<
  string,
  { readonly identity: string; readonly token: number }
>();

/** Monotonic per-host settings episode token across host registration, wake start, admission stamp and account changes. */
export function sandboxSettingsEpisode(
  sandbox: SandboxSummary | null,
  host: Pick<
    HostDirectoryEntry,
    "websocketUrl" | "version" | "transportDialability"
  > | null,
  userId: string | null,
  stamp: number | undefined,
): string {
  const identity = JSON.stringify([
    sandbox?.hostId,
    sandbox?.state === "awake",
    sandbox?.lastTransitionAt,
    stamp,
    host?.websocketUrl,
    host?.version,
    host?.transportDialability,
    userId,
  ]);
  const hostId = sandbox?.hostId;
  if (!hostId) return identity;
  const current = settingsEpisodeByHost.get(hostId);
  if (current?.identity === identity) return `${hostId}:${current.token}`;
  const token = ++nextSettingsEpisodeToken;
  settingsEpisodeByHost.set(hostId, { identity, token });
  return `${hostId}:${token}`;
}

/** Cache identity fences both a prior mount's evidence and requests from an earlier wake. */
function useSettingsEpisode(
  sandbox: SandboxSummary | null,
  client: HostClient<HostRpcRegistry> | null,
  stamp: number | undefined,
) {
  const host = useHostDirectoryEntry(sandbox?.hostId ?? null);
  const userId = useRequestContextUserId(client);
  const awake = sandbox?.state === "awake";
  const identity = sandboxSettingsEpisode(sandbox, host, userId, stamp);
  const mountId = useId();
  const [episode, setEpisode] = useState(() => ({ identity, generation: 0 }));
  let current = episode;
  if (episode.identity !== identity) {
    current = { identity, generation: episode.generation + 1 };
    setEpisode(current);
  }
  return {
    awake,
    identity,
    cacheIdentity: ["sandbox-settings", mountId, identity, current.generation],
  };
}
