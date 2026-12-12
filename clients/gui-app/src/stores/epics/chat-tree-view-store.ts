import { create } from "zustand";

/**
 * The Workers tree's bot filter and "Working" switch, per task view tab and in
 * memory only: a reload starts on the bot in front again, with every worker
 * shown.
 *
 * The filter follows the bot the person is in. `followed` is the last bot
 * whose chat (its own, a thread's or a worker's) was in front. A bot picked by
 * hand, or "All bots", is `pick`, which remembers the bot followed when it
 * was made: it holds while the person stays in that bot's chats or leaves the
 * task's chats altogether, and gives way the moment a chat of a different bot
 * comes to the front.
 */
export interface ChatTreeView {
  readonly followed: string | null;
  readonly pick: ChatTreeBotPick | null;
  readonly working: boolean;
}

interface ChatTreeBotPick {
  /** The bot picked, `null` for every bot. */
  readonly bot: string | null;
  /** The bot followed when the pick was made. */
  readonly anchor: string | null;
}

const DEFAULT_CHAT_TREE_VIEW: ChatTreeView = {
  followed: null,
  pick: null,
  working: false,
};

interface ChatTreeViewState {
  readonly viewByTabId: Readonly<Record<string, ChatTreeView>>;
  /**
   * The panel opened with a chat of `bot` in front (`null`: none): it follows
   * that bot, and a pick made before it opened is dropped.
   */
  readonly followFront: (tabId: string, bot: string | null) => void;
  /** A chat of `bot` came to the front of `tabId`'s canvas. */
  readonly noteFrontBot: (tabId: string, bot: string) => void;
  readonly pickBot: (tabId: string, bot: string | null) => void;
  readonly setWorking: (tabId: string, working: boolean) => void;
}

function viewOf(
  state: Pick<ChatTreeViewState, "viewByTabId">,
  tabId: string,
): ChatTreeView {
  return state.viewByTabId[tabId] ?? DEFAULT_CHAT_TREE_VIEW;
}

export const useChatTreeViewStore = create<ChatTreeViewState>()((set) => ({
  viewByTabId: {},
  followFront: (tabId, bot) => {
    set((state) => {
      const view = viewOf(state, tabId);
      const followed = bot ?? view.followed;
      if (view.pick === null && view.followed === followed) return state;
      return {
        viewByTabId: {
          ...state.viewByTabId,
          [tabId]: { ...view, followed, pick: null },
        },
      };
    });
  },
  noteFrontBot: (tabId, bot) => {
    set((state) => {
      const view = viewOf(state, tabId);
      const pick =
        view.pick !== null && view.pick.anchor !== bot ? null : view.pick;
      if (view.followed === bot && pick === view.pick) return state;
      return {
        viewByTabId: {
          ...state.viewByTabId,
          [tabId]: { ...view, followed: bot, pick },
        },
      };
    });
  },
  pickBot: (tabId, bot) => {
    set((state) => {
      const view = viewOf(state, tabId);
      return {
        viewByTabId: {
          ...state.viewByTabId,
          [tabId]: { ...view, pick: { bot, anchor: view.followed } },
        },
      };
    });
  },
  setWorking: (tabId, working) => {
    set((state) => {
      const view = viewOf(state, tabId);
      if (view.working === working) return state;
      return {
        viewByTabId: { ...state.viewByTabId, [tabId]: { ...view, working } },
      };
    });
  },
}));

export function useChatTreeView(tabId: string): ChatTreeView {
  return useChatTreeViewStore((state) => viewOf(state, tabId));
}

/** The bot the tree shows: the hand pick while it holds, else the bot followed. */
export function chatTreeViewBot(view: ChatTreeView): string | null {
  return view.pick === null ? view.followed : view.pick.bot;
}
