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
import { useQueryClient } from "@tanstack/react-query";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentHostSummary } from "@traycer-clients/shared/environment/configuration-hosts";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  useCloudChatList,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { hostListKeyIdentity } from "@/hooks/environment/environment-host-list-key";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import {
  useEnvironmentHostLists,
  type EnvironmentHostLists,
} from "@/hooks/environment/use-environment-host-lists-query";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useHostEnvironmentBindings } from "@/hooks/environment/use-host-environment-bindings-query";
import {
  useEpicCollaboratorsQuery,
  type EpicCollaboratorsView,
} from "@/hooks/epics/use-epic-collaborators-query";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useHostLeases } from "@/hooks/host/use-host-lease";
import {
  useTaskMoveSourceComputers,
  useTaskMoveTargetComputers,
} from "@/hooks/task-move/use-task-move-computers";
import { useTaskMoveDestinationSetup } from "@/hooks/task-move/use-task-move-destination-setup";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import { chatDisplayTitle } from "@/lib/display-title";
import { useRegisteredEpicAgentActivityTiers } from "@/lib/epic-selectors";
import { useHostClient } from "@/lib/host";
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
import { readGaveUp } from "@/lib/task-move/task-move-progress";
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
  readonly direction: MoveInputs["direction"];
  readonly viewerUserId: string | null;
  readonly environmentId: string;
  readonly sourceTeamHosts: ReadonlyArray<EnvironmentHostSummary>;
  readonly names: ReadonlyMap<string, string>;
}): ReadonlyMap<string, string> | null {
  if (input.teamHosts === null || !input.known) return null;
  return sourceLabelsOf({
    chats: input.chats,
    direction: input.direction,
    destinationOwnerId:
      input.direction === "team-to-person"
        ? input.viewerUserId
        : input.environmentId,
    sourceTeamHosts: input.sourceTeamHosts,
    names: input.names,
  });
}

/**
 * Everything the single-screen move review reads before preview: task chats,
 * source computer facts (local Git warnings & proven per-chat secrets/MCPs),
 * destination computers, destination secrets/connectors, active turns/shells,
 * and collaborator display names.
 */
