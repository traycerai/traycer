import { useCallback } from "react";
import type { EnvironmentHostSummaries } from "@traycer-clients/shared/environment/configuration-hosts";
import { environmentStatusQueryOptions } from "@/hooks/environment/use-registered-host-environment-statuses";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  hostListKeyIdentity,
  unsettledHosts,
  useUnsettledHosts,
} from "@/hooks/environment/environment-host-list-key";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { useConfigurationHostListQuery } from "@/hooks/environment/use-configuration-host-list-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  hostRunsPersonal,
  localPickerRow,
} from "@/components/settings/environment/environment-picker-model";
import {
  hostsRunningConfiguration,
  keepsPersonalLocalRow,
  type FirsthandHost,
  type HostsRunningConfiguration,
} from "@/components/settings/environment/hosts-running-configuration-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  usePersonalComputers,
  type PersonalComputers,
} from "@/components/settings/personal/use-personal-computers";
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
} from "@/components/settings/host-scope/use-host-scope";

const PERSONAL_TARGET = { kind: "personal" } as const;

export interface LiveConfigurationMembership extends HostsRunningConfiguration {
  /** Personal lists this computer, but its first status still gates membership. */
  readonly unreadListedHostId: string | null;
  readonly isMemberAtDispatch: (hostId: string) => boolean;
  /**
   * `hostId` is `unreadListedHostId`, the list still names it, and its status
   * read stands failed: nothing has answered since this render.
   */
  readonly isUnreachableListedAtDispatch: (hostId: string) => boolean;
}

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
 * authn (`environment.host.list`) on the viewer's session. Presence never
 * decides membership: a computer the cloud calls offline still runs the
 * configuration. For Personal, a host with a Local row is left out, by its
 * own status, by what it last reported, or because it never reported; this
 * computer is named only once its own status has answered, or has no route
 * to answer on (`awaitsOwnStatus`); and a computer that runs Personal by its
 * own status is added when the list does not name it
 * (`hostsRunningConfiguration`).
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
): LiveConfigurationMembership {
  return useHostsRunningConfigurationRead(target, enabled).membership;
}

function hostListChanges(client: QueryClient, hash: string | null) {
  return unsettledHosts(
    hash === null ? undefined : client.getQueryCache().get(hash),
  );
}

function pendingArrival(
  changes: ReadonlyMap<string, "leaving" | "arriving"> | undefined,
  state: HostsRunningConfiguration["state"],
) {
  return changes &&
    state === "ready" &&
    [...changes.values()].includes("arriving")
    ? "loading"
    : state;
}

function visibleList(
  data: EnvironmentHostSummaries | undefined,
  changes: ReadonlyMap<string, "leaving" | "arriving"> | undefined,
  scope: readonly HostScopeOption[],
) {
  if (!data || !changes) return data;
  const hosts = data.hosts.filter(
    ({ hostId }) =>
      changes.get(hostId) !== "leaving" ||
      scope.some(
        (host) => host.hostId === hostId && host.movingFrom !== undefined,
      ),
  );
  return { ...data, hosts };
}

