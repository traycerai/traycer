import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createStore } from "zustand/vanilla";
import { useStore } from "zustand";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { invalidateTaskChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { nextRecordObservation } from "@/lib/chats/record-stream-coverage";
import {
  hasWholeChatList,
  wholeChatListDemand,
} from "@/hooks/chats/use-whole-chat-list-demand";

interface Opening {
  readonly observedAt: number;
  readonly answerSequence: number;
}

const noSession = createStore<OpenEpicState | null>()(() => null);

/** Destructive confirmation uses a whole answer requested since it opened. */
export function useWholeChatListConfirmation(open: boolean): {
  readonly ready: boolean;
  readonly canConfirm: () => boolean;
} {
  const handle = useOpenEpicHandle();
  return useWholeChatListConfirmationFor(handle, open);
}

/** A dialog may own a task other than the one in its React context. */
export function useWholeChatListConfirmationFor(
  handle: OpenEpicStoreHandle | null,
  open: boolean,
): { readonly ready: boolean; readonly canConfirm: () => boolean } {
  const store = handle?.store ?? null;
  const hostId = handle?.hostId ?? null;
  const demand = wholeChatListDemand(store);
  const queryClient = useQueryClient();
  const [confirmation] = useState(() =>
    createStore<Opening | null>()(() => null),
  );
  const opening = useSyncExternalStore(
    confirmation.subscribe,
    confirmation.getState,
    confirmation.getState,
  );
  useLayoutEffect(() => {
    if (!open || store === null || hostId === null) return;
    const state = store.getState();
    const observedAt = nextRecordObservation();
    confirmation.setState({
      observedAt,
      answerSequence: state.chatRecordListAnswerSequence.getState(),
    });
    const release = demand.confirm(observedAt);
    invalidateTaskChatRecords(queryClient, hostId, state.ingestFenceIdentity);
    return () => {
      confirmation.setState(null);
      release();
    };
  }, [confirmation, demand, hostId, open, queryClient, store]);
  const answered = (state: OpenEpicState | null, at: Opening | null) =>
    state !== null &&
    at !== null &&
    demand.answeredAfter(at.observedAt, state.chatRecordListWholeAnswerSeq) &&
    hasWholeChatList(state) &&
    state.chatRecordListWholeAnswerSeq > at.answerSequence;
  const ready = useStore(store ?? noSession, (state) =>
    answered(state, opening),
  );
  return {
    ready: !open || store === null || ready,
    canConfirm: () =>
      open &&
      store !== null &&
      answered(store.getState(), confirmation.getState()),
  };
}
