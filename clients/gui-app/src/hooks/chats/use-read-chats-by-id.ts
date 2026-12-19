import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { StoreApi } from "zustand";
import {
  chatLookupVerdict,
  ensureChatsHeld,
  subscribeChatLookupVerdicts,
  type ChatLookupVerdict,
} from "@/lib/chats/ensure-chats-held";
import { subscribeViewerGeneration } from "@/stores/auth/viewer-generation";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/**
 * Reads `chatIds` by id through the task's shared reader while the task does
 * not hold them and nothing settles them, asking again whenever its store or
 * the viewer moves, so a read that failed is asked again once the list next
 * answers. Nothing is read while every chat is listed, nor with no task.
 * `chatIds` keeps its identity while unchanged.
 */
export function useReadChatsById(
  store: StoreApi<OpenEpicState> | null,
  chatIds: readonly string[],
): void {
  useEffect(() => {
    if (store === null || chatIds.length === 0) return;
    const ask = (): void => {
      if (store.getState().chatListCoverage === "whole") return;
      ensureChatsHeld(store, chatIds);
    };
    ask();
    const unsubscribeStore = store.subscribe(ask);
    const unsubscribeViewer = subscribeViewerGeneration(ask);
    return () => {
      unsubscribeStore();
      unsubscribeViewer();
    };
  }, [store, chatIds]);
}

/** {@link chatLookupVerdict} of `chatId` in the task, kept current; `null` with neither. */
export function useChatLookupVerdict(
  store: StoreApi<OpenEpicState> | null,
  chatId: string | null,
): ChatLookupVerdict | null {
  const subscribe = useCallback(
    (listener: () => void) =>
      store === null
        ? noSubscription
        : subscribeChatLookupVerdicts(store, listener),
    [store],
  );
  const read = useCallback(
    () =>
      store === null || chatId === null
        ? null
        : chatLookupVerdict(store, chatId),
    [store, chatId],
  );
  return useSyncExternalStore(subscribe, read, read);
}

function noSubscription(): void {}
