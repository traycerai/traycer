import { useEffect, useMemo, useRef } from "react";
import {
  useQueries,
  useQueryClient,
  type Query,
  type QueryClient,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useStore, type StoreApi } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { HostRequestControlFlowError } from "@traycer-clients/shared/host-client/host-request-coordinator";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  HostRpcError,
  isTransientHostRpcFailure,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostNotificationsTaskIndicatorChatsResponse } from "@traycer/protocol/host/notifications/contracts";
import type { TaskHostRow } from "@traycer/protocol/host/task-host-summary";
import type { HostRpcRegistry } from "@/lib/host";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useAddressableHostId } from "@/hooks/host/use-addressable-host-id";
import { useCurrentTaskHosts } from "@/hooks/epic/use-task-hosts-query";
import {
  hostQueryOptions,
  type HostRequestSpec,
} from "@/hooks/host/use-host-queries";
import {
  isLeaseDead,
  useFleetHostReach,
  type FleetHostReach,
} from "@/hooks/notifications/use-fleet-host-reach";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  readTaskDiscoveryDemand,
  useTaskDiscoveryDemand,
  type TaskDiscoveryDemand,
} from "@/lib/chats/activity-discovery-demand";
import { notificationsQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { chatRecordRefRemovedFromHost } from "@/stores/epics/open-epic/chat-record-refs";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { readEffectiveHostIdSnapshot } from "@/stores/host/selection-authority-store";

const NO_IDS: readonly string[] = [];

/**
 * More hosts than this that can answer, and the task asks none of them:
 * asking only some would read as every lit chat when it is not.
 */
export const TASK_INDICATOR_DISCOVERY_MAX_ORIGINS = 16;

/** Transient failures one host's read retries before it stays unknown. */
const TRANSIENT_RETRIES = 3;

type DiscoveryResponse = HostNotificationsTaskIndicatorChatsResponse;
type DiscoveryRequest = HostRequestSpec<
  HostRpcRegistry,
  "host.notifications.taskIndicatorChats"
>;

/**
 * The chats of `store`'s task that its hosts say light an indicator, for a
 * read by id to bring in: an archived agent waiting on the person or failed
 * unread is otherwise held by no list a strip shows. Each id is a hint; only
 * the per-chat indicators that read the chat once held decide what shows.
 *
 * Asked only while the task's session is live, its list covers unarchived
 * chats only and has answered, a viewer is signed in, and a mounted strip
 * lists the task's live agents (`useTaskDiscoveryDemand`), and only of the
 * hosts that strip's indicator scopes ask: the task's tab hosts, those of the
 * held chats, and the hosts `epic.listTaskHosts` names, which include hosts
 * whose only chats are archived (`useCurrentTaskHosts`).
 * A host this window cannot ask for the viewer (no requester, not ready, a
 * dead lease, unreachable) is left out until it can be asked; it could not
 * light a chat either. The viewer, the host's session and whether a strip
 * still asks the host are read again as each read goes out and when its
 * answer arrives. A host that answers `overflow`, refuses the
 * method or fails adds nothing, and the others' answers still count.
 *
 * One read per viewer, host and task, shared by every tab of the task. It is
 * not polled: the notification-indicator invalidations re-ask it with the
 * per-chat indicators; it goes stale as soon as no tab reads it, so the next
 * read after a gap asks again; and a host other than the selected one is
 * asked again when the task's chats held on it change for a reason of their
 * own (`useAskAgainOnHeldChange`).
 */
export function useTaskIndicatorChatsDiscovery(
  store: StoreApi<OpenEpicState>,
): readonly string[] {
  const epicId = useStore(store, (state) => state.epicId);
  const listed = useStore(store, liveListOfUnarchivedOnly);
  const demand = useTaskDiscoveryDemand(listed ? epicId : null);
  const viewerUserId = useCloudChatViewerId();
  const active = demand !== null && viewerUserId.length > 0;
  const heldHostIds = useStore(
    store,
    useShallow((state: OpenEpicState) =>
      active ? hostIdsOfHeldChats(state) : NO_IDS,
    ),
  );
  const { hosts: listedHosts, now: listedHostsNow } = useCurrentTaskHosts(
    useEpicSessionHostClient(),
    epicId,
    active,
  );
  const originIds = useStableValue(
    useMemo(
      () =>
        active ? discoveryOrigins(demand, heldHostIds, listedHosts) : NO_IDS,
      [active, demand, heldHostIds, listedHosts],
    ),
    sameIds,
  );
  const { hosts: reach } = useFleetHostReach(originIds);
  const queryClient = useQueryClient();
  const { queries, hostIds } = useMemo(() => {
    const askable = originIds.flatMap((hostId, index) => {
      const host = reach[index];
      return host.client !== null && canAsk(host, viewerUserId)
        ? [{ hostId, client: host.client, readiness: host.readiness }]
        : [];
    });
    if (askable.length > TASK_INDICATOR_DISCOVERY_MAX_ORIGINS) {
      return { queries: [], hostIds: NO_IDS };
    }
    const request: DiscoveryRequest = {
      method: "host.notifications.taskIndicatorChats",
      params: { epicId },
    };
    const isOriginNow = (hostId: string): boolean => {
      const state = store.getState();
      const demandNow = liveListOfUnarchivedOnly(state)
        ? readTaskDiscoveryDemand(state.epicId)
        : null;
      if (demandNow === null) return false;
      return discoveryOrigins(
        demandNow,
        hostIdsOfHeldChats(state),
        listedHostsNow(),
      ).includes(hostId);
    };
    const options = askable.map(({ hostId, client, readiness }) => {
      // The key names this viewer, and the host answers as whoever its
      // requester is signed in as when the read goes out.
      const asViewer = (): boolean =>
        useAuthStore.getState().contextMetadata?.userId === viewerUserId &&
        readHostReadiness(client).requestContextUserId === viewerUserId;
      // An invalidation or a scheduled retry can run after what this render
      // read has moved on: the account, the host's session, or whether a
      // strip still asks this host. All of it is read again as the read goes
      // out and when its answer arrives.
      const stillAsked = (): boolean =>
        asViewer() &&
        readHostReadiness(client).canExecute &&
        !isLeaseDead(hostId) &&
        isOriginNow(hostId);
      return hostQueryOptions(
        {
          client,
          requests: [request],
          cacheKeyIdentity:
            notificationsQueryKeys.indicatorIdentity(viewerUserId),
          preflight: () => {
            if (!stillAsked()) throw readNoLongerAsked();
          },
          options: {
            enabled: asViewer,
            // Current until an invalidation, or until no tab reads it
            // (`installTaskIndicatorChatsGapRule`): a read after a gap, or of
            // a host that comes back, asks again.
            staleTime: Infinity,
            retry: (failureCount, error) =>
              failureCount < TRANSIENT_RETRIES &&
              isTransientHostRpcFailure(error),
          },
          mapResponse: (answer) => {
            if (stillAsked()) return answer.response;
            // Dropped whole, so another viewer's answer is never kept under
            // this viewer's key, nor an answer from a host no strip asks.
            void answer.queryClient.cancelQueries(
              { queryKey: answer.queryKey, exact: true },
              { revert: true, silent: true },
            );
            throw new HostRequestControlFlowError("authority-superseded");
          },
        },
        request,
        { readiness, servedByCloud: false },
        queryClient,
      );
    });
    return { queries: options, hostIds: askable.map(({ hostId }) => hostId) };
  }, [
    originIds,
    reach,
    viewerUserId,
    epicId,
    store,
    listedHostsNow,
    queryClient,
  ]);
  const selectedHostId = useAddressableHostId();
  const watched = useMemo(
    () =>
      queries.flatMap((query, index) =>
        hostIds[index] === selectedHostId
          ? []
          : [{ hostId: hostIds[index], queryKey: query.queryKey }],
      ),
    [queries, hostIds, selectedHostId],
  );
  useAskAgainOnHeldChange(store, watched, queryClient);
  return useQueries({ queries, combine: exactLitChatIds });
}

interface WatchedOrigin {
  readonly hostId: string;
  readonly queryKey: QueryKey;
}

/**
 * A host's held chats, each with whether it is the task's own: it arrived
 * listed by the list or the stream, or as a creation this session holds open,
 * or has been listed unarchived since. A chat stays its own while it stays
 * held.
 */
type HeldChats = ReadonlyMap<string, boolean>;

/** A held chat as it stands. */
interface HeldNow {
  /** It would arrive as the task's own: listed, or being created. */
  readonly own: boolean;
  /** Listed and unarchived, as only one of the list's own chats is. */
  readonly unarchivedListed: boolean;
}

/** What a host's read was last checked against. */
interface HeldWatch {
  /** The list's viewer generation the chats below belong to. */
  readonly generation: number;
  readonly held: HeldChats;
  /** Its held chats changed after its read went out. */
  readonly owed: boolean;
}

/**
 * Asks a host again when the task's chats held on it change for a reason of
 * their own after its read went out, where a list of every chat would have
 * re-read those chats' indicators. No poll re-asks a host other than the
 * selected one, so a fork notice on an archived chat there otherwise stays
 * unseen until something else invalidates the read.
 *
 * A reason of their own is one of the task's own chats coming to be held or
 * leaving, archived or deleted, or any held chat deleted, retracted or now
 * held from another host. A chat read by id arrives as none of the task's own,
 * and a snapshot that drops it deletes nothing, so neither this discovery's
 * reads nor any other asks again; nor does what a row says. A chat read by id
 * that comes to be listed unarchived becomes the task's own without asking,
 * as a list of every chat held it all along.
 *
 * One read per host at a time: a read that starts takes in every change so
 * far and asks nothing itself, a change while it is out asks once more when
 * it settles, and every change until then joins that one. A host that has not
 * answered yet is left to its first read, and one that refuses the method for
 * good is not asked again.
 */
function useAskAgainOnHeldChange(
  store: StoreApi<OpenEpicState>,
  watched: ReadonlyArray<WatchedOrigin>,
  queryClient: QueryClient,
): void {
  const watches = useRef(new Map<string, HeldWatch>());
  useEffect(() => {
    const held = watches.current;
    const origins = watched.map((origin) => ({
      ...origin,
      hash: queryClient.defaultQueryOptions({ queryKey: origin.queryKey })
        .queryHash,
    }));
    const live = new Set(origins.map(({ hash }) => hash));
    for (const hash of [...held.keys()]) {
      if (!live.has(hash)) held.delete(hash);
    }
    if (origins.length === 0) return undefined;
    const hostIds = new Set(origins.map(({ hostId }) => hostId));
    let disposed = false;
    let scheduled = false;
    const askOwed = (): void => {
      // The selection can move before this effect re-runs.
      const selected = readEffectiveHostIdSnapshot();
      for (const origin of origins) {
        const watch = held.get(origin.hash);
        if (watch === undefined || !watch.owed) continue;
        const query = queryClient.getQueryCache().get(origin.hash);
        if (query?.state.fetchStatus === "fetching") continue;
        held.set(origin.hash, { ...watch, owed: false });
        if (origin.hostId === selected || !mayAskAgain(query)) continue;
        void queryClient.invalidateQueries(
          { queryKey: origin.queryKey, exact: true },
          { cancelRefetch: false },
        );
      }
    };
    /** `started` is the read that just went out, which owes nothing yet. */
    const takeIn = (started: string | null): void => {
      const state = store.getState();
      const generation = state.chatRecordRefs.viewerGeneration;
      const heldNow = heldChatsByHost(state, hostIds);
      for (const origin of origins) {
        const watch = held.get(origin.hash);
        const current = watch?.generation === generation ? watch : undefined;
        const now = asArrived(current?.held, heldNow.get(origin.hostId));
        const owed =
          current !== undefined &&
          origin.hash !== started &&
          (current.owed ||
            heldChanged(current.held, now, state, origin.hostId));
        held.set(origin.hash, { generation, held: now, owed });
      }
    };
    const observe = (): void => {
      scheduled = false;
      if (disposed) return;
      takeIn(null);
      askOwed();
    };
    observe();
    const stopStore = store.subscribe((state, previous) => {
      if (
        scheduled ||
        (state.chats === previous.chats &&
          state.chatRecordRefs === previous.chatRecordRefs)
      ) {
        return;
      }
      scheduled = true;
      queueMicrotask(observe);
    });
    const stopCache = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || !live.has(event.query.queryHash)) return;
      // Either edge takes in a change still queued: a read that starts is
      // asked after it, and one that settles owes the read after it. A start
      // asks nothing, since it can be one of a batch that is starting the
      // other hosts' reads too.
      const { type } = event.action;
      if (type === "fetch") takeIn(event.query.queryHash);
      else if (type === "success" || type === "error") observe();
    });
    return () => {
      disposed = true;
      stopStore();
      stopCache();
    };
  }, [store, watched, queryClient]);
}

