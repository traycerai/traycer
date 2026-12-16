import { useCallback, useSyncExternalStore } from "react";
import type { OpenMessage } from "@traycer/protocol/persistence/epic/open-harness-records";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";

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
 * Whether the bot's chat open in this window holds the message a thread
 * branched from, by its id or a bubble's block id: an exact sighting, which
 * outranks any answer read from elsewhere. `false` for a fresh thread, and
 * whenever this window does not hold the bot's chat or that message.
 */
export function useThreadAnchorSeen(source: ThreadAnchorSource): boolean {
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
      handle !== null &&
      anchorMessageId !== null &&
      handle.store
        .getState()
        .messages.some((message) => holdsAnchor(message, anchorMessageId)),
    [anchorMessageId, handle],
  );
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

/** The anchor is this message: a person's message, or one of the bot's bubbles. */
function holdsAnchor(message: OpenMessage, anchorMessageId: string): boolean {
  if (message.messageId === anchorMessageId) return true;
  return (
    message.role === "assistant" &&
    message.blocks.some((block) => block.blockId === anchorMessageId)
  );
}

/**
 * The bot message's text: a send's message, a text block's text, or, for a
 * thread Cross Question started on a question, the question asked, one line
 * each.
 */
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
    if (block.type === "interview") {
      return interviewAnchorText(block.questions);
    }
    return null;
  }
  return null;
}

/** A question card's questions, one line each; `null` when none has text. */
export function interviewAnchorText(
  questions: ReadonlyArray<{ readonly question: string }>,
): string | null {
  const lines = questions
    .map((question) => question.question.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0);
  return lines.length === 0 ? null : lines.join("\n");
}
