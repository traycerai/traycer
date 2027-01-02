import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { subscribeLiveChatSessions } from "@/hooks/epic/use-epic-activity-status";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentHostSummary } from "@traycer-clients/shared/environment/configuration-hosts";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  useCloudChatList,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import {
  environmentIdOfRead,
  hostListKeyIdentity,
} from "@/hooks/environment/environment-host-list-key";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import {
  useEnvironmentHostLists,
  type EnvironmentHostLists,
} from "@/hooks/environment/use-environment-host-lists-query";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  type EnvironmentMembersListMember,
  useEnvironmentMembersList,
} from "@/hooks/environment/use-environment-members-list";
import {
  hostEnvironmentBindingQueryKey,
  useHostEnvironmentBindings,
} from "@/hooks/environment/use-host-environment-bindings-query";
import {
  useEpicCollaboratorsQuery,
  type EpicCollaboratorsView,
} from "@/hooks/epics/use-epic-collaborators-query";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useHostLeases } from "@/hooks/host/use-host-lease";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import {
  useTaskMoveSourceComputers,
  useTaskMoveTargetComputers,
} from "@/hooks/task-move/use-task-move-computers";
import { useTaskMoveDestinationSetup } from "@/hooks/task-move/use-task-move-destination-setup";
import { displayPersonName } from "@/lib/identity/person-name";
import { chatDisplayTitle } from "@/lib/display-title";
import { useRegisteredEpicAgentActivityTiers } from "@/lib/epic-selectors";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { guiHarnessIdToProviderId } from "@/lib/provider-ordering";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  namesOf,
  personalMovePlace,
  type MovePlaceLabel,
  type MoveChat,
  type MoveDirection,
  type MoveInputs,
  type SourceComputer,
} from "@/lib/task-move/task-move-overview";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type { TaskMoveDialogTarget } from "@/stores/task-move/task-move-dialog-store";

const EMPTY_HOSTS: never[] = [];
const NO_CHATS: never[] = [];
const NO_LABELS: ReadonlyMap<string, string> = new Map();
const NO_ENVIRONMENTS: never[] = [];

function reachableHostIdsOf(
  directory: ReadonlyArray<{ readonly hostId: string }>,
  sourceTeamHosts: ReadonlyArray<{
    readonly hostId: string;
    readonly reachable: boolean;
  }>,
): ReadonlySet<string> {
  return new Set([
    ...directory.map((entry) => entry.hostId),
    ...sourceTeamHosts
      .filter((host) => host.reachable)
      .map((host) => host.hostId),
  ]);
}

function activeTurnIdsOf(
  tiers: ReadonlyMap<string, string>,
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const [chatId, tier] of tiers) {
    if (tier === "turn") ids.add(chatId);
  }
  return ids;
}

function computeSourceLabels(input: {
  readonly known: boolean;
  readonly teamHosts: ReadonlyArray<{ readonly hostId: string }> | null;
  readonly chats: ReadonlyArray<CloudChatSummary>;
  readonly directory: readonly HostDirectoryEntry[];
  readonly direction: MoveInputs["direction"];
  readonly viewerUserId: string;
  readonly environmentId: string;
  readonly sourceTeamHosts: ReadonlyArray<EnvironmentHostSummary>;
}): ReadonlyMap<string, string> | null {
  if (input.teamHosts === null || !input.known) return null;
  return sourceLabelsOf({
    chats: input.chats,
    directory: input.directory,
    direction: input.direction,
    destinationOwnerId:
      input.direction === "team-to-person"
        ? input.viewerUserId
        : input.environmentId,
    sourceTeamHosts: input.sourceTeamHosts,
  });
}

function destinationName(
  target: TaskMoveDialogTarget,
  teamId: string | null,
): string {
  const name = displayPersonName(target.teamName);
  return name && name !== target.environmentId && name !== teamId
    ? name
    : "the team";
}

