import { create } from "zustand";

/** The message a conversation tab is to land on, and which open asked. */
export interface AgentConversationTarget {
  readonly messageId: string;
  readonly requestId: number;
}

/**
 * The message each conversation tab was last opened at, by the tab's content
 * id: the receiver's message id a line stands for. View state of this window
 * only. The target stays until the tab lands on it or the reader moves
 * first, so a tab drawn again (a phone switching tabs, a tab the canvas let
 * go of) does not land a second time; an open with no message clears it.
 */
interface AgentConversationFocusState {
  readonly targets: Readonly<Record<string, AgentConversationTarget>>;
  readonly focus: (tileId: string, messageId: string | null) => void;
  /** Drops the target `requestId` asked for, and only that one. */
  readonly finish: (tileId: string, requestId: number) => void;
}

let nextRequestId = 1;

export const useAgentConversationFocus = create<AgentConversationFocusState>()(
  (set) => ({
    targets: {},
    focus: (tileId, messageId) => {
      const requestId = nextRequestId;
      nextRequestId += 1;
      set((state) => {
        const { [tileId]: _dropped, ...rest } = state.targets;
        return {
          targets:
            messageId === null
              ? rest
              : { ...rest, [tileId]: { messageId, requestId } },
        };
      });
    },
    finish: (tileId, requestId) => {
      set((state) => {
        if (state.targets[tileId]?.requestId !== requestId) return state;
        const { [tileId]: _done, ...rest } = state.targets;
        return { targets: rest };
      });
    },
  }),
);