export function useTaskMoveReads(
  target: TaskMoveDialogTarget,
  destination: boolean | "request",
): {
  readonly inputs: MoveInputs;
  readonly source: MovePlaceLabel | null;
  readonly loading: boolean;
  readonly recheckingSources: boolean;
  readonly failed: boolean;
  readonly outsideOwner: boolean;
  readonly refreshDestinationSetup: () => void;
  readonly refreshSources: () => void;
} {
  const enabled = target.environmentId.length > 0;
  const toPerson = destination !== false;
  // When asking a member, the only environment we know is the source team.
  const hasDestination = destination !== "request";
  const client = useHostClient();
  const chatList = useCloudChatList({
    client,
    taskId: target.taskId,
    enabled,
  });
  const viewerUserId = useCloudChatViewerId();
  const owner = useTaskMoveOwner(target, toPerson, viewerUserId, enabled);
  const { direction, names, teamHosts, sourceTeamHosts } = owner;
  const directory = useHostDirectoryList().data ?? [];
  const listedChats = chatList.data?.chats ?? NO_CHATS;
  const chats = useMemo(
    () => moveChatsOf(listedChats, target.taskId),
    [listedChats, target.taskId],
  );
  const sourceLabels = computeSourceLabels({
    known: owner.known,
    teamHosts,
    chats: listedChats,
    direction,
    viewerUserId: destination === "request" ? null : viewerUserId,
    environmentId: target.environmentId,
    sourceTeamHosts,
    names,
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
    enabled && destination === true && targets.length === 0,
    directory,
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
    teamName: target.teamName,
    environmentId: target.environmentId,
    chats,
    sources,
    targets,
    viewerUserId,
    preview: null,
    collaborators: owner.collaborators,
    targetTeamId: owner.targetTeamId,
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
    chatList.data === undefined,
    sourceLabels === null,
    !local.answered,
  ].some(Boolean);
  const failed = [
    owner.failed,
    destination === "request" ? chatList.isError : readGaveUp(chatList),
  ].some(Boolean);
  const refresh = useSourceRefresh(
    destination === "request"
      ? target.environmentId
      : owner.sourceEnvironmentId,
    chatList.refetch,
    owner.refreshMembers,
  );
  return {
    inputs,
    source: owner.source,
    failed,
    outsideOwner: owner.outsideOwner,
    loading: readsPending(sources, waiting, failed),
    recheckingSources: [refresh.running, asked.isRefetching].some(Boolean),
    refreshDestinationSetup: destinationSetup.refresh,
    refreshSources: refresh.run,
  };
}

function useSourceRefresh(
  environmentId: string | null,
  refreshChats: () => Promise<unknown>,
  refreshMembers: () => Promise<unknown>,
) {
  const queryClient = useQueryClient();
  const viewer = useCloudChatViewerId();
  const [running, setRunning] = useState(false);
  function run() {
    setRunning(true);
    const reads: Promise<unknown>[] = [
      refreshChats(),
      refreshMembers(),
      queryClient.invalidateQueries({
        queryKey: taskMoveQueryKeys.sourceFactsAll(),
      }),
    ];
    if (environmentId !== null)
      reads.push(
        queryClient.invalidateQueries({
          queryKey: environmentCloudQuery(
            "environment.host.list",
            { environmentId },
            viewer,
            hostListKeyIdentity("listed"),
          ).queryKey,
          exact: true,
        }),
      );
    void Promise.allSettled(reads).then(() => setRunning(false));
  }
  return { running, run };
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
): { readonly labels: ReadonlyArray<string>; readonly answered: boolean } {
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
  const local = new Set(bindings.ownSettingsHostIds);
  const failed = new Set(bindings.failedHostIds);
  return {
    labels: computers
      .filter((entry) => local.has(entry.hostId))
      .map((entry) => entry.label),
    answered: computers.every(
      (entry) =>
        local.has(entry.hostId) ||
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
  readonly collaboratorsReady: boolean;
  readonly collaboratorsError: boolean;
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
  const current =
    targetRead &&
    sourceRead &&
    input.hostLists.hostsByEnvironmentId.has(input.targetEnvironmentId);
  const known = input.collaboratorsReady && input.source.known && current;
  const targetFailed =
    targetRead &&
    input.hostLists.failedEnvironmentIds.has(input.targetEnvironmentId);
  return {
    teamHosts: current
      ? (input.hostLists.hostsByEnvironmentId.get(input.targetEnvironmentId) ??
        null)
      : null,
    known,
    failed:
      !known &&
      (input.outsideOwner ||
        input.collaboratorsError ||
        input.source.failed ||
        targetFailed),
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
      const name = candidate?.trim();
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

function useTaskMoveOwner(
  target: TaskMoveDialogTarget,
  toPerson: boolean,
  viewerId: string,
  enabled: boolean,
): {
  readonly direction: MoveDirection;
  readonly source: MovePlaceLabel | null;
  readonly collaborators: EpicCollaboratorsView | undefined;
  readonly refreshMembers: () => Promise<unknown>;
  readonly targetTeamId: string | null;
  readonly sourceEnvironmentId: string | null;
  readonly names: ReadonlyMap<string, string>;
  readonly teamHosts: ReadonlyArray<EnvironmentHostSummary> | null;
  readonly sourceTeamHosts: ReadonlyArray<EnvironmentHostSummary>;
  readonly known: boolean;
  readonly failed: boolean;
  readonly outsideOwner: boolean;
} {
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const collaborators = useEpicCollaboratorsQuery(target.taskId, {
    client: useHostClient(),
    enabled: enabled && cloudAuthorized,
    poll: false,
    staleTime: undefined,
  });
  const environmentList = useEnvironmentListQuery(enabled).data;
  const environments = environmentList?.environments ?? NO_ENVIRONMENTS;
  const { direction, sourceEnvironmentId, outsideOwner } = ownerOf(
    collaborators.data,
    environmentList?.environments,
    toPerson,
  );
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
  const readSinceOpen = useHostListsReadSinceOpen(listedEnvironmentIds);
  const source = sourceHostsOf(hostLists, sourceEnvironmentId, direction);
  const names = useMemo(
    () => namesOf(collaborators.data, environments),
    [collaborators.data, environments],
  );
  const status = resolveOwnerHostState({
    targetEnvironmentId: target.environmentId,
    sourceEnvironmentId,
    readSinceOpen,
    hostLists,
    collaboratorsReady: collaborators.data !== undefined,
    collaboratorsError: collaborators.isError,
    outsideOwner,
    source,
  });
  return {
    direction,
    source: sourcePlace({
      collaborators: collaborators.data,
      failed: collaborators.isError || !cloudAuthorized,
      sourceEnvironmentId,
      viewerId,
      names,
    }),
    collaborators: collaborators.data,
    refreshMembers: () => collaborators.query.refetch(),
    targetTeamId:
      environments.find(
        (environment) =>
          environment.environmentId === target.environmentId &&
          environment.kind === "team",
      )?.ownerId ?? null,
    sourceEnvironmentId,
    names,
    teamHosts: status.teamHosts,
    sourceTeamHosts: source.hosts,
    known: status.known,
    outsideOwner,
    failed: status.failed,
  };
}

function useHostListsReadSinceOpen(
  environmentIds: ReadonlyArray<string>,
): ReadonlySet<string> {
  const queryClient = useQueryClient();
  const viewerUserId = useCloudChatViewerId();
  const asked = useRef(new Set<string>());
  const [read, setRead] = useState<ReadonlySet<string>>(() => new Set());
  const idsKey = environmentIds.join("\n");
  useEffect(() => {
    if (!idsKey) return;
    for (const environmentId of idsKey.split("\n")) {
      const askKey = `${viewerUserId}\n${environmentId}`;
      if (asked.current.has(askKey)) continue;
      asked.current.add(askKey);
      void queryClient
        .invalidateQueries({
          queryKey: environmentCloudQuery(
            "environment.host.list",
            { environmentId },
            viewerUserId,
            hostListKeyIdentity("listed"),
          ).queryKey,
          exact: true,
        })
        .then(() => {
          setRead((held) => new Set([...held, askKey]));
        });
    }
  }, [idsKey, queryClient, viewerUserId]);
  return new Set(
    environmentIds.filter((id) => read.has(`${viewerUserId}\n${id}`)),
  );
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
  readonly direction: MoveDirection;
  readonly destinationOwnerId: string | null;
  readonly sourceTeamHosts: ReadonlyArray<EnvironmentHostSummary>;
  readonly names: ReadonlyMap<string, string>;
}): ReadonlyMap<string, string> {
  const { chats, direction, destinationOwnerId, sourceTeamHosts, names } =
    input;
  const labels = new Map<string, string>();
  const teamLabels = new Map(
    sourceTeamHosts.map((host) => [host.hostId, host.hostLabel ?? ""]),
  );
  for (const chat of chats) {
    if (chat.identity.ownerUserId === destinationOwnerId) continue;
    if (direction === "personal-to-team" && !chat.isOwnedByViewer) continue;
    const member = chat.isOwnedByViewer
      ? undefined
      : names.get(chat.identity.ownerUserId);
    labels.set(
      chat.ownerHostId,
      teamLabels.get(chat.ownerHostId) ??
        (member ? member + "'s computer" : ""),
    );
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
    return label && teamHosts.some((host) => host.hostId === source.hostId)
      ? { ...source, label }
      : source;
  });
  const unreached = [...sourceLabels].flatMap(
    ([hostId, label]): SourceComputer[] =>
      askedHostIds.includes(hostId)
        ? []
        : [
            {
              hostId,
              label: label || "a computer",
              state: teamHosts.some((host) => host.hostId === hostId)
                ? "off"
                : "unlisted",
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
    const row = projected?.[chat.identity.chatId];
    const harnessId = row?.listedHarnessId ?? null;
    const rawKind = row?.chatKind;
    const chatKind: MoveChat["chatKind"] =
      rawKind === "bot" || rawKind === "thread" || rawKind === "agent"
        ? rawKind
        : null;
    return {
      chatId: chat.identity.chatId,
      title: chatDisplayTitle({
        title:
          row !== undefined && row.title.length > 0
            ? row.title
            : (chat.title ?? ""),
        firstUserMessage: null,
      }),
      hostId: chat.ownerHostId,
      ownerUserId: chat.identity.ownerUserId,
      isPrivate: chat.visibility === "private",
      providerId:
        harnessId === null ? null : guiHarnessIdToProviderId(harnessId),
      parentChatId: chat.parentChatId,
      chatKind,
      appearance: row?.appearance ?? null,
      publishedAt: chat.publishedAt,
    };
  });
}

function readsPending(
  sources: ReadonlyArray<SourceComputer>,
  waiting: boolean,
  failed: boolean,
): boolean {
  return (
    (!failed && waiting) ||
    sources.some((source) => source.state === "checking")
  );
}