// Other surfaces can leave a still-fresh cache entry. Open the review with
// this dialog's own answers, joining any read already started on mount.
function useAwaitingMoveRead(read: UseQueryResult<unknown, unknown>): boolean {
  const waiting = read.isEnabled && !read.isFetchedAfterMount;
  const { refetch, isFetching } = read;
  useEffect(() => {
    if (waiting && !isFetching) void refetch({ cancelRefetch: false });
  }, [waiting, isFetching, refetch]);
  return waiting;
}

function completedRead(read: UseQueryResult<unknown, unknown>): boolean {
  return read.isSuccess && !read.isFetching && !read.isPaused;
}

interface MovePermissions {
  readonly sourceAdmin: boolean;
  readonly sourceCanEdit: boolean;
  readonly targetAdmin: boolean;
  readonly targetEditor: boolean;
  readonly sourceEditorNames: ReadonlyArray<string>;
  readonly sourceAdminNames: ReadonlyArray<string>;
  readonly targetAdminNames: ReadonlyArray<string>;
  readonly planHandle: string | null;
}

function useMoveInventory(taskId: string, enabled: boolean) {
  const chatList = useCloudChatList({
    client: useHostClient(),
    taskId,
    enabled,
  });
  const awaitingChats = useAwaitingMoveRead(chatList);
  const directory = useHostDirectoryList();
  return {
    directory: directory.isError
      ? EMPTY_HOSTS
      : (directory.data ?? EMPTY_HOSTS),
    listedChats:
      chatList.isError || awaitingChats
        ? NO_CHATS
        : (chatList.data?.chats ?? NO_CHATS),
    waiting:
      awaitingChats || chatList.data === undefined || directory.isPending,
    failed: directory.isError || chatList.isError,
    refresh: async () => {
      const [computers, chats] = await Promise.all([
        directory.refetch(),
        chatList.refetch(),
      ]);
      return completedRead(computers) && completedRead(chats);
    },
  };
}

/**
 * Everything the single-screen move review reads before preview: task chats,
 * source computer facts (local Git warnings & proven per-chat secrets/MCPs),
 * destination computers, destination secrets/connectors, active turns/shells,
 * and collaborator display names.
 */
export interface TaskMoveReads extends MovePermissions {
  readonly inputs: MoveInputs;
  readonly source: MovePlaceLabel | null;
  readonly loading: boolean;
  readonly recheckingSources: boolean;
  readonly failed: boolean;
  readonly outsideOwner: boolean;
  readonly refreshSources: () => void;
  readonly refreshDestinationSetup: () => Promise<boolean>;
  readonly localNotInPersonal: boolean;
  readonly removedHostIds: ReadonlySet<string>;
}

