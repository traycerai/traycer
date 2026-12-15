import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useEffect } from "react";
import { create } from "zustand";
import type { UseQueryResult } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  EnvironmentHostListResponseV12,
  EnvironmentHostRecordV11,
} from "@traycer/protocol/host/environment/contracts";
import { useConfigurationSource } from "@/components/settings/environment/configuration-source";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useConfigurationHostListQuery } from "@/hooks/environment/use-configuration-host-list-query";
import type { HostRpcRegistry } from "@/lib/host";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

interface ViewingHostState {
  readonly picks: Readonly<Record<string, string>>;
  readonly recent: Readonly<Record<string, readonly string[]>>;
  readonly pick: (key: string, viewerId: string, hostId: string) => void;
  readonly visit: (viewerId: string, hostId: string) => void;
}

/** Viewing a host in this window leaves it asleep and preserves the serving peer. */
const useViewingHosts = create<ViewingHostState>((set) => ({
  picks: {},
  recent: {},
  pick: (key, viewerId, hostId) =>
    set((state) => ({
      picks: { ...state.picks, [key]: hostId },
      recent: {
        ...state.recent,
        [viewerId]: [
          hostId,
          ...(state.recent[viewerId] ?? []).filter((id) => id !== hostId),
        ],
      },
    })),
  visit: (viewerId, hostId) =>
    set((state) => {
      if (state.recent[viewerId]?.[0] === hostId) return state;
      return {
        recent: {
          ...state.recent,
          [viewerId]: [
            hostId,
            ...(state.recent[viewerId] ?? []).filter((id) => id !== hostId),
          ],
        },
      };
    }),
}));

const NO_HOSTS: readonly EnvironmentHostRecordV11[] = [];
const NO_RECENT: readonly string[] = [];

export interface TeamViewingHost {
  readonly hosts: UseQueryResult<EnvironmentHostListResponseV12, HostRpcError>;
  readonly viewingHost: EnvironmentHostRecordV11 | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly selectHost: (hostId: string) => boolean;
  readonly canSelectHost: (hostId: string) => boolean;
}

/**
 * The team's host inventory is the app's own read of authn on the viewer's
 * session. Host-local facts and file previews use the explicit team host
 * picked from that list, or no host; neither falls through to Personal.
 */
export function useTeamViewingHost(): TeamViewingHost {
  return useTeamViewingHostWithInventoryRetention(undefined);
}

export function useTeamViewingHostWithInventoryRetention(
  gcTime: number | undefined,
): TeamViewingHost {
  const source = useConfigurationSource();
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const environmentId = source.kind === "pool" ? source.environmentId : "";
  const hosts = useConfigurationHostListQuery({
    environmentId,
    enabled: source.kind === "pool",
    poll: true,
    gcTime,
  });
  const key = JSON.stringify([viewerId, environmentId]);
  const pickedId = useViewingHosts((state) => state.picks[key]);
  const recent = useViewingHosts(
    (state) => state.recent[viewerId] ?? NO_RECENT,
  );
  const pick = useViewingHosts((state) => state.pick);
  const visit = useViewingHosts((state) => state.visit);
  const activeHostId = useEffectiveHostId();
  const rows =
    source.kind === "pool" && viewerId.length > 0 && authorized
      ? (environmentReadData(hosts)?.hosts ?? NO_HOSTS)
      : NO_HOSTS;
  const eligible = rows.filter((host) => isEligible(host, activeHostId));
  const eligibleIds = new Set(eligible.map((host) => host.hostId));
  const selected =
    eligible.find((host) => host.hostId === pickedId) ??
    recent
      .flatMap((id) => eligible.filter((host) => host.hostId === id))
      .at(0) ??
    eligible.find((host) => host.hostId === activeHostId) ??
    eligible.at(0) ??
    null;
  const requester = useHostClientForHostId(selected?.hostId ?? null);

  useEffect(() => {
    if (
      activeHostId !== null &&
      rows.some((host) => host.hostId === activeHostId)
    ) {
      visit(viewerId, activeHostId);
    }
  }, [rows, activeHostId, viewerId, visit]);

  return {
    hosts,
    viewingHost: selected,
    client: selected === null ? null : requester,
    canSelectHost: (hostId: string): boolean => eligibleIds.has(hostId),
    selectHost: (hostId: string): boolean => {
      if (!eligibleIds.has(hostId)) return false;
      pick(key, viewerId, hostId);
      return true;
    },
  };
}

/**
 * Whether there is anywhere to switch to: an eligible host that is not the
 * one being viewed. The host switch, the picker's verb and a card's
 * `Pick one.` are all drawn on this one answer, so none of them can offer a
 * switch another would open empty.
 */
export function canSwitchViewingHost(scope: TeamViewingHost): boolean {
  const viewing = scope.viewingHost;
  if (viewing === null) return false;
  const hosts = environmentReadData(scope.hosts)?.hosts ?? NO_HOSTS;
  return hosts.some(
    (host) =>
      host.hostId !== viewing.hostId && scope.canSelectHost(host.hostId),
  );
}

/**
 * An older inventory cannot prove another host is eligible for a team read.
 * The window's own host needs no proof: the window is talking to it, and the
 * list holds only hosts bound to that environment. The cloud's flag lapses
 * for a desktop host that is not relay-attached, minutes after its last report.
 */
function isEligible(
  host: EnvironmentHostRecordV11,
  activeHostId: string | null,
): boolean {
  return host.reachable || host.hostId === activeHostId;
}
