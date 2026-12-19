import { useEffect, useState } from "react";
import type { StoreApi } from "zustand";
import {
  CHAT_READ_WAIT_MS,
  ensureChatsHeld,
  whenChatLookupSettles,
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

interface SettledRead {
  readonly store: StoreApi<OpenEpicState>;
  readonly chatId: string;
  readonly verdict: ChatLookupVerdict;
}

/**
 * Reads `chatId` by id once while it is given, and returns what that read
 * settled, `null` while it is out or with no chat. One that has not settled
 * within {@link CHAT_READ_WAIT_MS} reads `failed`. It is not asked again
 * while the store and `chatId` stay the same, so a request that mounts it
 * reads once per visit.
 */
export function useChatReadOnce(
  store: StoreApi<OpenEpicState> | null,
  chatId: string | null,
): ChatLookupVerdict | null {
  const [settled, setSettled] = useState<SettledRead | null>(null);
  useEffect(() => {
    if (store === null || chatId === null) return;
    const wait = new AbortController();
    const timer = window.setTimeout(() => {
      wait.abort();
      setSettled({ store, chatId, verdict: "failed" });
    }, CHAT_READ_WAIT_MS);
    void whenChatLookupSettles(store, chatId, () => false, wait.signal).then(
      (verdict) => {
        if (verdict === null) return;
        window.clearTimeout(timer);
        setSettled({ store, chatId, verdict });
      },
    );
    return () => {
      window.clearTimeout(timer);
      wait.abort();
    };
  }, [store, chatId]);
  return settled !== null &&
    settled.store === store &&
    settled.chatId === chatId
    ? settled.verdict
    : null;
}
