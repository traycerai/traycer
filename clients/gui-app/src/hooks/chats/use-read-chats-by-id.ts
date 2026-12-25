import { useEffect, useState } from "react";
import type { StoreApi } from "zustand";
import {
  CHAT_READ_WAIT_MS,
  chatLookupVerdictOnHost,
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
    const unsubscribeAnswers = store
      .getState()
      .chatRecordListAnswerSequence.subscribe(ask);
    const unsubscribeViewer = subscribeViewerGeneration(ask);
    return () => {
      unsubscribeStore();
      unsubscribeAnswers();
      unsubscribeViewer();
    };
  }, [store, chatIds]);
}

/** What one visit's read settled, and the read it was. */
interface SettledRead {
  readonly store: StoreApi<OpenEpicState>;
  readonly chatId: string;
  readonly boundHostId: string | null;
  readonly visitKey: string | null;
  readonly verdict: ChatLookupVerdict;
}

/**
 * Reads `chatId` by id once while it is given, and returns what that read
 * settled, `null` while it is out or with no chat. One that has not settled
 * within {@link CHAT_READ_WAIT_MS} reads `failed`, as does one a request
 * naming `boundHostId` finds only retracted, which says nothing of that host
 * ({@link chatLookupVerdictOnHost}). It is not asked again while the store,
 * `chatId`, the host and `visitKey` stay the same, so a request reads once
 * per visit, and a new visit never answers with an earlier visit's read.
 */
export function useChatReadOnce(
  store: StoreApi<OpenEpicState> | null,
  chatId: string | null,
  boundHostId: string | null,
  visitKey: string | null,
): ChatLookupVerdict | null {
  const [settled, setSettled] = useState<SettledRead | null>(null);
  useEffect(() => {
    if (store === null || chatId === null) return;
    const wait = new AbortController();
    const settle = (verdict: ChatLookupVerdict): void => {
      setSettled({ store, chatId, boundHostId, visitKey, verdict });
    };
    const timer = window.setTimeout(() => {
      wait.abort();
      settle("failed");
    }, CHAT_READ_WAIT_MS);
    void whenChatLookupSettles(store, chatId, () => false, wait.signal).then(
      (verdict) => {
        if (verdict === null || wait.signal.aborted) return;
        if (chatLookupVerdictOnHost(store, chatId, boundHostId) === "unknown") {
          return;
        }
        window.clearTimeout(timer);
        settle(verdict);
      },
    );
    return () => {
      window.clearTimeout(timer);
      wait.abort();
    };
  }, [store, chatId, boundHostId, visitKey]);
  if (settled === null) return null;
  if (
    settled.store === store &&
    settled.chatId === chatId &&
    settled.boundHostId === boundHostId &&
    settled.visitKey === visitKey
  ) {
    return settled.verdict;
  }
  setSettled(null);
  return null;
}

/**
 * A request's one read by id: of the chat it first names as wanting one
 * (`pendingChatId`), kept for the rest of the request (`requestKey`) on the
 * store that asked, so what that read settled still stands once the chat
 * lands. Leaving the key or replacing the store drops that demand. With no
 * request key, the chat named now is read.
 */
export function useRequestChatRead(
  store: StoreApi<OpenEpicState>,
  requestKey: string | null,
  pendingChatId: string | null,
  boundHostId: string | null,
): ChatLookupVerdict | null {
  const [asked, setAsked] = useState<{
    readonly store: StoreApi<OpenEpicState>;
    readonly requestKey: string;
    readonly chatId: string;
  } | null>(null);
  const askedChatId =
    asked !== null && asked.store === store && asked.requestKey === requestKey
      ? asked.chatId
      : null;
  if (askedChatId === null) {
    if (requestKey !== null && pendingChatId !== null) {
      setAsked({ store, requestKey, chatId: pendingChatId });
    } else if (asked !== null) {
      setAsked(null);
    }
  }
  return useChatReadOnce(
    store,
    askedChatId ?? pendingChatId,
    boundHostId,
    requestKey,
  );
}
