import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useStore, type StoreApi } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  useTaskFeedChatIds,
  useTaskPromptAncestors,
  type PromptAncestor,
} from "@/hooks/chats/use-task-feed-chat-ids";
import { useTaskIndicatorChatsDiscovery } from "@/hooks/chats/use-task-indicator-chats-discovery";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  classifiableChat,
  unresolvedTaskChatParent,
} from "@/lib/bots-in-tasks/classify-task-chat";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import {
  attachChatLookupTransport,
  ensureChatAncestorsHeld,
  ensureChatParentsHeld,
  ensureChatsHeld,
  resumeChatLookups,
  type ChatLookupTransport,
} from "@/lib/chats/ensure-chats-held";
import { useServedByCloud } from "@/lib/host/serving-decision";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import { useEpicCanvas } from "@/stores/epics/canvas/canvas-selectors";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  isAgentConversationTileRef,
  type EpicCanvasState,
} from "@/stores/epics/canvas/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

interface ParentAsk {
  readonly chatId: string;
  readonly parentId: string;
}

const NO_IDS: readonly string[] = [];
const NO_PARENT_ASKS: readonly ParentAsk[] = [];

/** What a task with every chat listed watches: nothing, so nothing re-runs. */
const WHOLE_LIST_FACTS: { readonly coverage: "whole" } = Object.freeze({
  coverage: "whole",
});

/**
 * Reads by id the chats a tab's canvas shows and the task does not hold: every
 * chat tile and both agents of a conversation tile, on open, on restore and as
 * tiles are added; and, until the task's list first answers, the parent a held
 * chat's role waits on, since only a mounted surface's list is on its way then.
 * Mounted with the tab's surface, which also sends the reads a surface asks
 * for itself.
 */
export function useTaskSurfaceLookups(tabId: string): void {
  const store = useOpenEpicHandle().store;
  const sender = useChatLookupSender(store);
  const tileIds = useStableIds(tileChatIds(useEpicCanvas(tabId)));
  const parentAsks = useUnresolvedParentAsks(store, false);
  useAskOnLookupFacts(store, sender, tileIds, ensureChatsHeld);
  useAskOnLookupFacts(store, sender, parentAsks, ensureChatParentsHeld);
}

/**
 * Reads by id the chats the task's lists need and the task does not hold:
 * the chats the task's activity, needs-you and notification feeds name, so an
 * archived agent that is working or waits on the person joins the lists built
 * from held chats once read, and the archived agent between a waiting prompt's
 * chat and its bot or thread; the parent a held chat's role waits on; and the
 * chats the hosts a strip listing the task's live agents asks say light an
 * indicator, so an archived agent that failed or waits on the person can show
 * there (`useTaskIndicatorChatsDiscovery`). Run once per task by
 * `TaskLookupOwners`, for as long as a surface of the task is mounted or a
 * strip lists its live agents, and only once the task's list has answered;
 * never for a parked task, since a read opens the task on its host.
 */
export function useTaskLookups(store: StoreApi<OpenEpicState>): void {
  const sender = useChatLookupSender(store);
  const feedIds = useStableIds(useTaskFeedChatIds(store));
  const promptAncestors = useStableList(
    useTaskPromptAncestors(store),
    samePromptAncestor,
  );
  const parentAsks = useUnresolvedParentAsks(store, true);
  const litIds = useTaskIndicatorChatsDiscovery(store);
  useAskOnLookupFacts(store, sender, feedIds, ensureChatsHeld);
  useAskOnLookupFacts(store, sender, litIds, ensureChatsHeld);
  useAskOnLookupFacts(store, sender, promptAncestors, ensureChatAncestorsHeld);
  useAskOnLookupFacts(store, sender, parentAsks, ensureChatParentsHeld);
}

function samePromptAncestor(a: PromptAncestor, b: PromptAncestor): boolean {
  return a.chatId === b.chatId && a.level === b.level;
}

/**
 * Attaches this tab's session as a sender of the task's reads, and names it
 * with the host's version of the list, so a read the host refused for good is
 * asked again only when either changes.
 */
function useChatLookupSender(
  store: StoreApi<OpenEpicState>,
): readonly [ChatLookupTransport, string | null] {
  const client = useEpicSessionHostClient();
  const queryClient = useQueryClient();
  const servedByCloud = useServedByCloud();
  const viewerUserId = useCloudChatViewerId();
  const readiness = useReactiveHostReadiness(client);
  const version = useHostMethodSchemaVersion(
    readiness.hostId,
    "epic.listChatRecords",
  );
  const versionKey =
    version === null
      ? null
      : `${String(version.major)}.${String(version.minor)}`;
  const transport = useMemo(
    () => ({ client, queryClient, servedByCloud, viewerUserId }),
    [client, queryClient, servedByCloud, viewerUserId],
  );
  useEffect(
    () => attachChatLookupTransport(store, transport),
    [store, transport],
  );
  useEffect(() => {
    if (readiness.canExecute) resumeChatLookups(store);
  }, [store, readiness.canExecute, readiness.hostId]);
  useEffect(
    () =>
      subscribeNegotiatedManifests(() => {
        resumeChatLookups(store);
      }),
    [store],
  );
  return useMemo(
    () => [transport, versionKey] as const,
    [transport, versionKey],
  );
}