/**
 * Answered, or failed in a way that a new read may not repeat: not a refusal
 * of the method, which lasts.
 */
function mayAskAgain(query: Query | undefined): boolean {
  if (query === undefined) return false;
  const { status, error } = query.state;
  if (status === "success") return true;
  return (
    status === "error" &&
    !(error instanceof HostRpcError && isUnservedMethodCode(error.code))
  );
}

/**
 * Each of `hostIds`' held chats of the task, as they stand. A chat is listed
 * by a reference row the list or the stream wrote, never by one only a read
 * by id wrote, so such a read brings no chat in as the task's own.
 */
function heldChatsByHost(
  state: OpenEpicState,
  hostIds: ReadonlySet<string>,
): ReadonlyMap<string, ReadonlyMap<string, HeldNow>> {
  const listed = new Map<string, Set<string>>();
  for (const ref of Object.values(state.chatRecordRefs.byKey)) {
    if (ref.readById !== null || !hostIds.has(ref.hostId)) continue;
    const ids = listed.get(ref.hostId) ?? new Set<string>();
    ids.add(ref.chatId);
    listed.set(ref.hostId, ids);
  }
  const creating = new Set(state.recordStandIns.pendingChatIds);
  const byHost = new Map<string, Map<string, HeldNow>>();
  for (const chatId of state.chats.allIds) {
    if (!Object.hasOwn(state.chats.byId, chatId)) continue;
    const { hostId, archivedAt } = state.chats.byId[chatId];
    if (hostId === null || !hostIds.has(hostId)) continue;
    const chats = byHost.get(hostId) ?? new Map<string, HeldNow>();
    const isListed = listed.get(hostId)?.has(chatId) === true;
    chats.set(chatId, {
      own: creating.has(chatId) || isListed,
      unarchivedListed: isListed && archivedAt === null,
    });
    byHost.set(hostId, chats);
  }
  return byHost;
}

