import { useCallback, useMemo, useSyncExternalStore } from "react";
import { threadStartMessageIn } from "@traycer/protocol/host/epic/thread-start-message";
import type { ThreadStartMessage } from "@traycer/protocol/host/epic/thread-starts";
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

/** An anchor found in the bot's chat this window holds. */
export interface ThreadAnchorSighting {
  readonly seen: boolean;
  /** What it says, or `null` when it is not seen or has no text of its own. */
  readonly message: ThreadStartMessage | null;
}

/**
 * Whether the bot's chat open in this window holds the message a thread
 * branched from, by its id or a bubble's block id, and what it says: an exact
 * sighting, which outranks any answer read from elsewhere. Not seen for a
 * fresh thread, and whenever this window does not hold the bot's chat or that
 * message.
 */
export function useThreadAnchorSighting(
  source: ThreadAnchorSource,
): ThreadAnchorSighting {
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
        : (handle.store
            .getState()
            .messages.find((message) =>
              holdsAnchor(message, anchorMessageId),
            ) ?? null),
    [anchorMessageId, handle],
  );
  const holder = useSyncExternalStore(subscribe, getSnapshot, () => null);
  return useMemo(
    () => ({
      seen: holder !== null,
      message:
        holder === null || anchorMessageId === null
          ? null
          : threadStartMessageIn([holder], anchorMessageId),
    }),
    [anchorMessageId, holder],
  );
}

/** The anchor is this message: a person's message, or one of the bot's bubbles. */
function holdsAnchor(message: OpenMessage, anchorMessageId: string): boolean {
  if (message.messageId === anchorMessageId) return true;
  return (
    message.role === "assistant" &&
    message.blocks.some((block) => block.blockId === anchorMessageId)
  );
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
