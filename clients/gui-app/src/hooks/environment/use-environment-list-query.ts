import { createContext, use, useMemo } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  EnvironmentDescriptor,
  EnvironmentDescriptorV11,
} from "@traycer/protocol/host/environment/contracts";
import {
  type EnvironmentCloud,
  EnvironmentCloudError,
  NEEDS_CONNECTION_MESSAGE,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  environmentDirectoryRows,
  readSettingsEnvironmentList,
  type SettingsEnvironment,
} from "@traycer-clients/shared/environment/environment-list";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  ENVIRONMENT_CLOUD_QUERY_SCOPE,
  beginEnvironmentCloudRead,
  useEnvironmentCloud,
} from "@/hooks/environment/use-environment-cloud";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { useAttendedPaneWhile } from "@/hooks/ui/use-window-attended";
import { compareAscending } from "@/lib/home-focus/focus-identity";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { getConditionPollEpisodeCoordinator } from "@/lib/query/condition-poll-episode-coordinator";
import {
  HOST_METHOD_POLL_TABLE,
  stampHostRpcMethod,
} from "@/lib/host-rpc-policy/host-method-policy-table";
import { describeLogErrorSummary, appLogger } from "@/lib/logger";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  type EpicShareableTeam,
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const METHOD = "environment.list";

/** Where the directory a Personal reader answers from is filed. */
export const ENVIRONMENT_DIRECTORY_QUERY_SCOPE = "authn-directory";

// Stable params identity so the key stays referentially constant across renders.
const EMPTY_PARAMS = {};

/**
 * Pause automatic mount retries after a failure so repeated mounts cannot loop
 * on a refused or unavailable endpoint. Sign-in moves, manual retry, and window
 * focus still re-read at once.
 */
const ENVIRONMENT_LIST_ERROR_RETRY_PAUSE_MS =
  HOST_METHOD_POLL_TABLE[METHOD].poll.intervalMs;

function shouldRetryEnvironmentListOnMount(query: {
  readonly state: {
    readonly status: string;
    readonly errorUpdatedAt: number;
  };
}): boolean {
  return (
    query.state.status !== "error" ||
    Date.now() - query.state.errorUpdatedAt >
      ENVIRONMENT_LIST_ERROR_RETRY_PAUSE_MS
  );
}

type Directory = readonly EnvironmentDescriptor[];
type SettingsList = { environments: SettingsEnvironment[] };
type PlacementList = {
  environments: Omit<EnvironmentDescriptorV11, "hostCount">[];
};

function requireCurrentViewer(operation: EnvironmentCloud): void {
  if (!operation.onOriginSignIn()) {
    throw new EnvironmentCloudError(
      "no_response",
      NEEDS_CONNECTION_MESSAGE.settings,
    );
  }
}

function onlyPersonal(directory: Directory): PlacementList {
  return {
    environments: directory
      .filter((row) => row.ownerKind === "user")
      .map((row) => ({
        ...row,
        kind: "personal",
        effectiveRole: "owner",
        providerHandle: null,
      })),
  };
}

function teamIdentities(teams: readonly EpicShareableTeam[]) {
  // A new or changed set of teams reads again; the same set written again does not.
  return [...teams]
    .sort((a, b) => compareAscending(a.teamId, b.teamId))
    .map((team) => [team.teamId, team.slug]);
}

export function settingsEnvironmentListKey(
  viewerId: string,
  teams: readonly EpicShareableTeam[],
) {
  return [
    ...hostQueryKeys.method<HostRpcRegistry, typeof METHOD>(
      ENVIRONMENT_CLOUD_QUERY_SCOPE,
      METHOD,
      EMPTY_PARAMS,
    ),
    viewerId,
    teamIdentities(teams),
  ];
}

/** On, and read again on every mount, also within the pause after a failure. */
type AtOnce = "at-once" | "on-mount";
type PersonalAtOnce = "personal-at-once" | "personal-on-mount";

type EnvironmentListRead =
  | boolean
  | "personal"
  | "history"
  | "while-open"
  | AtOnce
  | PersonalAtOnce;

/** A dialog can retain the readers of an inactive tab. */
export const EnvironmentListRecoveryContext = createContext(true);

function useListRecovery(enabled: EnvironmentListRead, active: boolean) {
  const waiting = enabled === "at-once" || enabled === "personal-at-once";
  const immediate =
    waiting || enabled === "on-mount" || enabled === "personal-on-mount";
  const attended = useAttendedPaneWhile(
    active &&
      (waiting || enabled === "while-open") &&
      use(EnvironmentListRecoveryContext),
  );
  const onlyDirectory =
    enabled === "personal" ||
    enabled === "personal-at-once" ||
    enabled === "personal-on-mount";
  return {
    onlyDirectory,
    recoverDirectory: attended && onlyDirectory,
    recoverList: attended && !onlyDirectory,
    mountPause: immediate
      ? {}
      : {
          retryOnMount: shouldRetryEnvironmentListOnMount,
          refetchOnMount: shouldRetryEnvironmentListOnMount,
        },
  };
}

