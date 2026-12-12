import { create } from "zustand";

/**
 * What the person chose in the Workers tree's filter row, per task view tab
 * and in memory only (a reload starts over): the bot they picked and the
 * "Working" switch.
 *
 * `pick` is `null` until they pick: the tree then follows the bot whose chat
 * is in front. Once they pick a bot or "All bots" (`bot: null`), or reveal a
 * chat in the tree (which picks "All bots"), the pick stays until they change
 * it. Which bot the tree shows is derived from this at each render
 * (`shownTreeBot`).
 */
export interface ChatTreeView {
  readonly pick: ChatTreePick | null;
  readonly working: boolean;
}

/** A bot the person picked, or every bot (`bot` null). */
export interface ChatTreePick {
  readonly bot: string | null;
}

const DEFAULT_CHAT_TREE_VIEW: ChatTreeView = { pick: null, working: false };

interface ChatTreeViewState {
  readonly viewByTabId: Readonly<Record<string, ChatTreeView>>;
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
  pickBot: (tabId, bot) => {
    set((state) => ({
      viewByTabId: {
        ...state.viewByTabId,
        [tabId]: { ...viewOf(state, tabId), pick: { bot } },
      },
    }));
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
