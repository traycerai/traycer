import { create } from "zustand";
import type { ChatTreeBotPick } from "@/components/epic-canvas/sidebar/chat-tree-bot-scope";

/**
 * What the person chose in the Workers tree's filter row, per task view tab
 * and in memory only: the bot they picked (with the bot that was in front
 * when they picked it) and the "Working" switch. Nothing else writes it but
 * a reveal of a chat the filter hides. Which bot the tree shows is derived
 * from this at each render (`shownTreeBot`).
 */
export interface ChatTreeView {
  readonly pick: ChatTreeBotPick | null;
  readonly working: boolean;
}

const DEFAULT_CHAT_TREE_VIEW: ChatTreeView = { pick: null, working: false };

interface ChatTreeViewState {
  readonly viewByTabId: Readonly<Record<string, ChatTreeView>>;
  readonly pickBot: (tabId: string, pick: ChatTreeBotPick) => void;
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
  pickBot: (tabId, pick) => {
    set((state) => ({
      viewByTabId: {
        ...state.viewByTabId,
        [tabId]: { ...viewOf(state, tabId), pick },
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

export function chatTreeViewOf(tabId: string): ChatTreeView {
  return viewOf(useChatTreeViewStore.getState(), tabId);
}