export function useTaskMoveReads(
  target: TaskMoveDialogTarget,
  destination: boolean | "request",
): TaskMoveReads {
  const toPerson = destination !== false;
  const hasDestination = destination !== "request";
  const enabled = target.environmentId.length > 0;
  const inventory = useMoveInventory(target.taskId, enabled);
  const { directory, listedChats } = inventory;
  const viewerUserId = useCloudChatViewerId();
  const owner = useTaskMoveOwner(target, toPerson, viewerUserId, enabled);
  const { direction, names, teamHosts, sourceTeamHosts } = owner;
  const queryClient = useQueryClient();
  const chats = useMemo(
    () => moveChatsOf(listedChats, target.taskId),
    [listedChats, target.taskId],
  );
  const sourceLabels = computeSourceLabels({
    known: owner.known,
    teamHosts,
    chats: listedChats,
    directory,
    direction,
    viewerUserId,
    environmentId: target.environmentId,
    sourceTeamHosts,
  });
  const askedHostIds = askedHostIdsOf(
    sourceLabels ?? NO_LABELS,
    direction,
    reachableHostIdsOf(directory, sourceTeamHosts),
  );
  const asked = useTaskMoveSourceComputers(target.taskId, askedHostIds);
  const sources = withUnreached(
    asked.sources,
    sourceLabels ?? NO_LABELS,
    askedHostIds,
    sourceTeamHosts,
  );
  const targets = useTaskMoveTargetComputers(
    hasDestination ? (teamHosts ?? EMPTY_HOSTS) : EMPTY_HOSTS,
  );
  const local = useComputersNotInPersonal(
    enabled &&
      hasDestination &&
      direction === "team-to-person" &&
      targets.length === 0,
    directory,
    viewerUserId,
  );
  const destinationSetup = useTaskMoveDestinationSetup({
    environmentId: enabled ? target.environmentId : null,
    destinationKind: toPerson ? "personal" : "team",
    enabled: enabled && hasDestination,
  });
  const activityTiers = useRegisteredEpicAgentActivityTiers(target.taskId);
  const activeTurnChatIds = useMemo(
    () => activeTurnIdsOf(activityTiers),
    [activityTiers],
  );
  const runningShellChatIds = useRunningManagedShellChatIds(target.taskId);

  const inputs: MoveInputs = {
    direction,
    teamName: destinationName(target, owner.targetTeamId),
    environmentId: target.environmentId,
    chats,
    sources,
    targets,
    viewerUserId,
    preview: null,
    collaborators: owner.collaborators,
    targetTeamId: owner.targetTeamId,
    targetMemberCount: owner.targetMemberCount,
    sourceEnvironmentId: owner.sourceEnvironmentId,
    names,
    notInPersonal: local.labels,
    activeTurnChatIds,
    runningShellChatIds,
    destinationAccess: destinationSetup.access,
    destinationSecrets: destinationSetup.secrets,
    secretsReachComputers: destinationSetup.secretsReachComputers,
    destinationConnectors: destinationSetup.connectors,
  };
  const waiting = [
    inventory.waiting,
    sourceLabels === null,
    !local.answered,
  ].some(Boolean);
  const [checking, setChecking] = useState(false);
  const failed = owner.failed || inventory.failed;
  const hostIds = new Set(sourceTeamHosts.map((host) => host.hostId));
  const removedHostIds = new Set(
    chats
      .filter(
        (chat) =>
          owner.known &&
          chat.ownerUserId === owner.sourceEnvironmentId &&
          !hostIds.has(chat.hostId),
      )
      .map((chat) => chat.hostId),
  );
  return {
    inputs,
    source: owner.source,
    failed,
    outsideOwner: owner.outsideOwner && !inventory.failed,
    loading: !failed && (waiting || stillAskingSources(sources)),
    recheckingSources: checking || asked.isRefetching,
    refreshSources: () => {
      setChecking(true);
      void Promise.allSettled([
        inventory.refresh(),
        owner.refresh(),
        queryClient.invalidateQueries({
          queryKey: taskMoveQueryKeys.sourceFactsAll(),
        }),
      ]).then(() => setChecking(false));
    },
    ...owner.permissions,
    localNotInPersonal: local.localFirst,
    removedHostIds,
    refreshDestinationSetup: async () => {
      const [inventoryRead, ownerRead] = await Promise.all([
        inventory.refresh(),
        owner.refresh(),
        destinationSetup.refresh(),
        local.refresh(),
        ...targets.map((host) =>
          queryClient.invalidateQueries({
            queryKey: taskMoveQueryKeys.targetAccounts(
              viewerUserId,
              host.hostId,
            ),
          }),
        ),
      ]);
      return inventoryRead && ownerRead;
    },
  };
}

function hasManagedShell(state: ChatSessionState): boolean {
  return state.managedCommands.some(
    (command) =>
      command.status.state === "running" ||
      command.starting === true ||
      command.stopPending === true,
  );
}

