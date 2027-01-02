import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { hostUnavailability } from "@traycer-clients/shared/host-client/remote-fetcher";
import { useHostLeases } from "@/hooks/host/use-host-lease";
import { useRemoteSessionsPollReadiness } from "@/hooks/host/use-remote-sessions-poll-readiness";
import { createStore, useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import {
  type HostAgentActivity,
  useAgentActivityStore,
} from "@/stores/agent-activity-store";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import { computerNameFromLabel } from "@/lib/host/host-name";
import {
  dialableHostEndpoint,
  dialableHostEndpointFor,
  isLocalHostBootingEntry,
} from "@/lib/host/transport-key";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import {
  CHAT_RECORD_SELECT_LIST_MINOR,
  LIST_CHAT_RECORDS_MAX_IDS,
  rowsAnswerForIds,
  type ChatRecordSummaryV116,
} from "@traycer/protocol/host/epic/chat-records";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import { replaceMovedChatTabs } from "@/hooks/chats/use-chat-continue-here";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEpicCollaboratorsQuery } from "@/hooks/epics/use-epic-collaborators-query";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { useHostQueries } from "@/hooks/host/use-host-queries";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { useTaskMoveQuery } from "@/hooks/task-move/use-task-move-calls";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useMergedNotificationSelector } from "@/stores/notifications/merged-notifications";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { readChatOpenExpectation } from "@/lib/chats/chat-open-expectations";
import { ensureChatsHeld } from "@/lib/chats/ensure-chats-held";
import { displayTitle } from "@/lib/display-title";
import {
  releaseMovedChatSessions,
  type MovedChatSessionReleaseTarget,
} from "@/lib/registries/chat-session-registry";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  useEpicCanvasStore,
  type EpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import {
  chatRecordWatermarkRank,
  parseChatRecordKey,
} from "@/stores/epics/open-epic/chat-record-head";
import type {
  ChatRecordRef,
  ChatRecordRefs,
} from "@/stores/epics/open-epic/chat-record-refs";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { isEditableRole } from "@/lib/epic-permissions";
import {
  useHostBinding,
  useOptionalHostClient,
  type HostRpcRegistry,
} from "@/lib/host";
import { displayPersonName } from "@/lib/identity/person-name";
import { reviewedTeam } from "@/lib/task-move/task-move-end";
import { rememberedMove } from "@/stores/task-move/task-move-window";
import { namesOf } from "@/lib/task-move/task-move-overview";
import {
  taskMoveStep,
  type TaskMoveSurroundings,
} from "@/lib/task-move/task-move-progress";
import {
  chatMoveSwapKey,
  useTaskMoveDialogStore,
  type ChatMoveSwapRecord,
  type FrozenTaskMove,
  type StartedTaskMove,
} from "@/stores/task-move/task-move-dialog-store";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const NO_ENTRIES: readonly HostDirectoryEntry[] = [];
const EMPTY_PLACEMENTS: ReadonlyMap<string, MovedChatRecordPlacement> =
  new Map();
const EMPTY_HOST_LINEAGE: ReadonlyMap<string, ChatMoveHostLineage> = new Map();
const EMPTY_HOST_SET: ReadonlySet<string> = new Set();
const EMPTY_OWNER_BY_CHAT: ReadonlyMap<string, string> = new Map();
const EMPTY_MOVED_CHAT_OWNERS: MovedChatOwners = {
  taskFromOwner: null,
  destinationOwner: null,
  fromOwnerByChatId: EMPTY_OWNER_BY_CHAT,
};
const EMPTY_TAB_RECORDS: MovedChatTabRecords = {
  placements: EMPTY_PLACEMENTS,
  hostLineage: EMPTY_HOST_LINEAGE,
  recordsLoaded: false,
};

function noopSubscribe(): () => void {
  return () => undefined;
}

function selectActingPermissionRole(
  state: OpenEpicState,
): PermissionRole | null {
  return state.permissionRole ?? state.confirmedPermissionRole;
}

function selectChatsById(
  state: OpenEpicState,
): Readonly<Record<string, ChatProjection>> {
  return state.chats.byId;
}

function selectNoChatsById(): Readonly<Record<string, ChatProjection>> | null {
  return null;
}

function selectChatRecordRefs(state: OpenEpicState): ChatRecordRefs {
  return state.chatRecordRefs;
}

function selectNoChatRecordRefs(): ChatRecordRefs | null {
  return null;
}

/**
 * Non-retaining lookup of an open epic handle by `epicId`, for observers
 * mounted outside `<EpicSessionProvider>` (such as `TaskMoveControllerHost` in
 * `TopLevelTabHost`). Returns `null` when parked, evicted, or disabled.
 */
