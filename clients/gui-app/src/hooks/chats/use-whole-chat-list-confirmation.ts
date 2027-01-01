import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createStore } from "zustand/vanilla";
import { useEpicStore } from "@/hooks/use-epic-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { invalidateTaskChatRecords } from "@/hooks/chats/use-epic-chat-records";
import {
  hasWholeChatList,
  wholeChatListDemand,
} from "@/hooks/chats/use-whole-chat-list-demand";

function answeredAfter(state: OpenEpicState, after: number | null): boolean {
  return (
    after !== null &&
    hasWholeChatList(state) &&
    state.chatRecordListWholeAnswerSeq > after
  );
}

/** Destructive confirmation can only use a whole answer applied since it opened. */
export function useWholeChatListConfirmation(open: boolean): {
  readonly ready: boolean;
  readonly canConfirm: () => boolean;
} {
  const { hostId, store } = useOpenEpicHandle();
  const queryClient = useQueryClient();
  const [confirmation] = useState(() =>
    createStore<number | null>()(() => null),
  );
  const after = useSyncExternalStore(
    confirmation.subscribe,
    confirmation.getState,
    confirmation.getState,
  );
  useLayoutEffect(() => {
    if (!open) return;
    const state = store.getState();
    confirmation.setState(state.chatRecordListAnswerSequence.getState());
    const release = wholeChatListDemand(store).confirm();
    invalidateTaskChatRecords(queryClient, hostId, state.ingestFenceIdentity);
    return () => {
      confirmation.setState(null);
      release();
    };
  }, [confirmation, hostId, open, queryClient, store]);
  const ready = useEpicStore((state) => !open || answeredAfter(state, after));
  return {
    ready,
    canConfirm: () =>
      open && answeredAfter(store.getState(), confirmation.getState()),
  };
}
