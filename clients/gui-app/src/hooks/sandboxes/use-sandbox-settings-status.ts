import { postWakeStatus } from "./post-wake-status";
import {
  hostRegistrationSignature,
  observeHostRegistration,
  readHostRegistrationEpoch,
  setupFor,
  useHostRegistrationEpoch,
  useSetupAfter,
  type HostRegistrationDirectory,
  type HostRegistrationFields,
} from "./use-sandbox-setup-held";
import { useId, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { useHostCapabilityProbe } from "@/hooks/host/use-host-capability-probe";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { sandboxSettingsEvidence } from "@traycer/protocol/host/sandbox-settings";
import { sandboxSettingsReadiness } from "@/lib/sandboxes/sandbox-readiness";

function readLiveHostAndEpoch(
  hostId: string | null,
  directory: HostRegistrationDirectory | null,
  fallbackHost: HostRegistrationFields | null,
): {
  readonly liveHost: HostRegistrationFields | null;
  readonly liveEpoch: number;
} {
  if (hostId === null) return { liveHost: null, liveEpoch: 0 };
  if (directory !== null) {
    const liveHost = directory.findById(hostId) ?? null;
    return {
      liveHost,
      liveEpoch: observeHostRegistration(hostId, liveHost).epoch,
    };
  }
  return {
    liveHost: fallbackHost,
    liveEpoch: readHostRegistrationEpoch(hostId),
  };
}

/**
 * A wake or connection change needs its own receipt; background polls keep that receipt valid.
 * While `reading` is false the host is not asked, and the last receipt stays.
 */
export function useSandboxSettingsStatus(
  sandbox: SandboxSummary | null,
  reading: boolean,
) {
  const hostId = sandbox?.hostId ?? null;
  const binding = useHostBinding();
  const directory = binding?.directory ?? null;
  const host = useHostDirectoryEntry(hostId);
  const client = useHostClientForHostId(hostId);
  const userId = useRequestContextUserId(client);
  const queryClient = useQueryClient();
  const cache = queryClient.getQueryCache();
  const stamp = useSetupAfter((setup) => setup.get(hostId ?? "")?.stamp);
  const registrationEpoch = useHostRegistrationEpoch(hostId, directory, host);
  const scope = postWakeStatus(
    { binding, host, client: queryClient, userId, epoch: registrationEpoch },
    sandbox,
  );
  const episode = useSettingsEpisode({
    sandbox,
    host,
    userId,
    stamp,
    registrationEpoch,
    scope,
  });
  const asks = reading && episode.awake && hostId !== null;
  const supported = useHostMethodSupport(hostId, "environment.status");
  const capability = useHostCapabilityProbe({
    client,
    stale: asks && supported !== true,
    incarnation: episode.cacheIdentity,
  });
  const query = useHostQuery<HostRpcRegistry, "environment.status">({
    cacheKeyIdentity: episode.cacheIdentity,
    client,
    method: "environment.status",
    params: {},
    options: {
      enabled: asks && supported === true,
      poll: true,
      staleTime: 0,
      gcTime: 0,
      refetchOnMount: (entry) =>
        !scope?.proof.has(entry.state) ||
        !entry.state.data ||
        !sandboxSettingsReadiness(entry.state.data).ready,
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
  function episodeNow(): string {
    const { liveHost, liveEpoch } = readLiveHostAndEpoch(
      hostId,
      directory,
      host,
    );
    const liveUserId = client?.getRequestContextUserId() ?? null;
    return sandboxSettingsEpisode(sandbox, liveHost, liveUserId, {
      stamp: setupFor(hostId ?? "")?.stamp,
      registrationEpoch: liveEpoch,
    });
  }
  // A receipt can change in the cache before React renders the next poll, and a
  // setup or registration change since this render begins an episode this receipt does not answer.
  function statusNow(): SandboxSettingsStatusNow {
    if ((scope && !scope.current()) || episodeNow() !== episode.identity)
      return "pending";
    if (supported !== true) return legacyReady ? "ready" : "pending";
    const current = cache.get<typeof query.data>(query.entryHash)?.state.data;
    if (current === undefined) return "pending";
    return sandboxSettingsReadiness(current).ready ? "ready" : "unready";
  }
  function failureNow() {
    const current = cache.get<typeof query.data>(query.entryHash)?.state;
    if (current?.status === "error") return null;
    if (sandbox?.guestConfigured === false)
      return sandboxSettingsEvidence(current?.data?.items ?? [], false);
    if (supported !== true || current?.data === undefined) return null;
    return sandboxSettingsReadiness(current.data).failure;
  }
  function readyNow(): boolean {
    return statusNow() === "ready";
  }
  return {
    ...query,
    ready: readiness.ready,
    failure,
    failureNow,
    readyNow,
    statusNow,
    legacyReady,
    episode: episode.identity,
    episodeNow,
  };
}

export type SandboxSettingsStatusNow = "ready" | "unready" | "pending";

export interface SandboxSettingsEpisodeFences {
  readonly stamp: number | undefined;
  readonly registrationEpoch: number;
}

let nextSettingsEpisodeToken = 0;
const settingsEpisodeByHost = new Map<
  string,
  { readonly identity: string; readonly token: number }
>();

/** Monotonic per-host settings episode token across host registration, wake start, admission stamp and account changes. */
export function sandboxSettingsEpisode(
  sandbox: SandboxSummary | null,
  host: HostRegistrationFields | null,
  userId: string | null,
  fences: SandboxSettingsEpisodeFences,
): string {
  const identity = JSON.stringify([
    sandbox?.hostId,
    sandbox?.state === "awake",
    sandbox?.lastTransitionAt,
    fences.stamp,
    fences.registrationEpoch,
    hostRegistrationSignature(host),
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
function useSettingsEpisode(input: {
  readonly scope: {
    readonly identity: readonly unknown[];
    readonly share: () => boolean;
  } | null;
  readonly sandbox: SandboxSummary | null;
  readonly host: HostRegistrationFields | null;
  readonly userId: string | null;
  readonly stamp: number | undefined;
  readonly registrationEpoch: number;
}) {
  const awake = input.sandbox?.state === "awake";
  const identity = sandboxSettingsEpisode(
    input.sandbox,
    input.host,
    input.userId,
    { stamp: input.stamp, registrationEpoch: input.registrationEpoch },
  );
  const mountId = useId();
  const scopeKey = JSON.stringify(input.scope?.identity);
  const start = (generation: number) => ({
    identity,
    generation,
    scopeKey,
    shared: input.scope?.share() ? input.scope.identity : null,
  });
  const [episode, setEpisode] = useState(() => start(0));
  let current = episode;
  if (episode.identity !== identity || episode.scopeKey !== scopeKey) {
    current = start(episode.generation + 1);
    setEpisode(current);
  }
  return {
    awake,
    identity,
    cacheIdentity: current.shared ?? [
      "sandbox-settings",
      mountId,
      identity,
      current.generation,
    ],
  };
}