function useRunningManagedShellChatIds(taskId: string): ReadonlySet<string> {
  const subscribe = useCallback(
    (onChange: () => void) =>
      subscribeLiveChatSessions(taskId, "all", hasManagedShell, onChange),
    [taskId],
  );
  const ids = useSyncExternalStore(subscribe, () =>
    getChatSessionRegistry()
      .listHandles()
      .filter(
        (handle) =>
          handle.epicId === taskId && hasManagedShell(handle.store.getState()),
      )
      .map((handle) => handle.chatId)
      .join("\n"),
  );
  return useMemo(() => new Set(ids === "" ? [] : ids.split("\n")), [ids]);
}

function useComputersNotInPersonal(
  asked: boolean,
  directory: ReadonlyArray<HostDirectoryEntry>,
  viewerUserId: string,
): {
  readonly labels: ReadonlyArray<string>;
  readonly localFirst: boolean;
  readonly answered: boolean;
  readonly refresh: () => Promise<void>;
} {
  const queryClient = useQueryClient();
  const localHostId = useReactiveLocalHostId();
  const leases = useHostLeases();
  const on = new Set(
    leases
      .filter(
        (lease) => lease.status === "ready" || lease.status === "degraded",
      )
      .map((lease) => lease.hostId),
  );
  const computers = asked
    ? directory.filter((entry) => entry.kind !== "pool" && on.has(entry.hostId))
    : [];
  const bindings = useHostEnvironmentBindings(
    computers.map((entry) => entry.hostId),
    asked,
  );
  const ownSettings = new Set(bindings.ownSettingsHostIds);
  const failed = new Set(bindings.failedHostIds);
  const named = computers.flatMap((entry) => {
    const label = displayPersonName(entry.label);
    if (!ownSettings.has(entry.hostId) || !label || label === entry.hostId)
      return [];
    return [{ hostId: entry.hostId, label }];
  });
  const index = named.findIndex((entry) => entry.hostId === localHostId);
  if (index > 0) named.unshift(...named.splice(index, 1));
  return {
    localFirst: index >= 0,
    labels: named.map((entry) => entry.label),
    refresh: async () => {
      // Retry redials failed computers. Join those reads and also recheck
      // computers whose previous placement succeeded.
      bindings.retryFailed();
      await Promise.all(
        computers.map(async ({ hostId }) => {
          await queryClient.invalidateQueries(
            {
              queryKey: hostQueryKeys.method<
                HostRpcRegistry,
                "environment.status"
              >(hostId, "environment.status", {}),
              exact: true,
            },
            { cancelRefetch: false },
          );
          await queryClient.invalidateQueries(
            {
              queryKey: hostEnvironmentBindingQueryKey(hostId, viewerUserId),
              exact: true,
            },
            { cancelRefetch: false },
          );
        }),
      );
    },
    answered: computers.every(
      (entry) =>
        ownSettings.has(entry.hostId) ||
        failed.has(entry.hostId) ||
        bindings.byHostId.has(entry.hostId),
    ),
  };
}

function resolveOwnerHostState(input: {
  readonly targetEnvironmentId: string;
  readonly sourceEnvironmentId: string | null;
  readonly readSinceOpen: ReadonlySet<string>;
  readonly hostLists: EnvironmentHostLists;
  readonly ownerReady: boolean;
  readonly ownerError: boolean;
  readonly outsideOwner: boolean;
  readonly source: {
    readonly hosts: ReadonlyArray<EnvironmentHostSummary>;
    readonly known: boolean;
    readonly failed: boolean;
  };
}): {
  readonly teamHosts: ReadonlyArray<EnvironmentHostSummary> | null;
  readonly known: boolean;
  readonly failed: boolean;
} {
  const targetRead = input.readSinceOpen.has(input.targetEnvironmentId);
  const sourceRead =
    input.sourceEnvironmentId === null ||
    input.readSinceOpen.has(input.sourceEnvironmentId);
  const failed =
    input.ownerError ||
    input.outsideOwner ||
    input.source.failed ||
    (targetRead &&
      input.hostLists.failedEnvironmentIds.has(input.targetEnvironmentId));
  const teamHosts =
    !failed && targetRead && sourceRead
      ? (input.hostLists.hostsByEnvironmentId.get(input.targetEnvironmentId) ??
        null)
      : null;
  return {
    teamHosts,
    known: input.ownerReady && input.source.known && teamHosts !== null,
    failed,
  };
}