function useErrorInterval(attended: boolean, inputHash: string | null) {
  const client = useQueryClient();
  return useMemo(
    () =>
      attended
        ? getConditionPollEpisodeCoordinator(client).afterErrorOptionsFor(
            METHOD,
            inputHash,
          )
        : { refetchInterval: false as const },
    [attended, client, inputHash],
  );
}

/**
 * Keep the authority-bearing team list separate from the directory. A Personal
 * reader needs only the admitted owner row, even on servers that still have to
 * fetch a roster for each team. Both keys participate in list invalidations.
 */
export function useEnvironmentListQuery(
  enabled: boolean | "history" | "while-open" | AtOnce,
): UseQueryResult<SettingsList, HostRpcError>;
export function useEnvironmentListQuery(
  enabled: boolean | "personal" | AtOnce | PersonalAtOnce,
): UseQueryResult<PlacementList, HostRpcError>;
export function useEnvironmentListQuery(enabled: EnvironmentListRead) {
  const client = useQueryClient();
  const auth = useHostBinding()?.auth ?? null;
  const cloud = useEnvironmentCloud();
  const viewerId = useCloudChatViewerId();
  const teams = useAuthStore((state) => state.shareableTeams);
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const active =
    enabled !== false &&
    auth !== null &&
    cloud !== null &&
    viewerId.length > 0 &&
    authorized;
  const { onlyDirectory, recoverDirectory, recoverList, mountPause } =
    useListRecovery(enabled, active);
  // The viewer and team identities partition both reads. Auth service objects
  // may be recreated without a change to the signed-in account.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps
  const directoryOptions = queryOptions<Directory, HostRpcError>({
    queryKey: [
      ...hostQueryKeys.method<HostRpcRegistry, typeof METHOD>(
        ENVIRONMENT_DIRECTORY_QUERY_SCOPE,
        METHOD,
        EMPTY_PARAMS,
      ),
      viewerId,
      teamIdentities(teams),
    ],
    meta: {
      ...stampHostRpcMethod(undefined, METHOD),
      ...signInReadMeta(viewerId, null),
    },
    queryFn: () =>
      beginEnvironmentCloudRead(cloud, METHOD, async (operation) => {
        if (auth === null) throw hostClientUnavailableError(METHOD);
        const environments = environmentDirectoryRows(
          await auth.listEnvironments(),
        );
        requireCurrentViewer(operation);
        return environments;
      }),
    ...(enabled === "history" || recoverList ? { retry: false } : {}),
    ...mountPause,
    refetchOnWindowFocus: false,
  });
  const personal = useQuery({
    ...directoryOptions,
    enabled: active && onlyDirectory,
    subscribed: onlyDirectory,
    ...useErrorInterval(recoverDirectory, null),
    select: onlyPersonal,
  });
  // A Personal reader can change the directory retry deadline while this list waits.
  const listInterval = useErrorInterval(
    recoverList,
    recoverList
      ? client.defaultQueryOptions({ queryKey: directoryOptions.queryKey })
          .queryHash
      : null,
  );
  const list = useQuery(
    // The directory uses the same viewer and team identities as the full list.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions<SettingsList, HostRpcError>({
      queryKey: settingsEnvironmentListKey(viewerId, teams),
      meta: directoryOptions.meta,
      queryFn: () =>
        beginEnvironmentCloudRead(cloud, METHOD, async (operation) => {
          const directory = await client.fetchQuery(directoryOptions);
          requireCurrentViewer(operation);
          const environments = await readSettingsEnvironmentList(
            operation,
            directory,
            teams.map((team) => ({ id: team.teamId, slug: team.slug })),
            (_environmentId, facts, error) =>
              appLogger.warn("[environment-list] row facts unread", {
                facts,
                error: describeLogErrorSummary(error),
              }),
          );
          requireCurrentViewer(operation);
          return { environments };
        }),
      enabled: active && !onlyDirectory,
      ...mountPause,
      ...listInterval,
      ...(enabled === "history"
        ? { retry: false, refetchOnMount: false, refetchOnReconnect: false }
        : {}),
      subscribed: !onlyDirectory,
      refetchOnWindowFocus: false,
    }),
  );
  return onlyDirectory ? personal : list;
}
