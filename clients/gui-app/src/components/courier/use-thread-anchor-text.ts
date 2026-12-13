import { useCallback, useSyncExternalStore } from "react";
import type { OpenMessage } from "@traycer/protocol/persistence/epic/open-harness-records";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";

/** Where a thread branched from: its bot's chat and the message there. */
export interface ThreadAnchorSource {
  readonly taskId: string;
  readonly botChatId: string;
  readonly botHostId: string | null;
  /**
   * `null` for a fresh thread, which has no anchor, and for a thread whose
   * starting message was removed: its id may name a replacement now.
   */
  readonly anchorMessageId: string | null;
}

/**
 * The text of the bot message a thread branched from, while the bot's own
 * conversation is open in this window and holds that message; `null`
 * otherwise.
 */
export function useThreadAnchorText(source: ThreadAnchorSource): string | null {
  const { anchorMessageId } = source;
  const handle = useExistingChatSessionHandle(
    source.taskId,
    source.botChatId,
    source.botHostId,
  );
  const subscribe = useCallback(
    (listener: () => void) =>
      handle === null || anchorMessageId === null
        ? () => undefined
        : handle.store.subscribe(listener),
    [anchorMessageId, handle],
  );
  const getSnapshot = useCallback(
    () =>
      handle === null || anchorMessageId === null
        ? null
        : anchorTextIn(handle.store.getState().messages, anchorMessageId),
    [anchorMessageId, handle],
  );
  return useSyncExternalStore(subscribe, getSnapshot, () => null);
}

/** The bot message's text: a send's message, or a text block's text. */
export function anchorTextIn(
  messages: ReadonlyArray<OpenMessage>,
  anchorMessageId: string,
): string | null {
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const block = message.blocks.find(
      (candidate) => candidate.blockId === anchorMessageId,
    );
    if (block === undefined) continue;
    if (block.type === "text") return block.text;
    if (block.type === "tool_call") {
      return block.agentMessageSend?.message ?? null;
    }
    return null;
  }
  return null;
}