function owningTeam(collaborators: EpicCollaboratorsView | undefined) {
  const team = collaborators?.ownerTeam;
  return team?.role === "owner" ? team : null;
}

function sourcePlace(input: {
  readonly collaborators: EpicCollaboratorsView | undefined;
  readonly failed: boolean;
  readonly sourceEnvironmentId: string | null;
  readonly viewerId: string;
  readonly names: ReadonlyMap<string, string>;
}): MovePlaceLabel | null {
  const { collaborators, sourceEnvironmentId, viewerId, names } = input;
  if (!collaborators) return input.failed ? null : { kind: "loading" };
  const team = owningTeam(collaborators);
  if (team) {
    // Older collaborators replies can put the team id in the name field.
    const fallback =
      sourceEnvironmentId === null ? null : names.get(sourceEnvironmentId);
    for (const candidate of [team.teamName, fallback]) {
      const name = displayPersonName(candidate);
      if (name && name !== team.teamId && name !== sourceEnvironmentId)
        return { kind: "team", name };
    }
    return null;
  }
  const person = collaborators.directUsers.find((row) => row.role === "owner");
  return person?.userId
    ? personalMovePlace(person.userId, viewerId, names)
    : null;
}

function memberToAsk(member: EnvironmentMembersListMember, viewerId: string) {
  if (member.userId === viewerId) return null;
  const name = displayPersonName(member.displayName);
  return name === member.userId || name === member.email?.trim() ? null : name;
}

function useMoveMemberNames(environmentId: string | null, viewerId: string) {
  const list = useEnvironmentMembersList(environmentId, environmentId !== null);
  const admins: string[] = [];
  const editors: string[] = [];
  if (environmentId === null || list.isError || list.isPending)
    return { admins, editors, count: null };
  const members = new Set<string>();
  for (const member of list.members) {
    if (member.inviteState !== "accepted") continue;
    members.add(member.userId);
    const name = memberToAsk(member, viewerId);
    if (!name) continue;
    if (member.effectiveRole === "admin") admins.push(name);
    if (member.effectiveRole === "editor") editors.push(name);
  }
  return { admins, editors, count: members.size };
}

function useMovePermissions(
  environments: Environments,
  sourceId: string | null,
  destinationId: string | null,
  viewerId: string,
) {
  const destination = environments.find(
    (row) => row.environmentId === destinationId && row.kind === "team",
  );
  const sourceRole = environments.find(
    (row) => row.environmentId === sourceId,
  )?.effectiveRole;
  const { admins: sourceAdminNames, editors: sourceEditorNames } =
    useMoveMemberNames(sourceId, viewerId);
  const { admins: targetAdminNames, count: targetMemberCount } =
    useMoveMemberNames(destination?.environmentId ?? null, viewerId);
  const targetAdmin = destination?.effectiveRole === "admin";
  return {
    targetTeamId: destination?.ownerId ?? null,
    targetMemberCount,
    permissions: {
      sourceAdmin: sourceRole === "admin",
      sourceCanEdit: sourceRole === "admin" || sourceRole === "editor",
      targetAdmin,
      targetEditor: destination?.effectiveRole === "editor",
      sourceAdminNames,
      sourceEditorNames,
      targetAdminNames,
      planHandle: targetAdmin ? destination.providerHandle : null,
    },
  };
}