/**
 * The chats held now: one that arrives is the task's own as it stands, and
 * one held before stays what it was unless it is now listed unarchived.
 */
function asArrived(
  before: HeldChats | undefined,
  now: ReadonlyMap<string, HeldNow> | undefined,
): HeldChats {
  const held = new Map<string, boolean>();
  for (const [chatId, { own, unarchivedListed }] of now ??
    new Map<string, HeldNow>()) {
    const was = before?.get(chatId);
    held.set(chatId, was === undefined ? own : was || unarchivedListed);
  }
  return held;
}

/**
 * Whether a host's held chats changed for a reason of their own. A chat read
 * by id comes and goes with the reads and the list's snapshots, and counts
 * only when it is deleted, retracted or moved.
 */
function heldChanged(
  before: HeldChats,
  now: HeldChats,
  state: OpenEpicState,
  hostId: string,
): boolean {
  for (const [chatId, own] of now) {
    if (own && !before.has(chatId)) return true;
  }
  for (const [chatId, own] of before) {
    if (!now.has(chatId) && (own || leftHost(state, chatId, hostId))) {
      return true;
    }
  }
  return false;
}

/** A chat no longer held from `hostId` was deleted, retracted or moved. */
function leftHost(
  state: OpenEpicState,
  chatId: string,
  hostId: string,
): boolean {
  return (
    (Object.hasOwn(state.chatRetractions, chatId) &&
      Object.hasOwn(state.chatRetractions[chatId], hostId)) ||
    chatRecordRefRemovedFromHost(state.chatRecordRefs, chatId, hostId) ||
    state.confirmedChatDeletions.some(
      (deletion) =>
        deletion.chatId === chatId && deletion.originHostId === hostId,
    ) ||
    Object.hasOwn(state.chats.byId, chatId)
  );
}

