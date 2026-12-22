import { useCallback, useMemo } from "react";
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
import { compareAscending } from "@/lib/home-focus/focus-identity";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { stampHostRpcMethod } from "@/lib/host-rpc-policy/host-method-policy-table";
import { describeLogErrorSummary, appLogger } from "@/lib/logger";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  type EpicShareableTeam,
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const METHOD = "environment.list";

// Stable params identity so the key stays referentially constant across renders.
const EMPTY_PARAMS = {};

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

/**
 * Keep the authority-bearing team list separate from the directory. A Personal
 * reader needs only the admitted owner row, even on servers that still have to
 * fetch a roster for each team. Both keys participate in list invalidations.
 */
export function useEnvironmentListQuery(
  enabled: boolean | "history",
): UseQueryResult<SettingsList, HostRpcError>;
export function useEnvironmentListQuery(
  enabled: boolean | "personal",
): UseQueryResult<PlacementList, HostRpcError>;
export function useEnvironmentListQuery(
  enabled: boolean | "personal" | "history",
) {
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
  const history = enabled === "history";
  // Everything below keeps its identity while its inputs keep theirs: a read
  // whose options changed wakes every subscriber of the query cache, and this
  // hook is mounted many times over.
  const directoryKey = useMemo(
    () => [
      ...hostQueryKeys.method<HostRpcRegistry, typeof METHOD>(
        "authn-directory",
        METHOD,
        EMPTY_PARAMS,
      ),
      viewerId,
      teamIdentities(teams),
    ],
    [viewerId, teams],
  );
  const listKey = useMemo(
    () => settingsEnvironmentListKey(viewerId, teams),
    [viewerId, teams],
  );
  const meta = useMemo(
    () => ({
      ...stampHostRpcMethod(undefined, METHOD),
      ...signInReadMeta(viewerId, null),
    }),
    [viewerId],
  );
  const readDirectory = useCallback(
    () =>
      beginEnvironmentCloudRead(cloud, METHOD, async (operation) => {
        if (auth === null) throw hostClientUnavailableError(METHOD);
        const environments = environmentDirectoryRows(
          await auth.listEnvironments(),
        );
        requireCurrentViewer(operation);
        return environments;
      }),
    [auth, cloud],
  );
  const directoryOptions = useMemo(
    () =>
      // The viewer and team identities partition both reads. Auth service
      // objects may be recreated without a change to the signed-in account.
      // eslint-disable-next-line @tanstack/query/exhaustive-deps
      queryOptions<Directory, HostRpcError>({
        queryKey: directoryKey,
        meta,
        queryFn: readDirectory,
        ...(history ? { retry: false } : {}),
        refetchOnWindowFocus: false,
      }),
    [directoryKey, meta, readDirectory, history],
  );
  const readList = useCallback(
    () =>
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
    [client, cloud, directoryOptions, teams],
  );
  // Disabled queries can still rerender their observers. Subscribe only to
  // the requested view, keeping false as a passive reader of the full list.
  const personal = useQuery({
    ...directoryOptions,
    enabled: active && enabled === "personal",
    subscribed: enabled === "personal",
    select: onlyPersonal,
  });
  const list = useQuery(
    // The directory uses the same viewer and team identities as the full list.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions<SettingsList, HostRpcError>({
      queryKey: listKey,
      meta,
      queryFn: readList,
      enabled: active && (enabled === true || history),
      ...(history
        ? { retry: false, refetchOnMount: false, refetchOnReconnect: false }
        : {}),
      subscribed: enabled !== "personal",
      refetchOnWindowFocus: false,
    }),
  );
  return enabled === "personal" ? personal : list;
}