function useMoveOwnership(taskId: string, enabled: boolean, toPerson: boolean) {
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const collaborators = useEpicCollaboratorsQuery(taskId, {
    client: useHostClient(),
    enabled: enabled && cloudAuthorized,
    poll: false,
    staleTime: 0,
  });
  const environmentQuery = useEnvironmentListQuery(enabled && "on-mount");
  const awaitingRoles = useAwaitingMoveRead(environmentQuery);
  const awaitingGrants = useAwaitingMoveRead(collaborators.query);
  const environmentList =
    environmentQuery.isError || awaitingRoles
      ? undefined
      : environmentQuery.data;
  const grants =
    collaborators.isError || awaitingGrants ? undefined : collaborators.data;
  // Keep the last source list subscribed through a failed recheck so the
  // next retry asks it too. Only current grants and roles inform remedies.
  const owner = ownerOf(
    collaborators.data,
    environmentQuery.data?.environments,
    toPerson,
  );
  const ready = grants !== undefined && environmentList !== undefined;
  return {
    grants,
    environments: environmentList?.environments ?? NO_ENVIRONMENTS,
    direction: owner.direction,
    sourceEnvironmentId: owner.sourceEnvironmentId,
    outsideOwner: ready && owner.outsideOwner,
    ready,
    failed: collaborators.isError || environmentQuery.isError,
    sourceFailed: collaborators.isError || !cloudAuthorized,
    refresh: async () => {
      const [people, roles] = await Promise.all([
        collaborators.query.refetch(),
        environmentQuery.refetch(),
      ]);
      return completedRead(people) && completedRead(roles);
    },
  };
}

function useTaskMoveOwner(
  target: TaskMoveDialogTarget,
  toPerson: boolean,
  viewerId: string,
  enabled: boolean,
): {
  readonly direction: MoveDirection;
  readonly source: MovePlaceLabel | null;
  readonly collaborators: EpicCollaboratorsView | undefined;
  readonly targetTeamId: string | null;
  readonly targetMemberCount: number | null;
  readonly sourceEnvironmentId: string | null;
  readonly names: ReadonlyMap<string, string>;
  readonly teamHosts: ReadonlyArray<EnvironmentHostSummary> | null;
  readonly sourceTeamHosts: ReadonlyArray<EnvironmentHostSummary>;
  readonly permissions: MovePermissions;
  readonly refresh: () => Promise<boolean>;
  readonly known: boolean;
  readonly failed: boolean;
  readonly outsideOwner: boolean;
} {
  const queryClient = useQueryClient();
  const owner = useMoveOwnership(target.taskId, enabled, toPerson);
  const { direction, sourceEnvironmentId, grants, environments, outsideOwner } =
    owner;
  const listedEnvironmentIds = enabled ? [target.environmentId] : [];
  if (
    enabled &&
    sourceEnvironmentId !== null &&
    sourceEnvironmentId !== target.environmentId
  )
    listedEnvironmentIds.push(sourceEnvironmentId);
  const hostLists = useEnvironmentHostLists(
    listedEnvironmentIds,
    enabled,
    "listed",
  );
  const { readSinceOpen, refreshHosts } =
    useHostListsReadSinceOpen(listedEnvironmentIds);
  const source = sourceHostsOf(hostLists, sourceEnvironmentId, direction);
  const names = useMemo(
    () => namesOf(grants, environments),
    [grants, environments],
  );
  const status = resolveOwnerHostState({
    targetEnvironmentId: target.environmentId,
    sourceEnvironmentId,
    readSinceOpen,
    hostLists,
    ownerReady: owner.ready,
    ownerError: owner.failed,
    outsideOwner,
    source,
  });
  const access = useMovePermissions(
    environments,
    owner.ready ? sourceEnvironmentId : null,
    toPerson ? null : target.environmentId,
    viewerId,
  );
  return {
    ...access,
    refresh: async () => {
      const [ownership, hosts] = await Promise.all([
        owner.refresh(),
        Promise.all(listedEnvironmentIds.map(refreshHosts)),
        queryClient.invalidateQueries({
          predicate: ({ queryKey }) => {
            const id = environmentIdOfRead(queryKey, ["environment.members"]);
            return (
              id !== null &&
              listedEnvironmentIds.includes(id) &&
              queryKey[4] === viewerId
            );
          },
        }),
      ]);
      return ownership && hosts.every(Boolean);
    },
    direction,
    source: sourcePlace({
      collaborators: grants,
      failed: owner.sourceFailed,
      sourceEnvironmentId,
      viewerId,
      names,
    }),
    collaborators: grants,
    sourceEnvironmentId,
    names,
    teamHosts: status.teamHosts,
    sourceTeamHosts: source.hosts,
    known: status.known,
    outsideOwner:
      outsideOwner && !hostLists.failedEnvironmentIds.has(target.environmentId),
    failed: status.failed,
  };
}