/**
 * The task's session has not ended, and its list covers unarchived chats only
 * and has answered. An ended store keeps its list while its tabs detach.
 */
function liveListOfUnarchivedOnly(state: OpenEpicState): boolean {
  return (
    !state.writeSessionEnded &&
    state.chatListCoverage !== "whole" &&
    state.chatRecordListAuthoritative
  );
}

/**
 * The hosts a strip asks about the task's chats: its tab hosts, those of the
 * held chats and the hosts the inventory names.
 */
function discoveryOrigins(
  demand: TaskDiscoveryDemand,
  heldHostIds: readonly string[],
  listedHosts: ReadonlyArray<TaskHostRow> | undefined,
): readonly string[] {
  const ids = new Set([...demand.tabHostIds, ...heldHostIds]);
  for (const host of listedHosts ?? []) ids.add(host.hostId);
  return ids.size === 0 ? NO_IDS : [...ids].sort();
}

/**
 * Refuses a read, with nothing sent, whose host the strip no longer asks as
 * this viewer. Not transient, so it also ends a retry episode.
 */
function readNoLongerAsked(): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message:
      "This host is no longer asked for the task's lit chats, so the read was not sent.",
    requestId: "client-pre-flight",
    method: "host.notifications.taskIndicatorChats",
    fatalDetails: null,
  });
}

