import {
  AVAILABLE_HOST_ROW_SURFACE_STATE,
  hostOptionTeamOwner,
  isHostOptionSelectable,
  isSleepingSandboxPick,
  pickableHostOptions,
} from "@/components/settings/host-scope/host-option-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { getNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ComputerClient } from "../../../client";
import { hostDirectory } from "../../../live/directory/hosts";
import { fleetOf } from "../../settings/machine/fleet";
import { useCell } from "../../settings/machine/cell";
import { wakeSandbox } from "../../tools/sandbox/start";
import { useHostList, type TaskLive } from "../live";
import { ownerWhile } from "../writes";

export interface Destinations {
  /** Those that are on, or asleep and can be woken. */
  readonly offered: readonly HostScopeOption[];
  /** The chat's computer now, null when this account does not list it. */
  readonly source: HostScopeOption | null;
  /** The chat's computer is too old to hand a chat over. */
  readonly sourceCannotGive: boolean;
  /** The chat belongs to a team's environment, not to a person. */
  readonly teamOwned: boolean;
  readonly loading: boolean;
  readonly failed: boolean;
  readonly retry: () => void;
}

/** The chat's owner as its shared record states it, or null. */
export function ownerUserIdOf(live: TaskLive, chatId: string): string | null {
  const named = live.cloudChats.filter(
    (chat) => chat.identity.chatId === chatId,
  );
  return named.length === 1 ? named[0].identity.ownerUserId : null;
}

/**
 * Where a chat can move: the computers of its environment, which is the
 * owner's Personal, or the team's for a team's chat. The server moves a chat
 * nowhere else.
 */
export function useDestinations(
  computer: ComputerClient,
  sourceHostId: string,
  ownerUserId: string | null,
): Destinations {
  const list = useHostList(computer);
  const fleet = fleetOf(computer);
  const environments = useCell(fleet.environments);
  const rows = environments.data ?? [];
  const source =
    list.hosts.find((host) => host.hostId === sourceHostId) ?? null;
  const sourceTeam = source === null ? null : hostOptionTeamOwner(source);
  const viewerId = computer.remote?.userId ?? null;
  const environment =
    rows.find((row) =>
      ownerUserId === null && sourceTeam !== null
        ? row.ownerKind === "organization" && row.ownerId === sourceTeam.teamId
        : row.ownerKind === "organization"
          ? row.environmentId === ownerUserId
          : row.ownerId === (ownerUserId ?? viewerId),
    ) ?? null;
  const summaries = useCell(
    environment === null ? null : fleet.summaries.of(environment.environmentId),
  );
  const members = new Set(summaries.data?.map((row) => row.hostId));
  const teamId =
    environment?.ownerKind === "organization" ? environment.ownerId : null;

  function inEnvironment(host: HostScopeOption): boolean {
    if (environment === null) return false;
    const team = hostOptionTeamOwner(host);
    if (team !== null || teamId !== null) return team?.teamId === teamId;
    const own = host.sandbox?.summary?.environmentId ?? null;
    return own === null
      ? members.has(host.hostId)
      : own === environment.environmentId;
  }
  return {
    offered: pickableHostOptions(list.hosts, null).filter(
      (host) =>
        host.hostId !== sourceHostId && inEnvironment(host) && usable(host),
    ),
    source,
    // Null until a connection to it has said what it serves.
    sourceCannotGive:
      source !== null &&
      answersNow(source) &&
      getNegotiatedHostMethods(sourceHostId)?.has("chat.give") === false,
    teamOwned: teamId !== null,
    loading:
      list.status === "loading" ||
      (environments.data === null && !environments.failed) ||
      (environment !== null && summaries.data === null && !summaries.failed),
    failed:
      list.status === "failed" ||
      (environments.failed && environments.data === null) ||
      (summaries.failed && summaries.data === null),
    retry: () => {
      if (computer.remote !== null) void hostDirectory(computer).refresh();
      void environments.refresh();
      void summaries.refresh();
    },
  };
}

/** Whether a request can go there now, without waking it first. */
export function answersNow(host: HostScopeOption): boolean {
  return host.connectable && !isSleepingSandboxPick(host);
}

export function usable(host: HostScopeOption): boolean {
  return isHostOptionSelectable(host, "pin", AVAILABLE_HOST_ROW_SURFACE_STATE);
}

/**
 * A connection to that computer until `signal` ends. A sandbox that is asleep
 * is woken first.
 */
export function reach(
  computer: ComputerClient,
  host: HostScopeOption,
  signal: AbortSignal,
  onProgress: (label: string) => void,
): Promise<ComputerClient> {
  return isSleepingSandboxPick(host)
    ? wakeSandbox(computer, host.hostId, {
        signal,
        onProgress: ({ label }) => onProgress(label),
      })
    : ownerWhile(computer, host.hostId, signal);
}