/** A configuration's members, with the host list read they come from. */
export interface HostsRunningConfigurationRead {
  readonly membership: LiveConfigurationMembership;
  /** The directory alone, before adding computers known only by status. */
  readonly listed: EnvironmentHostSummaries | undefined;
  /**
   * The host list's query entry (its `queryHash`), or `null` while no
   * environment is known to read. A reader that must act only on an answer
   * given after it asked watches this entry's successes.
   */
  readonly listEntryHash: string | null;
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
      .filter((host) =>
        awaitsOwnStatus(
          host,
          (computers.statuses.get(host.hostId) ?? null) !== null,
        ),
      )
      .map((host) => host.hostId),
  );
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
            hostListKeyIdentity("left-out"),
          ).queryKey,
        }).queryHash;
  const changes = useUnsettledHosts(queryClient, listEntryHash);
  const data = visibleList(environmentReadData(list), changes, scope.hosts);

  const unreadListedHostId = unreadPersonalListedHostId({
    personal: personalTarget,
    data,
    unreadHostIds,
    localHostIds,
  });
  const runningByStatus = computers.participants.map(firsthandHost);
  const firsthand = scope.hosts.map(firsthandHost);
  const modelForRows = (rows: EnvironmentHostSummaries["hosts"]) =>
    hostsRunningConfiguration({
      rows,
      personal: personalTarget,
      localHostIds,
      unreadHostIds,
      runningByStatus,
      firsthand,
    });
  const model = modelForRows(data?.hosts ?? []);
  let state: HostsRunningConfiguration["state"] = "loading";
  // A Personal the account has never used is an answered, empty list.
  if (data !== undefined || (personalTarget && personal.absent))
    state = "ready";
  else if (
    list.isError ||
    (personalTarget && personal.resolved && environmentId === null)
  )
    state = "failed";
  // A click can precede React's notification of a cache write. Keep the
  // rendered membership only while its evidence for this row still holds.
  const isMemberAtDispatch = (hostId: string): boolean => {
    if (hostListChanges(queryClient, listEntryHash)?.has(hostId)) return false;
    if (!model.hosts.some((host) => host.hostId === hostId)) return false;
    const latest =
      listEntryHash === null
        ? undefined
        : queryClient
            .getQueryCache()
            .get<EnvironmentHostSummaries, HostRpcError>(listEntryHash)?.state;
    if (
      latest !== undefined &&
      environmentReadData({ data: true, error: latest.error }) === undefined
    )
      return false;
    const liveData =
      latest === undefined ? undefined : environmentReadData(latest);
    if (data !== undefined && liveData === undefined) return false;
    if (
      liveData !== undefined &&
      !modelForRows(liveData.hosts).hosts.some((host) => host.hostId === hostId)
    )
      return false;
    return personalComputerStillIncluded(computers, hostId, queryClient);
  };
  const isUnreachableListedAtDispatch = (hostId: string): boolean => {
    if (hostId !== unreadListedHostId || listEntryHash === null) return false;
    if (hostListChanges(queryClient, listEntryHash)?.has(hostId)) return false;
    const latest = queryClient
      .getQueryCache()
      .get<EnvironmentHostSummaries, HostRpcError>(listEntryHash)?.state;
    const listed = unreadPersonalListedHostId({
      personal: personalTarget,
      data: latest === undefined ? undefined : environmentReadData(latest),
      unreadHostIds,
      localHostIds,
    });
    return listed === hostId && statusReadStandsFailed(queryClient, hostId);
  };
  return {
    membership: {
      hosts: model.hosts,
      isMemberAtDispatch,
      isUnreachableListedAtDispatch,
      unreadListedHostId,
      thisComputerUnread: unreadHostIds.size > 0,
      state: pendingArrival(changes, state),
      readFailed: list.isError && !list.isFetching,
      retry,
    },
    listed: data,
    listEntryHash,
  };
}

/**
 * This computer's own status is still to come. With no route to its host
 * there is nothing to ask, so it is not waited for: the list decides, as it
 * does for every other computer that is away. A read that failed is still
 * waited for, since the page offers to try it again.
 */
function awaitsOwnStatus(host: HostScopeOption, answered: boolean): boolean {
  return host.isLocalMachine && !answered && host.connectable;
}

/**
 * `hostId`'s status has never answered and its read failed. Try again returns
 * such an entry to pending, where the error it recorded still stands until
 * that retry answers. A refetch that fails after an answer keeps the answer,
 * which decides instead.
 */
export function statusReadStandsFailed(
  client: QueryClient,
  hostId: string,
): boolean {
  const state = client.getQueryState(
    environmentStatusQueryOptions(null, hostId, false).queryKey,
  );
  return (
    state !== undefined &&
    state.data === undefined &&
    (state.status === "error" ||
      (state.status === "pending" && state.errorUpdateCount > 0))
  );
}

/** Personal lists this computer while its first status still gates membership. */
function unreadPersonalListedHostId(input: {
  readonly personal: boolean;
  readonly data: EnvironmentHostSummaries | undefined;
  readonly unreadHostIds: ReadonlySet<string>;
  readonly localHostIds: ReadonlySet<string>;
}): string | null {
  if (
    !input.personal ||
    input.unreadHostIds.size === 0 ||
    input.data === undefined
  )
    return null;
  return (
    input.data.hosts.find(
      (row) =>
        input.unreadHostIds.has(row.hostId) &&
        !input.localHostIds.has(row.hostId) &&
        !keepsPersonalLocalRow(row),
    )?.hostId ?? null
  );
}

/** Personal may have included a computer on the strength of its own status. */
function personalComputerStillIncluded(
  computers: PersonalComputers,
  hostId: string,
  client: QueryClient,
): boolean {
  const host = computers.computers.find((entry) => entry.hostId === hostId);
  if (host === undefined) return true;
  const key = environmentStatusQueryOptions(null, hostId, false).queryKey;
  const status = client.getQueryData(key) ?? null;
  const version = readNegotiatedMethodVersion(hostId, "environment.status");
  if (
    awaitsOwnStatus(host, status !== null) ||
    localPickerRow(host, status, version) !== null
  )
    return false;
  return (
    !computers.participants.some((entry) => entry.hostId === hostId) ||
    hostRunsPersonal(host, status, version)
  );
}

/**
 * The computers and sandboxes running Personal
 * ({@link useHostsRunningConfiguration}).
 */
export function useHostsRunningPersonal(
  enabled: boolean,
): LiveConfigurationMembership {
  return useHostsRunningConfiguration(PERSONAL_TARGET, enabled);
}
