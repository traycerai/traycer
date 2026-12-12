import { useCallback, useSyncExternalStore } from "react";
import type { OpenMessage } from "@traycer/protocol/persistence/epic/open-harness-records";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import {
  isTailHydrated,
  unhydratedRowCount,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

/** Where a thread branched from: its bot's chat and the message there. */
export interface ThreadAnchorSource {
  readonly taskId: string;
  readonly botChatId: string;
  readonly botHostId: string | null;
  /** `null` for a fresh thread, which has no anchor. */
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

/**
 * Whether the message a thread branched from is known to be gone from its
 * bot's chat: that conversation is open in this window with every row held,
 * and none of them is the anchor. `false` for a fresh thread, and whenever
 * this window cannot tell.
 */
export function useThreadAnchorRemoved(source: ThreadAnchorSource): boolean {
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
  const getSnapshot = useCallback(() => {
    if (handle === null || anchorMessageId === null) return false;
    const state = handle.store.getState();
    if (!state.snapshotLoaded) return false;
    if (!holdsWholeTranscript(state.transcriptWindow)) return false;
    return !state.messages.some((message) =>
      holdsAnchor(message, anchorMessageId),
    );
  }, [anchorMessageId, handle]);
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

/**
 * Every row of the transcript is held. Off the windowed line the window is
 * empty and the messages are the whole transcript.
 */
function holdsWholeTranscript(window: TranscriptWindow): boolean {
  return isTailHydrated(window) && unhydratedRowCount(window) === 0;
}

/** The anchor is this message: a person's message, or one of the bot's bubbles. */
function holdsAnchor(message: OpenMessage, anchorMessageId: string): boolean {
  if (message.messageId === anchorMessageId) return true;
  return (
    message.role === "assistant" &&
    message.blocks.some((block) => block.blockId === anchorMessageId)
  );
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