function useHostListsReadSinceOpen(environmentIds: ReadonlyArray<string>) {
  const queryClient = useQueryClient();
  const viewerUserId = useCloudChatViewerId();
  const asked = useRef(new Set<string>());
  const [read, setRead] = useState<ReadonlySet<string>>(() => new Set());
  const refreshHosts = useCallback(
    async (environmentId: string) => {
      const { queryKey } = environmentCloudQuery(
        "environment.host.list",
        { environmentId },
        viewerUserId,
        hostListKeyIdentity("listed"),
      );
      await queryClient.invalidateQueries({ queryKey, exact: true });
      const state = queryClient.getQueryState(queryKey);
      return (
        state?.status === "success" &&
        state.fetchStatus === "idle" &&
        !state.isInvalidated
      );
    },
    [queryClient, viewerUserId],
  );
  const idsKey = environmentIds.join("\n");
  useEffect(() => {
    if (!idsKey) return;
    for (const environmentId of idsKey.split("\n")) {
      const askKey = `${viewerUserId}\n${environmentId}`;
      if (asked.current.has(askKey)) continue;
      asked.current.add(askKey);
      void refreshHosts(environmentId).then(() => {
        setRead((held) => new Set([...held, askKey]));
      });
    }
  }, [idsKey, refreshHosts, viewerUserId]);
  return {
    refreshHosts,
    readSinceOpen: new Set(
      environmentIds.filter((id) => read.has(`${viewerUserId}\n${id}`)),
    ),
  };
}

type Environments = EnvironmentListResponseV11["environments"];

function ownerOf(
  collaborators: EpicCollaboratorsView | undefined,
  environmentList: Environments | undefined,
  toPerson: boolean,
): {
  readonly direction: MoveDirection;
  readonly sourceEnvironmentId: string | null;
  readonly outsideOwner: boolean;
} {
  const environments = environmentList ?? NO_ENVIRONMENTS;
  const sourceTeamId = owningTeam(collaborators)?.teamId ?? null;
  const sourceEnvironmentId =
    environments.find(
      (environment) =>
        environment.kind === "team" && environment.ownerId === sourceTeamId,
    )?.environmentId ?? null;
  const outsideOwner =
    environmentList !== undefined &&
    sourceTeamId !== null &&
    sourceEnvironmentId === null;
  if (toPerson) {
    return { direction: "team-to-person", sourceEnvironmentId, outsideOwner };
  }
  return {
    direction: sourceTeamId === null ? "personal-to-team" : "team-to-team",
    sourceEnvironmentId,
    outsideOwner,
  };
}

function sourceLabelsOf(input: {
  readonly chats: ReadonlyArray<CloudChatSummary>;
  readonly directory: readonly HostDirectoryEntry[];
  readonly direction: MoveDirection;
  readonly destinationOwnerId: string;
  readonly sourceTeamHosts: ReadonlyArray<EnvironmentHostSummary>;
}): ReadonlyMap<string, string> {
  const { chats, direction, destinationOwnerId, sourceTeamHosts } = input;
  const labels = new Map<string, string>();
  const teamLabels = new Map(
    sourceTeamHosts.map((host) => [host.hostId, host.hostLabel ?? ""]),
  );
  const known = new Map(
    input.directory.map((entry) => [entry.hostId, entry.label]),
  );
  for (const chat of chats) {
    if (chat.identity.ownerUserId === destinationOwnerId) continue;
    if (direction === "personal-to-team" && !chat.isOwnedByViewer) {
      // A computer outside the viewer's directory may still be online.
      const label = known.get(chat.ownerHostId);
      if (label !== undefined)
        labels.set(chat.ownerHostId, label || "Their computer");
      continue;
    }
    labels.set(chat.ownerHostId, teamLabels.get(chat.ownerHostId) ?? "");
  }
  return labels;
}

