import { createContext, useContext, useMemo } from "react";
import { assistantRowTurnKey } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { ChatSessionHandleContext } from "@/components/courier/chat-history-fact";
import { forkableAssistantMessageId } from "@/components/epic-canvas/renderers/chat-tile-session-state";
import { startThreadFromThreadMessage } from "@/lib/chats/thread-from-thread-message";
import type { ChatMessage } from "@/stores/composer/chat-store";

/**
 * In a thread, where a thread of the same bot started from a bubble is forked
 * (`startThreadFromThreadMessage`), and the start itself.
 */
export interface CourierSiblingThreads {
  /**
   * By row id: the finished assistant turn a thread started from that row's
   * bubbles is forked through. A row with no entry offers none yet.
   */
  readonly cuts: ReadonlyMap<string, string>;
  /** `text` is the pressed bubble's. */
  readonly start: (assistantMessageId: string, text: string) => void;
}

/** Set around a thread's conversation, `null` around any other chat's. */
export const CourierSiblingThreadsContext =
  createContext<CourierSiblingThreads | null>(null);

export function useCourierSiblingThreads(): CourierSiblingThreads | null {
  return useContext(CourierSiblingThreadsContext);
}

/**
 * Where each bot row of `messages` is cut: at the end of its own turn, once
 * that turn has finished. A turn a steer split into slices finishes on its
 * last slice alone, so every slice of it takes that slice's cut; a turn with a
 * slice still running has none. A person's row has none: which turn answers it
 * is not certain, and the thread from the answer's bubble is the same thread.
 */
export function siblingThreadCuts(
  messages: ReadonlyArray<ChatMessage>,
): Map<string, string> {
  const turnCuts = finishedTurnCuts(messages);
  const cuts = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const turnKey = assistantRowTurnKey(message.id);
    const cut =
      turnKey === null
        ? forkableAssistantMessageId(message)
        : turnCuts.get(turnKey);
    if (cut !== null && cut !== undefined) cuts.set(message.id, cut);
  }
  return cuts;
}

/**
 * By turn: the finished turn's fork boundary, for turns with no slice still
 * running. Only rows whose id names their turn (`assistantRowTurnKey`) are
 * slices of one.
 */
function finishedTurnCuts(
  messages: ReadonlyArray<ChatMessage>,
): Map<string, string> {
  const cuts = new Map<string, string>();
  const running = new Set<string>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const turnKey = assistantRowTurnKey(message.id);
    if (turnKey === null) continue;
    if (message.runState !== null) running.add(turnKey);
    const cut = forkableAssistantMessageId(message);
    if (cut !== null) cuts.set(turnKey, cut);
  }
  for (const turnKey of running) cuts.delete(turnKey);
  return cuts;
}

/**
 * The value around a thread's conversation, `null` around any other chat's.
 * It starts a thread in the workspace the thread's own session is bound to
 * (`ChatSessionHandleContext`), read as the button is pressed.
 */
export function useCourierSiblingThreadsValue(input: {
  readonly taskId: string;
  readonly chatId: string;
  /** The host the thread's tab is bound to. */
  readonly sessionHostId: string | null;
  readonly isThread: boolean;
  readonly messages: ReadonlyArray<ChatMessage>;
}): CourierSiblingThreads | null {
  const { taskId, chatId, sessionHostId, isThread } = input;
  const cuts = useSiblingThreadCuts(isThread, input.messages);
  const handle = useContext(ChatSessionHandleContext);
  return useMemo(() => {
    if (!isThread || sessionHostId === null) return null;
    return {
      cuts,
      start: (assistantMessageId: string, text: string) => {
        startThreadFromThreadMessage({
          taskId,
          chatId,
          hostId: sessionHostId,
          assistantMessageId,
          text,
          worktreeBinding:
            handle !== null && handle.chatId === chatId
              ? handle.store.getState().worktreeBinding
              : null,
        });
      },
    };
  }, [chatId, cuts, handle, isThread, sessionHostId, taskId]);
}

/**
 * {@link siblingThreadCuts} of a thread's `messages`, the same map until a
 * cut changes: the messages change with every streamed word, and the cuts only
 * when a turn finishes, so the bubbles reading them redraw only then.
 */
function useSiblingThreadCuts(
  isThread: boolean,
  messages: ReadonlyArray<ChatMessage>,
): ReadonlyMap<string, string> {
  const key = useMemo(
    () => (isThread ? cutsKey(siblingThreadCuts(messages)) : ""),
    [isThread, messages],
  );
  return useMemo(() => cutsOfKey(key), [key]);
}

// Message ids hold neither.
const CUT = "\t";
const NEXT_ROW = "\n";

function cutsKey(cuts: ReadonlyMap<string, string>): string {
  return Array.from(cuts, ([rowId, cut]) => rowId + CUT + cut).join(NEXT_ROW);
}

function cutsOfKey(key: string): Map<string, string> {
  const cuts = new Map<string, string>();
  if (key.length === 0) return cuts;
  for (const row of key.split(NEXT_ROW)) {
    const at = row.indexOf(CUT);
    cuts.set(row.slice(0, at), row.slice(at + 1));
  }
  return cuts;
}
