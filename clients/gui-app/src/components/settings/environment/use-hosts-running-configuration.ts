import { useCallback } from "react";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useQueryClient } from "@tanstack/react-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { useConfigurationHostListQuery } from "@/hooks/environment/use-configuration-host-list-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { localPickerRow } from "@/components/settings/environment/environment-picker-model";
import {
  hostsRunningConfiguration,
  type FirsthandHost,
  type HostsRunningConfiguration,
} from "@/components/settings/environment/hosts-running-configuration-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { usePersonalComputers } from "@/components/settings/personal/use-personal-computers";
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
} from "@/components/settings/host-scope/use-host-scope";

const PERSONAL_TARGET = { kind: "personal" } as const;

function firsthandHost(host: HostScopeOption): FirsthandHost {
  return {
    hostId: host.hostId,
    name: host.name,
    isLocalMachine: host.isLocalMachine,
    sandbox: host.sandbox !== null,
  };
}

/**
 * THE hosts running a configuration: its host list, the app's own read of
 * authn (`environment.host.list`) on the viewer's session. Presence never decides membership: a
 * computer with remote access off reports only when its revision moves, so
 * the cloud calls it offline minutes later while it still runs the
 * configuration. For Personal, a host with a Local row is left out, by its
 * own status, by what it last reported, or because it never reported; this
 * computer is named only once its own status has answered; and a computer
 * that runs Personal by its own status is added when the list does not name
 * it (`hostsRunningConfiguration`).
 *
 * Every surface that names or counts these hosts reads this: Personal's
 * dropdown row, Getting started, the move sheet's reach line.
 *
 * `enabled` is the caller's own: a Local row's save reaches only this
 * computer and never reads `hosts`, so it passes `false` rather than firing
 * the polled `environment.host.list` read for a result it discards.
 */
export function useHostsRunningConfiguration(
  target:
    | { readonly kind: "personal" }
    | { readonly kind: "team"; readonly environmentId: string },
  enabled: boolean,
): HostsRunningConfiguration {
  return useHostsRunningConfigurationRead(target, enabled).membership;
}

/** A configuration's members, with the host list read they come from. */
export interface HostsRunningConfigurationRead {
  readonly membership: HostsRunningConfiguration;
  /**
   * The host list's query entry (its `queryHash`), or `null` while no
   * environment is known to read. A reader that must act only on an answer
   * given after it asked watches this entry's successes.
   */
  readonly listEntryHash: string | null;
  /**
   * `listEntryHash` while the list can be read: the entry counts its refusals
   * on that one entry, and starts over when it changes.
   */
  readonly refusalIdentity: string | null;
  /** Authority refusals the read has recorded; the entry ends a wait on a new one. */
  readonly refusalCount: number;
}

/** {@link useHostsRunningConfiguration}, with the read behind it. */
export function useHostsRunningConfigurationRead(
  target:
    | { readonly kind: "personal" }
    | { readonly kind: "team"; readonly environmentId: string },
  enabled: boolean,
): HostsRunningConfigurationRead {
  const personalTarget = target.kind === "personal";
  const personal = usePersonalEnvironment(personalTarget);
  const environmentId =
    target.kind === "team" ? target.environmentId : personal.environmentId;
  const viewerId = useCloudChatViewerId();
  const queryClient = useQueryClient();
  const list = useConfigurationHostListQuery({
    environmentId: environmentId ?? "",
    enabled: enabled && environmentId !== null,
    poll: true,
  });
  const scope = useHostScopeFor(WINDOW_HOST_SELECTION);
  const computers = usePersonalComputers(personalTarget);
  const { refetch } = list;
  const retryPersonal = personal.retry;
  const retry = useCallback(() => {
    if (environmentId === null) {
      if (personalTarget) retryPersonal();
      return;
    }
    void refetch();
  }, [environmentId, personalTarget, retryPersonal, refetch]);
  const localHostIds = new Set(
    computers.computers
      .filter(
        (host) =>
          localPickerRow(
            host,
            computers.statuses.get(host.hostId) ?? null,
            computers.versions.get(host.hostId) ?? null,
          ) !== null,
      )
      .map((host) => host.hostId),
  );
  // This computer is named only once its own status has answered: until then
  // it may still hold a Local row.
  const unreadHostIds = new Set(
    computers.computers
      .filter(
        (host) =>
          host.isLocalMachine &&
          (computers.statuses.get(host.hostId) ?? null) === null,
      )
      .map((host) => host.hostId),
  );
  const data = environmentReadData(list);
  const model = hostsRunningConfiguration({
    rows: data?.hosts ?? [],
    hidden: data?.hidden ?? [],
    personal: personalTarget,
    localHostIds,
    unreadHostIds,
    runningByStatus: computers.participants.map(firsthandHost),
    firsthand: scope.hosts.map(firsthandHost),
  });
  let state: HostsRunningConfiguration["state"] = "loading";
  if (data !== undefined) state = "ready";
  else if (
    list.isError ||
    (personalTarget && personal.resolved && environmentId === null)
  )
    state = "failed";
  // Hashed by the client, as the cache files it: the app replaces
  // TanStack's `queryKeyHashFn`.
  const listEntryHash =
    environmentId === null
      ? null
      : queryClient.defaultQueryOptions({
          queryKey: environmentCloudQuery(
            "environment.host.list",
            { environmentId },
            viewerId,
            [],
          ).queryKey,
        }).queryHash;
  return {
    membership: {
      hosts: model.hosts,
      thisComputerUnread: unreadHostIds.size > 0,
      hiddenRunning: model.hiddenRunning,
      collisions: model.collisions,
      state,
      readFailed: list.isError && !list.isFetching,
      retry,
    },
    listEntryHash,
    ...listRefusals(list, listEntryHash),
  };
}

/**
 * Only a read the query can make answers: with its cloud gate closed, a
 * cached refusal is not a new one.
 */
function listRefusals(
  list: {
    readonly isEnabled: boolean;
    readonly error: HostRpcError | null;
    readonly errorUpdateCount: number;
  },
  listEntryHash: string | null,
): Pick<HostsRunningConfigurationRead, "refusalIdentity" | "refusalCount"> {
  if (!list.isEnabled) return { refusalIdentity: null, refusalCount: 0 };
  const refused =
    list.error !== null &&
    environmentReadData({ data: true, error: list.error }) === undefined;
  return {
    refusalIdentity: listEntryHash,
    refusalCount: refused ? list.errorUpdateCount : 0,
  };
}

/**
 * The computers and sandboxes running Personal
 * ({@link useHostsRunningConfiguration}).
 */
export function useHostsRunningPersonal(
  enabled: boolean,
): HostsRunningConfiguration {
  return useHostsRunningConfiguration(PERSONAL_TARGET, enabled);
}