function sourceHostsOf(
  hostLists: EnvironmentHostLists,
  sourceEnvironmentId: string | null,
  direction: MoveDirection,
): {
  readonly hosts: ReadonlyArray<EnvironmentHostSummary>;
  readonly known: boolean;
  readonly failed: boolean;
} {
  if (direction === "personal-to-team") {
    return { hosts: EMPTY_HOSTS, known: true, failed: false };
  }
  if (sourceEnvironmentId === null) {
    return { hosts: EMPTY_HOSTS, known: false, failed: false };
  }
  const hosts = hostLists.hostsByEnvironmentId.get(sourceEnvironmentId);
  return {
    hosts: hosts ?? EMPTY_HOSTS,
    known: hosts !== undefined,
    failed: hostLists.failedEnvironmentIds.has(sourceEnvironmentId),
  };
}

function askedHostIdsOf(
  sourceLabels: ReadonlyMap<string, string>,
  direction: MoveDirection,
  reachable: ReadonlySet<string>,
): ReadonlyArray<string> {
  return [...sourceLabels.keys()].filter(
    (hostId) => direction === "personal-to-team" || reachable.has(hostId),
  );
}

function withUnreached(
  asked: ReadonlyArray<SourceComputer>,
  sourceLabels: ReadonlyMap<string, string>,
  askedHostIds: ReadonlyArray<string>,
  teamHosts: readonly EnvironmentHostSummary[],
): ReadonlyArray<SourceComputer> {
  const named = asked.map((source) => {
    const label = sourceLabels.get(source.hostId) ?? "";
    return label.length > 0 ? { ...source, label } : source;
  });
  const askedIds = new Set(askedHostIds);
  const listedIds = new Set(teamHosts.map((host) => host.hostId));
  const unreached = [...sourceLabels].flatMap(
    ([hostId, label]): SourceComputer[] =>
      askedIds.has(hostId)
        ? []
        : [
            {
              hostId,
              label,
              state: listedIds.has(hostId) ? "off" : "unlisted",
            },
          ],
  );
  return [...named, ...unreached];
}

function moveChatsOf(
  chats: ReadonlyArray<CloudChatSummary>,
  taskId: string,
): ReadonlyArray<MoveChat> {
  const projected =
    getOpenEpicRegistry().peek(taskId)?.store.getState().chats.byId ?? null;
  return chats.map((chat) => {
    const candidate = projected?.[chat.identity.chatId];
    const row =
      candidate?.userId === chat.identity.ownerUserId ? candidate : undefined;
    const harnessId = row?.listedHarnessId ?? null;
    const title = row?.title || chat.title || "";
    return {
      chatId: chat.identity.chatId,
      title: chatDisplayTitle({ title, firstUserMessage: null }),
      titleIsFallback: title.length === 0,
      hostId: chat.ownerHostId,
      ownerUserId: chat.identity.ownerUserId,
      isPrivate: chat.visibility === "private",
      providerId:
        harnessId === null ? null : guiHarnessIdToProviderId(harnessId),
      parentChatId: chat.parentChatId,
      chatKind: row?.chatKind ?? null,
      appearance: row?.appearance ?? null,
      publishedAt: chat.publishedAt,
    };
  });
}

function stillAskingSources(sources: ReadonlyArray<SourceComputer>): boolean {
  return sources.some((source) => source.state === "checking");
}
