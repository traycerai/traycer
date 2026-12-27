import { createContext, use } from "react";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ChatsSlice } from "@/stores/epics/open-epic/types";

/**
 * The task's chat rows as one open chat's tile reads them. A list answer that
 * leaves the open chat out does not say the chat is gone: only its retraction,
 * or its own session closing, does. Until one of those, the tile reads the
 * chat as it was last listed, among the rows the task has now.
 */
export interface OpenChatRows {
  /** `state`, with the chat's row added while it lacks it. Stable per `state`. */
  readonly read: (state: OpenEpicState) => OpenEpicState;
  /**
   * Whether these are the task's chats before its own list is in: they are
   * drawn as that list will have them, and nothing changes one of them yet.
   */
  readonly aheadOfList: boolean;
}

/** `null` outside an open chat's tile, and once that chat's session closed. */
export const OpenChatRowsContext = createContext<OpenChatRows | null>(null);

/** Whether the task's chats are drawn here before its own list of them is in. */
export function useChatsDrawnAhead(): boolean {
  return use(OpenChatRowsContext)?.aheadOfList === true;
}

/**
 * `chats` with `chatId`'s row from `listed`, and its bot's where it is a thread
 * and `chats` lacks the bot too: a thread is one only beside its bot's row.
 */
function withListedChat(
  chats: ChatsSlice,
  listed: ChatsSlice,
  chatId: string,
): ChatsSlice {
  const chat = listed.byId[chatId];
  const byId = { ...chats.byId, [chatId]: chat };
  const allIds = [...chats.allIds, chatId];
  const botId = chat.threadOf;
  if (
    botId !== undefined &&
    !Object.hasOwn(byId, botId) &&
    Object.hasOwn(listed.byId, botId)
  ) {
    byId[botId] = listed.byId[botId];
    allIds.push(botId);
  }
  return { byId, allIds };
}

export function createOpenChatRows(chatId: string): OpenChatRows {
  let listed: ChatsSlice | null = null;
  let filled: { readonly from: ChatsSlice; readonly to: ChatsSlice } | null =
    null;
  let last: {
    readonly from: OpenEpicState;
    readonly to: OpenEpicState;
  } | null = null;

  function resolve(state: OpenEpicState): OpenEpicState {
    const { chats } = state;
    if (Object.hasOwn(chats.byId, chatId)) {
      // A creation's stand-in is no answer of the list: it goes with a create
      // that failed.
      listed = state.recordStandIns.pendingChatIds.includes(chatId)
        ? null
        : chats;
      filled = null;
      return state;
    }
    if (Object.hasOwn(state.chatRetractions, chatId)) listed = null;
    if (listed === null) return state;
    if (filled === null || filled.from !== chats) {
      filled = { from: chats, to: withListedChat(chats, listed, chatId) };
    }
    return { ...state, chats: filled.to };
  }

  return {
    aheadOfList: false,
    read(state) {
      if (last === null || last.from !== state) {
        last = { from: state, to: resolve(state) };
      }
      return last.to;
    },
  };
}