/**
 * Whether this window can ask `host` for `viewerUserId`: a requester that is
 * ready as that viewer, a live lease and a reachable host.
 */
function canAsk(host: FleetHostReach, viewerUserId: string): boolean {
  return (
    host.readiness.canExecute &&
    host.readiness.requestContextUserId === viewerUserId &&
    !host.dead &&
    host.reachable
  );
}

function hostIdsOfHeldChats(state: OpenEpicState): readonly string[] {
  const hostIds = new Set<string>();
  for (const chatId of state.chats.allIds) {
    const hostId = Object.hasOwn(state.chats.byId, chatId)
      ? state.chats.byId[chatId].hostId
      : null;
    if (hostId !== null) hostIds.add(hostId);
  }
  return hostIds.size === 0 ? NO_IDS : [...hostIds].sort();
}

/**
 * Every id a host answered exactly, each once. An answer counts only while it
 * is current: not re-asked, not refused, and with no failure since, even
 * when the cache still holds what came before.
 */
function exactLitChatIds(
  results: Array<UseQueryResult<DiscoveryResponse, HostRpcError>>,
): readonly string[] {
  const ids = new Set<string>();
  for (const result of results) {
    const { data } = result;
    if (
      data === undefined ||
      data.kind !== "chats" ||
      result.error !== null ||
      result.isFetching ||
      result.isStale
    ) {
      continue;
    }
    for (const chatId of data.chatIds) ids.add(chatId);
  }
  return ids.size === 0 ? NO_IDS : [...ids].sort();
}

function sameIds(
  left: ReadonlyArray<string>,
  right: ReadonlyArray<string>,
): boolean {
  return (
    left.length === right.length &&
    left.every((id, index) => id === right[index])
  );
}