/**
 * Asks for `wanted` again whenever it or a fact that settles a read moves:
 * the held rows, the removal facts, the list's answers and stream, the
 * viewer, the list's epoch, and the session sending and its host's version.
 * Each ask reads only the ids nothing settles any more. Nothing is asked
 * while every chat is listed.
 */
function useAskOnLookupFacts<T>(
  store: StoreApi<OpenEpicState>,
  sender: unknown,
  wanted: T,
  ask: (store: StoreApi<OpenEpicState>, wanted: T) => void,
): void {
  const facts = useStore(
    store,
    useShallow((state: OpenEpicState) =>
      state.chatListCoverage === "whole"
        ? WHOLE_LIST_FACTS
        : {
            coverage: state.chatListCoverage,
            held: state.chats.allIds,
            absent: state.absentIds,
            retractions: state.chatRetractions,
            deletions: state.confirmedChatDeletions,
            refs: state.chatRecordRefs,
            snapshot: state.chatRecordSnapshotSequence,
            epoch: state.absentIdsGeneration,
          },
    ),
  );
  const answers = store.getState().chatRecordListAnswerSequence;
  // Constant while every chat is listed, so an answer then re-renders nothing.
  const answer = useSyncExternalStore(answers.subscribe, () =>
    facts.coverage === "whole" ? 0 : answers.getState(),
  );
  const viewerGeneration = useSyncExternalStore(
    subscribeViewerGeneration,
    currentViewerGeneration,
  );
  useEffect(() => {
    if (facts.coverage !== "whole") ask(store, wanted);
  }, [ask, store, wanted, facts, answer, sender, viewerGeneration]);
}

/** The chats `canvas`'s open tiles name, each once, sorted. */
function tileChatIds(canvas: EpicCanvasState): readonly string[] {
  const ids = new Set<string>();
  for (const pane of collectPanes(canvas.root)) {
    for (const instanceId of pane.tabInstanceIds) {
      const tile = canvas.tilesByInstanceId[instanceId];
      if (tile === undefined) continue;
      if (tile.type === "chat") {
        ids.add(tile.id);
      } else if (isAgentConversationTileRef(tile)) {
        ids.add(tile.fromChatId);
        ids.add(tile.toChatId);
      }
    }
  }
  return ids.size === 0 ? NO_IDS : [...ids].sort();
}

/**
 * Each held chat whose role waits on a parent the task does not hold, with
 * that parent, as the task panel classifies them, while whether the task's
 * list has answered is `answered`; none while every chat is listed. Asked
 * before that answer by a mounted surface, whose list is on its way, and after
 * it by the task's owner, which no list answer reaches otherwise once the
 * surface is gone.
 */
function useUnresolvedParentAsks(
  store: StoreApi<OpenEpicState>,
  answered: boolean,
): readonly ParentAsk[] {
  const asking = (state: OpenEpicState): boolean =>
    state.chatListCoverage !== "whole" &&
    state.chatRecordListAuthoritative === answered;
  const chats = useStore(store, (state) =>
    asking(state) ? state.chats : null,
  );
  const census = useStore(store, (state) =>
    asking(state) ? taskChatCensus(state) : null,
  );
  const asks = useMemo(() => {
    if (chats === null || census === null) return NO_PARENT_ASKS;
    const found: ParentAsk[] = [];
    for (const chatId of chats.allIds) {
      const parentId = unresolvedTaskChatParent(
        classifiableChat(chats.byId[chatId]),
        census,
      );
      if (parentId !== null) found.push({ chatId, parentId });
    }
    return found;
  }, [chats, census]);
  return useStableList(asks, sameParentAsk);
}

function sameParentAsk(a: ParentAsk, b: ParentAsk): boolean {
  return a.chatId === b.chatId && a.parentId === b.parentId;
}

function useStableIds(ids: readonly string[]): readonly string[] {
  return useStableList(ids, Object.is);
}

/**
 * `list` as the same array while its entries are equal in order, so an
 * unchanged list asks nothing again.
 */
function useStableList<T>(
  list: readonly T[],
  same: (a: T, b: T) => boolean,
): readonly T[] {
  const [stable, setStable] = useState(list);
  const unchanged =
    stable.length === list.length &&
    stable.every((entry, index) => same(entry, list[index]));
  // Taken up during render, as React documents for state that follows a value.
  if (!unchanged) setStable(list);
  return unchanged ? stable : list;
}
