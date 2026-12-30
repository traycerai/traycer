import { create } from "zustand";
import type { HostCommunicationGraphPairPageAnchor } from "@traycer/protocol/host/epic/communication-graph";

export type ConversationReceipt = Extract<
  HostCommunicationGraphPairPageAnchor,
  { kind: "receipt" }
>;

/** The message a conversation tab is to land on, and which open asked. */
export type AgentConversationTarget = {
  readonly messageId: string;
  readonly requestId: number;
} & (ConversationReceipt | { readonly kind?: never });

/**
 * The message each conversation tab was last opened at, by the tab's content
 * id: the receiver's message id a line stands for. View state of this window
 * only. The target stays until the tab lands on it or the reader moves
 * first, so a tab drawn again (a phone switching tabs, a tab the canvas let
 * go of) does not land a second time; an open with no message clears it.
 */
interface AgentConversationFocusState {
  readonly targets: Readonly<Record<string, AgentConversationTarget>>;
  readonly focus: (
    tileId: string,
    target: string | ConversationReceipt | null,
  ) => void;
  /** Drops the target `requestId` asked for, and only that one. */
  readonly finish: (tileId: string, requestId: number) => void;
}

let nextRequestId = 1;

export function nextConversationRequestId(): number {
  return nextRequestId++;
}

export const useAgentConversationFocus = create<AgentConversationFocusState>()(
  (set) => ({
    targets: {},
    focus: (tileId, target) => {
      const requestId = nextConversationRequestId();
      set((state) => {
        const { [tileId]: _dropped, ...rest } = state.targets;
        return {
          targets:
            target === null
              ? rest
              : {
                  ...rest,
                  [tileId]: {
                    ...(typeof target === "string"
                      ? { messageId: target }
                      : target),
                    requestId,
                  },
                },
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
