import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useStore, type StoreApi } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  classifiableChat,
  unresolvedTaskChatParent,
} from "@/lib/bots-in-tasks/classify-task-chat";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import {
  attachChatLookupTransport,
  ensureChatsHeld,
  resumeChatLookups,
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

const NO_IDS: readonly string[] = [];

/**
 * Reads by id the chats a tab of the task shows or classifies and the task
 * does not hold: every chat tile and both agents of a conversation tile, on
 * open, on restore and as tiles are added, and the parent a held chat's role
 * waits on. Mounted while the task's session is, and not while it is parked:
 * a read opens the task on its host.
 */
export function useTaskChatLookups(tabId: string): void {
  const store = useOpenEpicHandle().store;
  useChatLookupTransport(store);
  const canvas = useEpicCanvas(tabId);
  useEnsureChatsHeld(store, useStableIds(tileChatIds(canvas)));
  useEnsureChatsHeld(store, useUnresolvedParentIds(store));
}

function useChatLookupTransport(store: StoreApi<OpenEpicState>): void {
  const client = useEpicSessionHostClient();
  const queryClient = useQueryClient();
  const servedByCloud = useServedByCloud();
  const viewerUserId = useCloudChatViewerId();
  const canExecute = useReactiveHostReadiness(client).canExecute;
  useEffect(
    () =>
      attachChatLookupTransport(store, {
        client,
        queryClient,
        servedByCloud,
        viewerUserId,
      }),
    [store, client, queryClient, servedByCloud, viewerUserId],
  );
  useEffect(() => {
    if (canExecute) resumeChatLookups(store);
  }, [store, canExecute]);
  useEffect(
    () =>
      subscribeNegotiatedManifests(() => {
        resumeChatLookups(store);
      }),
    [store],
  );
}

/**
 * Asks for `ids` again whenever a fact that settles a read moves: the held
 * rows, the removal facts, the list's answers and stream, the viewer and the
 * list's epoch. Each ask reads only the ids nothing settles any more.
 */
function useEnsureChatsHeld(
  store: StoreApi<OpenEpicState>,
  ids: readonly string[],
): void {
  const facts = useStore(
    store,
    useShallow((state: OpenEpicState) => ({
      coverage: state.chatListCoverage,
      held: state.chats.allIds,
      absent: state.absentIds,
      retractions: state.chatRetractions,
      refs: state.chatRecordRefs,
      answer: state.chatRecordListAnswerSequence,
      snapshot: state.chatRecordSnapshotSequence,
      epoch: state.absentIdsGeneration,
    })),
  );
  const viewerGeneration = useSyncExternalStore(
    subscribeViewerGeneration,
    currentViewerGeneration,
  );
  useEffect(() => {
    if (facts.coverage === "whole" || ids.length === 0) return;
    ensureChatsHeld(store, ids);
  }, [store, ids, facts, viewerGeneration]);
}

/** The chats `canvas`'s open tiles name, each once, in a stable order. */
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

/** The parents held chats' roles wait on, as the task panel classifies them. */
function useUnresolvedParentIds(
  store: StoreApi<OpenEpicState>,
): readonly string[] {
  const coverage = useStore(store, (state) => state.chatListCoverage);
  const chats = useStore(store, (state) => state.chats);
  const census = useStore(store, taskChatCensus);
  const ids = useMemo(() => {
    if (coverage === "whole") return NO_IDS;
    const parents = new Set<string>();
    for (const id of chats.allIds) {
      const parent = unresolvedTaskChatParent(
        classifiableChat(chats.byId[id]),
        census,
      );
      if (parent !== null) parents.add(parent);
    }
    return [...parents].sort();
  }, [coverage, chats, census]);
  return useStableIds(ids);
}

/** Sorted `ids`, one array per content, so an unchanged set asks nothing. */
function useStableIds(ids: readonly string[]): readonly string[] {
  const key = ids.join("\n");
  return useMemo(() => (key.length === 0 ? NO_IDS : key.split("\n")), [key]);
}