function usePeekedOpenEpicHandle(
  epicId: string,
  enabled: boolean,
): OpenEpicStoreHandle | null {
  const registry = getOpenEpicRegistry();
  const subscribe = useCallback(
    (listener: () => void) =>
      enabled ? registry.subscribe(listener) : noopSubscribe(),
    [enabled, registry],
  );
  const getSnapshot = useCallback(
    () => (enabled ? (registry.peek(epicId) ?? null) : null),
    [enabled, epicId, registry],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function usePeekedEpicState<T>(
  epicId: string,
  enabled: boolean,
  selector: (state: OpenEpicState) => T,
  fallback: T,
): T {
  const handle = usePeekedOpenEpicHandle(epicId, enabled);
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (handle === null) return noopSubscribe();
      return handle.store.subscribe(onChange);
    },
    [handle],
  );
  const getSnapshot = useCallback(
    () => (handle === null ? fallback : selector(handle.store.getState())),
    [fallback, handle, selector],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * The task's newest move, read every 2 seconds while it freezes the task.
 * An owner or editor reads it; a recipient whose task role is still `null`
 * (or a hidden task whose session has parked or evicted mid-move) keeps
 * reading while a request notification is present, the move started here, its
 * computer does not serve the task (`useFollowMovedTask`), or
 * freeze/request state is still published for this task.
 */
export function useTaskMove(taskId: string): TaskMove | null {
  const contextRole = useEpicPermissionRole();
  const peekedRole = usePeekedEpicState(
    taskId,
    contextRole === null,
    selectActingPermissionRole,
    null,
  );
  const editable = isEditableRole(contextRole ?? peekedRole);
  const invitations = useMergedNotificationSelector((rows) =>
    rows
      .flatMap(({ payload }) =>
        payload?.kind === "taskMoveRequest" && payload.epicId === taskId
          ? [payload.moveId]
          : [],
      )
      .join(","),
  );
  const viewerId = useCloudChatViewerId();
  const watching = useTaskMoveDialogStore(
    (state) =>
      (state.started?.taskId === taskId &&
        state.started.viewerId === viewerId) ||
      state.reviews.get(taskId)?.viewerId === viewerId ||
      state.results.get(taskId)?.viewerId === viewerId ||
      state.askedTasks.has(taskId) ||
      state.frozenTasks.has(taskId) ||
      state.requests.has(taskId),
  );
  const query = useTaskMoveQuery(
    editable || invitations || watching || rememberedMove(viewerId, taskId)
      ? taskId
      : null,
    invitations ? { invitations } : "while-moving",
  );
  return query.data?.kind === "move" ? query.data.move : null;
}

/**
 * The move freezing the task now, as its moving layer published it, or `null`.
 */
export function useTaskMoveFreeze(taskId: string): FrozenTaskMove | null {
  return useTaskMoveDialogStore(
    (state) => state.frozenTasks.get(taskId) ?? null,
  );
}

function toNameOf(
  move: TaskMove | null,
  names: ReadonlyMap<string, string>,
  startedTeamName: string | null,
  viewerId: string,
): string {
  const to = move?.to ?? null;
  if (to === null || to.kind === "unknown") {
    return startedTeamName ?? "the team";
  }
  if (to.kind === "personal") {
    if (to.userId === viewerId) return "Personal";
    return displayPersonName(names.get(to.userId)) ?? "a teammate";
  }
  return names.get(to.environmentId) ?? startedTeamName ?? "the team";
}

const CHAT_RECORDS = "epic.listChatRecords";
const EXACT_CHAT_RECORDS = {
  method: CHAT_RECORDS,
  version: { major: 1, minor: CHAT_RECORD_SELECT_LIST_MINOR },
} as const;

function useExactMoveChatRows(
  taskId: string,
  move: TaskMove | null,
  viewerId: string,
  enabled: boolean,
): ReadonlyArray<ChatRecordSummaryV116> {
  // The cloud view can name rows from every source computer in the same move.
  const hostId = enabled && move !== null ? POOL_HOST_ID : null;
  const binding = useHostBinding();
  const client = useMemo(
    () => (hostId === null ? null : resolveNamedHostClient(binding, hostId)),
    [binding, hostId],
  );
  const version = useHostMethodSchemaVersion(hostId, CHAT_RECORDS);
  const requestUserId = useRequestContextUserId(client);
  const chats = move?.chats;
  const moveId = move?.moveId;
  const requests = useMemo(() => {
    if (hostId === null || chats === undefined || moveId === undefined)
      return [];
    const jobs = new Map(chats.map((chat) => [chat.chatId, chat]));
    const ids = [...jobs.keys()].sort();
    const batches: string[][] = [];
    for (
      let index = 0;
      index < ids.length;
      index += LIST_CHAT_RECORDS_MAX_IDS
    ) {
      batches.push(ids.slice(index, index + LIST_CHAT_RECORDS_MAX_IDS));
    }
    return batches.map((ids) => ({
      method: EXACT_CHAT_RECORDS.method,
      // A source answer cannot name the destination row once a chat is rekeyed.
      // Refresh only the batch whose jobs changed, keeping the wire IDs stable.
      cacheKeyIdentity: [
        viewerId,
        "task-move-progress",
        moveId,
        JSON.stringify(
          ids.map((id) => [jobs.get(id)?.state, jobs.get(id)?.ownerEpoch]),
        ),
      ],
      params: {
        epicId: taskId,
        hasDocReplica: false,
        knownRevision: null,
        select: { kind: "ids" as const, ids },
      },
    }));
  }, [hostId, chats, moveId, taskId, viewerId]);
  const canRead =
    enabled &&
    viewerId.length > 0 &&
    requestUserId === viewerId &&
    version !== null &&
    version.major === 1 &&
    version.minor >= CHAT_RECORD_SELECT_LIST_MINOR;
  return useHostQueries<
    HostRpcRegistry,
    typeof CHAT_RECORDS,
    ReadonlyArray<ChatRecordSummaryV116>
  >({
    client: hostId === null ? null : client,
    cacheKeyIdentity: undefined,
    requests,
    requiredHostMethodVersion: () => EXACT_CHAT_RECORDS,
    options: {
      enabled: canRead,
      poll: false,
    },
    combine: (results) =>
      canRead
        ? results.flatMap((result, index) =>
            result.isSuccess
              ? (rowsAnswerForIds(
                  requests[index].params.select.ids,
                  result.data,
                )?.chats ?? [])
              : [],
          )
        : [],
  });
}

function matchesMoveChatRow(
  row: ChatRecordSummaryV116,
  move: TaskMove | null,
  job: TaskMove["chats"][number] | undefined,
): boolean {
  if (move === null || job === undefined) return false;
  const rekeyed = job.state === "rekeyed";
  const ownerId = rekeyed
    ? destinationOwnerKeyOf(move.to)
    : job.fromOwnerUserId;
  const hostId = rekeyed ? move.targetHostId : job.sourceHostId;
  if (
    row.ownerUserId !== ownerId ||
    (hostId !== null && row.originHostId !== hostId)
  )
    return false;
  if (!rekeyed || typeof job.ownerEpoch !== "number") return true;
  return typeof row.ownerEpoch === "number" && row.ownerEpoch >= job.ownerEpoch;
}

function collectOpenEpicChats(
  move: TaskMove | null,
  projected: Readonly<Record<string, ChatProjection>> | null,
  exact: ReadonlyArray<ChatRecordSummaryV116>,
): {
  readonly agentTitles: ReadonlyMap<string, string>;
  readonly agentAppearances: ReadonlyMap<string, ChatAppearance | null>;
  readonly agentHosts: ReadonlyMap<string, string>;
} {
  const agentTitles = new Map<string, string>();
  const agentAppearances = new Map<string, ChatAppearance | null>();
  const agentHosts = new Map<string, string>();
  const moving = new Map(move?.chats.map((chat) => [chat.chatId, chat]));
  for (const row of exact) {
    const job = moving.get(row.chatId);
    if (!matchesMoveChatRow(row, move, job)) continue;
    agentTitles.set(row.chatId, displayTitle(row.title, "chat"));
    agentAppearances.set(row.chatId, row.appearance ?? null);
  }
  for (const chat of Object.values(projected ?? {})) {
    const source = moving.get(chat.id);
    if (source) {
      const atDestination =
        source.state === "rekeyed" &&
        move &&
        chat.userId === destinationOwnerKeyOf(move.to);
      if (
        !chat.userId ||
        (!atDestination && source.fromOwnerUserId !== chat.userId)
      )
        continue;
    }
    agentTitles.set(chat.id, displayTitle(chat.title, "chat"));
    agentAppearances.set(chat.id, chat.appearance ?? null);
    if (chat.hostId) agentHosts.set(chat.id, chat.hostId);
  }
  return { agentTitles, agentAppearances, agentHosts };
}

export interface TaskMoveProgressContext extends TaskMoveSurroundings {
  readonly onlineHostIds: ReadonlySet<string>;
  readonly localSources: readonly HostDirectoryEntry[];
  readonly recordTurns: (hostId: string, turns: readonly string[]) => void;
  readonly canStopNow: (chatId: string) => boolean;
  readonly loadingTeams: boolean;
  readonly loadingPeople: boolean;
}

function useMoveConnections(
  move: TaskMove | null,
  directory: readonly HostDirectoryEntry[],
) {
  const leases = useHostLeases();
  const sources = useMemo(
    () =>
      new Set(
        move?.chats.flatMap(({ sourceHostId }) =>
          sourceHostId === null ? [] : [sourceHostId],
        ),
      ),
    [move],
  );
  const ready = useRemoteSessionsPollReadiness(
    move?.targetHostId ? [...sources, move.targetHostId] : [...sources],
  );
  return useMemo(() => {
    const dialableHostIds = new Set<string>();
    const onlineHostIds = new Set<string>();
    const offlineHostIds = new Set<string>();
    const byHost = new Map(leases.map((lease) => [lease.hostId, lease]));
    for (const entry of directory) {
      const id = entry.hostId;
      if (
        (!sources.has(id) && id !== move?.targetHostId) ||
        isLocalHostBootingEntry(entry)
      )
        continue;
      if (dialableHostEndpointFor(entry, ready(id)) !== null)
        dialableHostIds.add(id);
      const lease = byHost.get(id);
      const reason = hostUnavailability(entry);
      if (ready(id)) onlineHostIds.add(id);
      else if (lease?.status !== "restarting-expected") {
        if (
          reason === "offline" ||
          (lease?.status === "dead" && lease.dead.reason === "offline")
        ) {
          offlineHostIds.add(id);
        } else if (reason === null) {
          onlineHostIds.add(id);
        }
      }
    }
    return { onlineHostIds, offlineHostIds, dialableHostIds };
  }, [directory, leases, ready, sources, move?.targetHostId]);
}

function computerLabel(entry: HostDirectoryEntry): string {
  const name = entry.label.trim();
  const address =
    /@|:\/\/|^(?:\d{1,3}\.){3}\d{1,3}(:\d+)?$|^\[?[\da-f]*:[\da-f:]*:[\da-f:]*\]?$/i.test(
      name,
    );
  return computerNameFromLabel(address ? null : name, entry.hostId);
}

function mayStopChat(
  chat: TaskMove["chats"][number],
  projected: ChatProjection | undefined,
): boolean {
  return (
    !!chat.fromOwnerUserId &&
    projected?.userId === chat.fromOwnerUserId &&
    projected.ownedByViewer
  );
}

function hasLocalFrame(host: HostAgentActivity | undefined): boolean {
  return (
    host?.servedBy === "local" &&
    host.connectionStatus === "open" &&
    host.stateFrameSeenThisEpoch
  );
}

function useSourceTurns(
  taskId: string,
  move: TaskMove | null,
  viewerId: string,
) {
  const sources = useMemo(
    () =>
      new Set(
        move?.state === "preparing" && taskMoveStep(move) === "save"
          ? move.chats.flatMap((chat) =>
              chat.state === "pending" && chat.sourceHostId
                ? [chat.sourceHostId]
                : [],
            )
          : [],
      ),
    [move],
  );
  const frames = useAgentActivityStore(
    useShallow(
      (state) => new Map([...sources].map((id) => [id, state.byHost.get(id)])),
    ),
  );
  const moveId = move?.moveId;
  // This dialog's local-only subscriptions must never replace the shared
  // notification stream or outlive a change of task, move or viewer.
  const [local] = useState(() =>
    createStore(() => new Map<string, ReadonlySet<string>>()),
  );
  const keyFor = useCallback(
    (hostId: string) => JSON.stringify([viewerId, taskId, moveId, hostId]),
    [viewerId, taskId, moveId],
  );
  const turns = useStore(local);
  const recordTurns = useCallback(
    (id: string, ids: readonly string[]) => {
      const key = keyFor(id);
      local.setState((previous) => {
        if (!ids.length && !previous.has(key)) return previous;
        const next = new Map(previous);
        if (ids.length) next.set(key, new Set(ids));
        else next.delete(key);
        return next;
      }, true);
    },
    [local, keyFor],
  );
  const busyChatIds = useMemo(() => {
    const result = new Set<string>();
    for (const chat of move?.chats ?? []) {
      const id = chat.sourceHostId;
      if (chat.state !== "pending" || !id || !sources.has(id)) continue;
      const host = frames.get(id);
      const active = hasLocalFrame(host)
        ? host?.byEpic.get(taskId)?.turn.has(chat.chatId)
        : turns.get(keyFor(id))?.has(chat.chatId);
      if (active) result.add(chat.chatId);
    }
    return result;
  }, [sources, frames, turns, move, taskId, keyFor]);
  const stillAnswering = useCallback(
    (hostId: string, chatId: string) => {
      const host = useAgentActivityStore.getState().byHost.get(hostId);
      if (hasLocalFrame(host))
        return host?.byEpic.get(taskId)?.turn.has(chatId) === true;
      return local.getState().get(keyFor(hostId))?.has(chatId) === true;
    },
    [local, taskId, keyFor],
  );
  return { sources, frames, busyChatIds, recordTurns, stillAnswering };
}

function useLocalStart(
  taskId: string,
  move: TaskMove | null,
  started: StartedTaskMove | null,
  viewerId: string,
) {
  const review = useTaskMoveDialogStore(
    (state) => state.reviews.get(taskId) ?? state.results.get(taskId)?.review,
  );
  const localStart =
    started?.viewerId === viewerId &&
    started.taskId === taskId &&
    started.moveId === move?.moveId
      ? started
      : null;
  const knownTeam =
    review?.viewerId === viewerId && move && review.moveId === move.moveId
      ? reviewedTeam(move, review.facts)
      : (localStart?.teamName ?? null);
  return { localStart, knownTeam };
}

export function useTaskMoveSurroundings(
  taskId: string,
  move: TaskMove | null,
  started: StartedTaskMove | null,
  sessionActive: boolean,
): TaskMoveProgressContext {
  const viewerId = useCloudChatViewerId();
  const { localStart, knownTeam } = useLocalStart(
    taskId,
    move,
    started,
    viewerId,
  );
  // Only a move names chats. Without one, a chat that changes costs nothing.
  const readsChats = sessionActive && move !== null;
  const handle = usePeekedOpenEpicHandle(taskId, readsChats);
  const movingChats = move?.chats;
  const pausedThreads = move?.pausedThreads;
  const moveChatIds = useMemo(
    () => [
      ...new Set([
        ...(movingChats?.map((chat) => chat.chatId) ?? []),
        ...(pausedThreads?.map((thread) => thread.chatId) ?? []),
      ]),
    ],
    [movingChats, pausedThreads],
  );
  useEffect(() => {
    if (handle === null || moveChatIds.length === 0) return;
    return ensureChatsHeld(handle, moveChatIds, handle.hostId);
  }, [handle, moveChatIds]);
  const contextProjected = useMaybeEpicStore(
    readsChats ? selectChatsById : selectNoChatsById,
    null,
  );
  const peekedProjected = usePeekedEpicState(
    taskId,
    readsChats && contextProjected === null,
    selectChatsById,
    null,
  );
  const projected = contextProjected ?? peekedProjected;
  const exact = useExactMoveChatRows(
    taskId,
    move,
    viewerId,
    readsChats && handle === null,
  );
  const role = useEpicPermissionRole();
  const binding = useHostBinding();
  const { sources, frames, busyChatIds, recordTurns, stillAnswering } =
    useSourceTurns(taskId, sessionActive ? move : null, viewerId);
  const directory = useHostDirectoryList().data ?? NO_ENTRIES;
  const connections = useMoveConnections(move, directory);
  const { data: directoryData, isLoading: loadingTeams } =
    useEnvironmentListQuery(move !== null);
  const environments = directoryData?.environments;
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const client = useOptionalHostClient();
  const requestUserId = useRequestContextUserId(client);
  const { data: collaborators, isLoading: loadingPeople } =
    useEpicCollaboratorsQuery(taskId, {
      client,
      enabled: cloudAuthorized && move !== null && sessionActive,
      poll: false,
      staleTime: undefined,
    });
  return useMemo(() => {
    const names = namesOf(collaborators, environments ?? []);
    const { agentTitles, agentAppearances, agentHosts } = collectOpenEpicChats(
      move,
      projected,
      exact,
    );
    function stoppable(chat: TaskMove["chats"][number]): boolean {
      return (
        chat.sourceHostId !== null &&
        busyChatIds.has(chat.chatId) &&
        connections.dialableHostIds.has(chat.sourceHostId) &&
        !connections.offlineHostIds.has(chat.sourceHostId) &&
        mayStopChat(chat, projected?.[chat.chatId])
      );
    }
    const stoppableChatIds = new Set<string>();
    if (requestUserId === viewerId && isEditableRole(role) && move) {
      for (const chat of move.chats) {
        if (stoppable(chat)) stoppableChatIds.add(chat.chatId);
      }
    }
    return {
      ...connections,
      localSources: directory.filter(
        (entry) =>
          sources.has(entry.hostId) &&
          connections.dialableHostIds.has(entry.hostId) &&
          !hasLocalFrame(frames.get(entry.hostId)),
      ),
      recordTurns,
      loadingTeams,
      loadingPeople,
      toName: toNameOf(move, names, knownTeam, viewerId),
      startedHere: localStart !== null,
      agentTitles,
      agentAppearances,
      agentHosts,
      busyChatIds,
      stoppableChatIds,
      // A stale stop can discard work queued after the displayed turn ended.
      canStopNow(chatId: string) {
        if (!stoppableChatIds.has(chatId)) return false;
        const chat = move?.chats.find((row) => row.chatId === chatId);
        const epic = getOpenEpicRegistry().peek(taskId)?.store.getState();
        if (
          !chat?.sourceHostId ||
          !epic ||
          !isEditableRole(selectActingPermissionRole(epic)) ||
          !mayStopChat(chat, epic.chats.byId[chatId])
        )
          return false;
        const entry = binding?.directory.findById(chat.sourceHostId) ?? null;
        return (
          client?.getRequestContextUserId() === viewerId &&
          dialableHostEndpoint(entry) !== null &&
          stillAnswering(chat.sourceHostId, chatId)
        );
      },
      hostLabels: new Map(
        directory.map((entry) => [entry.hostId, computerLabel(entry)]),
      ),
      names,
      viewer: {
        userId: viewerId,
        adminOfEnvironmentIds: new Set(
          environments
            ?.filter((environment) => environment.effectiveRole === "admin")
            .map((environment) => environment.environmentId),
        ),
      },
    };
  }, [
    collaborators,
    connections,
    loadingTeams,
    loadingPeople,
    directory,
    environments,
    move,
    projected,
    exact,
    localStart,
    knownTeam,
    taskId,
    binding,
    sources,
    frames,
    recordTurns,
    stillAnswering,
    busyChatIds,
    client,
    requestUserId,
    role,
    viewerId,
  ]);
}

/** Observed host, owner, and transfer epoch of a chat record row in the open epic. */
export interface MovedChatRecordPlacement {
  readonly hostId: string;
  /** Owner key (`environmentId` for team, `userId` for personal), or `null` if unknown. */
  readonly ownerUserId: string | null;
  /** Numeric `ownerEpoch` stated by the record row, or `null` when unstated / legacy. */
  readonly ownerEpoch: number | null;
}

/** Observed hosts for one `chatId` partitioned into move-lineage vs staying third owners. */
export interface ChatMoveHostLineage {
  readonly lineageHostIds: ReadonlySet<string>;
  readonly foreignHostIds: ReadonlySet<string>;
}

export interface MovedChatTabRecords {
  readonly placements: ReadonlyMap<string, MovedChatRecordPlacement>;
  readonly hostLineage: ReadonlyMap<string, ChatMoveHostLineage>;
  readonly recordsLoaded: boolean;
}

function outranksPlacementRef(
  candidate: ChatRecordRef,
  current: ChatRecordRef,
): boolean {
  const candidateRank = chatRecordWatermarkRank(candidate.ownerEpoch);
  const currentRank = chatRecordWatermarkRank(current.ownerEpoch);
  if (candidateRank !== currentRank) return candidateRank > currentRank;
  if (candidate.deltaSeq !== null && current.deltaSeq !== null) {
    return candidate.deltaSeq > current.deltaSeq;
  }
  return candidate.deltaSeq !== null && current.deltaSeq === null;
}

function addChatHost(
  byChat: Map<string, Set<string>>,
  chatId: string,
  hostId: string,
): void {
  const hosts = byChat.get(chatId) ?? new Set<string>();
  hosts.add(hostId);
  byChat.set(chatId, hosts);
}

function classifyHostIdentity(input: {
  readonly ownerUserId: string;
  readonly hostId: string;
  readonly chatId: string;
  readonly fromOwner: string | null;
  readonly destinationOwner: string | null;
  readonly lineageByChat: Map<string, Set<string>>;
  readonly foreignByChat: Map<string, Set<string>>;
}): void {
  const {
    ownerUserId,
    hostId,
    chatId,
    fromOwner,
    destinationOwner,
    lineageByChat,
    foreignByChat,
  } = input;
  const belongsToMove =
    (fromOwner !== null && ownerUserId === fromOwner) ||
    (destinationOwner !== null && ownerUserId === destinationOwner);
  if (belongsToMove) {
    addChatHost(lineageByChat, chatId, hostId);
    return;
  }
  if (
    fromOwner !== null &&
    destinationOwner !== null &&
    ownerUserId.length > 0
  ) {
    addChatHost(foreignByChat, chatId, hostId);
  }
}

function buildHostLineageMap(
  lineageByChat: ReadonlyMap<string, Set<string>>,
  foreignByChat: ReadonlyMap<string, Set<string>>,
): ReadonlyMap<string, ChatMoveHostLineage> {
  const hostLineage = new Map<string, ChatMoveHostLineage>();
  const chatIds = new Set([...lineageByChat.keys(), ...foreignByChat.keys()]);
  for (const chatId of chatIds) {
    const lineageHostIds = lineageByChat.get(chatId) ?? EMPTY_HOST_SET;
    const foreignHostIds = new Set<string>();
    for (const hostId of foreignByChat.get(chatId) ?? EMPTY_HOST_SET) {
      if (!lineageHostIds.has(hostId)) foreignHostIds.add(hostId);
    }
    hostLineage.set(chatId, { lineageHostIds, foreignHostIds });
  }
  return hostLineage;
}

export interface MovedChatOwners {
  readonly taskFromOwner: string | null;
  readonly destinationOwner: string | null;
  readonly fromOwnerByChatId: ReadonlyMap<string, string>;
}

export function movedChatOwnersOf(move: TaskMove | null): MovedChatOwners {
  if (move === null) return EMPTY_MOVED_CHAT_OWNERS;
  const fromOwnerByChatId = new Map<string, string>();
  for (const chat of move.chats) {
    if (chat.fromOwnerUserId !== undefined && chat.fromOwnerUserId !== null) {
      fromOwnerByChatId.set(chat.chatId, chat.fromOwnerUserId);
    }
  }
  return {
    taskFromOwner: destinationOwnerKeyOf(move.from),
    destinationOwner: destinationOwnerKeyOf(move.to),
    fromOwnerByChatId,
  };
}

function chatFromOwnerKey(
  chat: TaskMove["chats"][number],
  taskFromOwner: string | null,
): string | null {
  return chat.fromOwnerUserId !== undefined && chat.fromOwnerUserId !== null
    ? chat.fromOwnerUserId
    : taskFromOwner;
}

function collectChatTabRecordsFromRefs(
  refs: ChatRecordRefs,
  owners: MovedChatOwners,
): MovedChatTabRecords {
  const { taskFromOwner, destinationOwner, fromOwnerByChatId } = owners;
  const chosen = new Map<string, ChatRecordRef>();
  const lineageByChat = new Map<string, Set<string>>();
  const foreignByChat = new Map<string, Set<string>>();
  for (const ref of Object.values(refs.byKey)) {
    classifyHostIdentity({
      ownerUserId: ref.ownerUserId,
      hostId: ref.hostId,
      chatId: ref.chatId,
      fromOwner: fromOwnerByChatId.get(ref.chatId) ?? taskFromOwner,
      destinationOwner,
      lineageByChat,
      foreignByChat,
    });
    if (destinationOwner !== null && ref.ownerUserId !== destinationOwner) {
      continue;
    }
    const existing = chosen.get(ref.chatId);
    if (existing === undefined || outranksPlacementRef(ref, existing)) {
      chosen.set(ref.chatId, ref);
    }
  }
  for (const key of Object.keys(refs.removedAt)) {
    const parsed = parseChatRecordKey(key);
    if (parsed === null) continue;
    classifyHostIdentity({
      ownerUserId: parsed.ownerUserId,
      hostId: parsed.hostId,
      chatId: parsed.chatId,
      fromOwner: fromOwnerByChatId.get(parsed.chatId) ?? taskFromOwner,
      destinationOwner,
      lineageByChat,
      foreignByChat,
    });
  }
  const placements = new Map<string, MovedChatRecordPlacement>();
  for (const [chatId, ref] of chosen) {
    placements.set(chatId, {
      hostId: ref.hostId,
      ownerUserId: ref.ownerUserId,
      ownerEpoch: ref.ownerEpoch === "unstated" ? null : ref.ownerEpoch,
    });
  }
  return {
    placements,
    hostLineage: buildHostLineageMap(lineageByChat, foreignByChat),
    recordsLoaded: true,
  };
}

export function useMovedChatPlacements(
  taskId: string,
  enabled: boolean,
  owners: MovedChatOwners,
): MovedChatTabRecords {
  const contextRefs = useMaybeEpicStore(
    enabled ? selectChatRecordRefs : selectNoChatRecordRefs,
    null,
  );
  const peekedRefs = usePeekedEpicState(
    taskId,
    enabled && contextRefs === null,
    selectChatRecordRefs,
    null,
  );
  const refs = contextRefs ?? peekedRefs;
  return useMemo(() => {
    if (refs === null) return EMPTY_TAB_RECORDS;
    return collectChatTabRecordsFromRefs(refs, owners);
  }, [owners, refs]);
}

interface MovedChatPlace {
  readonly ownerHostId: string;
  readonly verifiedEpoch: number | null;
  readonly behind: boolean;
  readonly lineageHostIds: ReadonlySet<string>;
  readonly foreignHostIds: ReadonlySet<string>;
  readonly canSwapEntity: (
    hostId: string,
    entityOwnerUserId: string | null,
  ) => boolean;
}

function destinationOwnerKeyOf(place: TaskMove["to"]): string | null {
  if (place.kind === "team") return place.environmentId;
  if (place.kind === "personal") return place.userId;
  return null;
}

function provesLegacyPlacement(
  chat: TaskMove["chats"][number],
  record: MovedChatRecordPlacement,
  destinationOwner: string | null,
  targetHostId: string | null,
): boolean {
  if (chat.sourceHostId === null) {
    if (destinationOwner !== null && record.ownerUserId !== null) {
      if (record.ownerUserId !== destinationOwner) return false;
      if (targetHostId !== null && record.hostId === targetHostId) return true;
      return typeof record.ownerEpoch === "number" && record.ownerEpoch > 0;
    }
    return targetHostId !== null && record.hostId === targetHostId;
  }
  if (destinationOwner !== null && record.ownerUserId !== null) {
    if (record.ownerUserId !== destinationOwner) return false;
    return (
      record.hostId !== chat.sourceHostId || record.hostId === targetHostId
    );
  }
  return record.hostId !== chat.sourceHostId;
}

function recordProvesDestinationPlacement(
  chat: TaskMove["chats"][number],
  record: MovedChatRecordPlacement | undefined,
  destinationOwner: string | null,
  targetHostId: string | null,
): boolean {
  if (record === undefined) return false;
  if (typeof chat.ownerEpoch === "number") {
    return (
      destinationOwner !== null &&
      record.ownerUserId === destinationOwner &&
      typeof record.ownerEpoch === "number" &&
      record.ownerEpoch >= chat.ownerEpoch
    );
  }
  return provesLegacyPlacement(chat, record, destinationOwner, targetHostId);
}

function candidateAdvancesOrConfirmsVerified(
  record: MovedChatRecordPlacement,
  prior: ChatMoveSwapRecord | undefined,
): boolean {
  if (prior === undefined || prior.verifiedHostId === null) return true;
  if (prior.verifiedEpoch === null) return true;
  if (typeof record.ownerEpoch !== "number") return false;
  return (
    record.ownerEpoch > prior.verifiedEpoch ||
    (record.ownerEpoch === prior.verifiedEpoch &&
      record.hostId === prior.verifiedHostId)
  );
}

function collectLineageHostIds(input: {
  readonly chat: TaskMove["chats"][number];
  readonly targetHostId: string | null;
  readonly movedOwners: ReadonlySet<string>;
  readonly record: MovedChatRecordPlacement | undefined;
  readonly prior: ChatMoveSwapRecord | undefined;
  readonly observed: ChatMoveHostLineage | undefined;
}): ReadonlySet<string> {
  const lineageHostIds = new Set<string>([
    ...(input.prior?.lineageHostIds ?? []),
    ...(input.observed?.lineageHostIds ?? []),
  ]);
  for (const hostId of [
    input.chat.sourceHostId,
    input.targetHostId,
    input.prior?.verifiedHostId ?? null,
  ]) {
    if (hostId !== null) lineageHostIds.add(hostId);
  }
  if (
    input.record !== undefined &&
    input.record.ownerUserId !== null &&
    input.movedOwners.has(input.record.ownerUserId)
  ) {
    lineageHostIds.add(input.record.hostId);
  }
  return lineageHostIds;
}

function collectForeignHostIds(input: {
  readonly ownerHostId: string;
  readonly lineageHostIds: ReadonlySet<string>;
  readonly prior: ChatMoveSwapRecord | undefined;
  readonly observed: ChatMoveHostLineage | undefined;
}): ReadonlySet<string> {
  const foreignHostIds = new Set<string>();
  for (const hostId of [
    ...(input.prior?.foreignHostIds ?? []),
    ...(input.observed?.foreignHostIds ?? []),
  ]) {
    if (!input.lineageHostIds.has(hostId) && hostId !== input.ownerHostId) {
      foreignHostIds.add(hostId);
    }
  }
  return foreignHostIds;
}

function buildChatSwapPolicy(input: {
  readonly chat: TaskMove["chats"][number];
  readonly fromOwner: string | null;
  readonly destinationOwner: string | null;
  readonly targetHostId: string | null;
  readonly ownerHostId: string;
  readonly record: MovedChatRecordPlacement | undefined;
  readonly prior: ChatMoveSwapRecord | undefined;
  readonly observed: ChatMoveHostLineage | undefined;
}): {
  readonly lineageHostIds: ReadonlySet<string>;
  readonly foreignHostIds: ReadonlySet<string>;
  readonly canSwapEntity: (
    hostId: string,
    entityOwnerUserId: string | null,
  ) => boolean;
} {
  const movedOwners = new Set<string>(
    [input.fromOwner, input.destinationOwner].filter(
      (owner): owner is string => owner !== null,
    ),
  );
  const lineageHostIds = collectLineageHostIds({
    chat: input.chat,
    targetHostId: input.targetHostId,
    movedOwners,
    record: input.record,
    prior: input.prior,
    observed: input.observed,
  });
  const foreignHostIds = collectForeignHostIds({
    ownerHostId: input.ownerHostId,
    lineageHostIds,
    prior: input.prior,
    observed: input.observed,
  });
  return {
    lineageHostIds,
    foreignHostIds,
    canSwapEntity: (
      hostId: string,
      entityOwnerUserId: string | null,
    ): boolean => {
      if (hostId === input.ownerHostId) return false;
      if (entityOwnerUserId !== null && movedOwners.size > 0) {
        return movedOwners.has(entityOwnerUserId);
      }
      return !foreignHostIds.has(hostId) && lineageHostIds.has(hostId);
    },
  };
}

function resolveChatMovePlace(input: {
  readonly chat: TaskMove["chats"][number];
  readonly fromOwner: string | null;
  readonly targetHostId: string | null;
  readonly destinationOwner: string | null;
  readonly record: MovedChatRecordPlacement | undefined;
  readonly prior: ChatMoveSwapRecord | undefined;
  readonly observed: ChatMoveHostLineage | undefined;
}): MovedChatPlace | null {
  const {
    chat,
    fromOwner,
    targetHostId,
    destinationOwner,
    record,
    prior,
    observed,
  } = input;
  if (
    record !== undefined &&
    recordProvesDestinationPlacement(
      chat,
      record,
      destinationOwner,
      targetHostId,
    )
  ) {
    const accepted = candidateAdvancesOrConfirmsVerified(record, prior);
    const ownerHostId =
      accepted || prior === undefined || prior.verifiedHostId === null
        ? record.hostId
        : prior.verifiedHostId;
    const verifiedEpoch =
      accepted || prior === undefined || prior.verifiedHostId === null
        ? record.ownerEpoch
        : prior.verifiedEpoch;
    const policy = buildChatSwapPolicy({
      chat,
      fromOwner,
      destinationOwner,
      targetHostId,
      ownerHostId,
      record,
      prior,
      observed,
    });
    return { ownerHostId, verifiedEpoch, behind: false, ...policy };
  }
  if (targetHostId === null) return null;
  if (
    (prior?.verifiedHostId ?? null) !== null ||
    prior?.fallbackApplied === true
  ) {
    return null;
  }
  const policy = buildChatSwapPolicy({
    chat,
    fromOwner,
    destinationOwner,
    targetHostId,
    ownerHostId: targetHostId,
    record,
    prior,
    observed,
  });
  return {
    ownerHostId: targetHostId,
    verifiedEpoch: null,
    behind: true,
    ...policy,
  };
}

function movedChatPlaces(
  epicId: string,
  move: TaskMove,
  tabRecords: MovedChatTabRecords,
  swaps: ReadonlyMap<string, ChatMoveSwapRecord>,
): ReadonlyMap<string, MovedChatPlace> {
  const places = new Map<string, MovedChatPlace>();
  const taskFromOwner = destinationOwnerKeyOf(move.from);
  const destinationOwner = destinationOwnerKeyOf(move.to);
  for (const chat of move.chats) {
    if (chat.state !== "rekeyed") continue;
    const place = resolveChatMovePlace({
      chat,
      fromOwner: chatFromOwnerKey(chat, taskFromOwner),
      targetHostId: move.targetHostId,
      destinationOwner,
      record: tabRecords.placements.get(chat.chatId),
      prior: swaps.get(chatMoveSwapKey(epicId, move.moveId, chat.chatId)),
      observed: tabRecords.hostLineage.get(chat.chatId),
    });
    if (place !== null) places.set(chat.chatId, place);
  }
  return places;
}

function tileOwnerOf(epicId: string, tile: EpicArtifactRef): string | null {
  return (
    tile.ownerUserId ??
    tile.localDraftOwnerUserId ??
    readChatOpenExpectation({
      epicId,
      chatId: tile.id,
      hostId: tile.hostId,
    })?.expected.ownerUserId ??
    null
  );
}

function hasMatchingOpenChatTile(
  state: Pick<EpicCanvasStore, "tabsById" | "canvasByTabId">,
  epicId: string,
  matches: (tile: EpicArtifactRef) => boolean,
): boolean {
  for (const tab of Object.values(state.tabsById)) {
    if (tab?.epicId !== epicId) continue;
    const canvas = state.canvasByTabId[tab.tabId];
    if (canvas === undefined) continue;
    for (const pane of collectPanes(canvas.root)) {
      for (const instanceId of pane.tabInstanceIds) {
        const tile = canvas.tilesByInstanceId[instanceId];
        if (tile?.type === "chat" && matches(tile)) return true;
      }
    }
  }
  return false;
}

export function movedChatTileOffTarget(
  state: Pick<EpicCanvasStore, "tabsById" | "canvasByTabId">,
  epicId: string,
  move: TaskMove,
  tabRecords: MovedChatTabRecords,
): boolean {
  const swaps = useTaskMoveDialogStore.getState().chatMoveSwaps;
  const places = movedChatPlaces(epicId, move, tabRecords, swaps);
  return hasMatchingOpenChatTile(state, epicId, (tile) => {
    const place = places.get(tile.id);
    return (
      place !== undefined &&
      tile.hostId !== place.ownerHostId &&
      place.canSwapEntity(tile.hostId, tileOwnerOf(epicId, tile))
    );
  });
}

function recordBehindSwapState(input: {
  readonly epicId: string;
  readonly moveId: string;
  readonly chatId: string;
  readonly place: MovedChatPlace;
  readonly chatSwapped: boolean;
  readonly hasObservedLineage: boolean;
  readonly recordsLoaded: boolean;
}): void {
  const {
    epicId,
    moveId,
    chatId,
    place,
    chatSwapped,
    hasObservedLineage,
    recordsLoaded,
  } = input;
  const hasWaitingUntaggedTile =
    !recordsLoaded &&
    hasMatchingOpenChatTile(
      useEpicCanvasStore.getState(),
      epicId,
      (tile) =>
        tile.id === chatId &&
        tile.hostId !== place.ownerHostId &&
        tileOwnerOf(epicId, tile) === null,
    );
  const fallbackApplied = chatSwapped && !hasWaitingUntaggedTile;
  if (!fallbackApplied && !hasObservedLineage) return;
  useTaskMoveDialogStore.getState().recordChatMoveSwap(epicId, moveId, chatId, {
    verifiedHostId: null,
    verifiedEpoch: null,
    fallbackApplied,
    lineageHostIds: place.lineageHostIds,
    foreignHostIds: place.foreignHostIds,
  });
}

export function swapMovedTaskTabs(input: {
  readonly epicId: string;
  readonly move: TaskMove;
  readonly titles: ReadonlyMap<string, string>;
  readonly records: ReadonlyMap<string, MovedChatRecordPlacement>;
  readonly hostLineage: ReadonlyMap<string, ChatMoveHostLineage>;
  readonly recordsLoaded: boolean;
}): boolean {
  const { epicId, move, titles, records, hostLineage, recordsLoaded } = input;
  const dialogStore = useTaskMoveDialogStore.getState();
  const destinationOwner = destinationOwnerKeyOf(move.to);
  let swapped = false;
  const releaseTargets = new Map<string, MovedChatSessionReleaseTarget>();
  const places = movedChatPlaces(
    epicId,
    move,
    { placements: records, hostLineage, recordsLoaded },
    dialogStore.chatMoveSwaps,
  );
  for (const chat of move.chats) {
    if (chat.state !== "rekeyed") continue;
    const { chatId } = chat;
    const observed = hostLineage.get(chatId);
    const hasObservedLineage =
      observed !== undefined &&
      (observed.lineageHostIds.size > 0 || observed.foreignHostIds.size > 0);
    const place = places.get(chatId);
    if (place === undefined) {
      if (hasObservedLineage) {
        dialogStore.recordChatMoveSwap(epicId, move.moveId, chatId, {
          verifiedHostId: null,
          verifiedEpoch: null,
          fallbackApplied: false,
          lineageHostIds: observed.lineageHostIds,
          foreignHostIds: observed.foreignHostIds,
        });
      }
      continue;
    }
    const name = titles.get(chatId) ?? displayTitle("", "chat");
    const chatSwapped = replaceMovedChatTabs({
      epicId,
      chatId,
      sourceHostId: null,
      canReplaceTile: (tile) =>
        place.canSwapEntity(tile.hostId, tileOwnerOf(epicId, tile)),
      ownerHostId: place.ownerHostId,
      nextOwnerUserId: destinationOwner,
      name,
    });
    swapped = chatSwapped || swapped;
    if (!place.behind) {
      dialogStore.recordChatMoveSwap(epicId, move.moveId, chatId, {
        verifiedHostId: place.ownerHostId,
        verifiedEpoch: place.verifiedEpoch,
        fallbackApplied: false,
        lineageHostIds: place.lineageHostIds,
        foreignHostIds: place.foreignHostIds,
      });
      releaseTargets.set(chatId, {
        ownerHostId: place.ownerHostId,
        canReleaseSession: place.canSwapEntity,
      });
    } else {
      recordBehindSwapState({
        epicId,
        moveId: move.moveId,
        chatId,
        place,
        chatSwapped,
        hasObservedLineage,
        recordsLoaded,
      });
    }
  }
  releaseMovedChatSessions(epicId, releaseTargets);
  return swapped;
}
