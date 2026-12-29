import { useState } from "react";
import { shallow } from "zustand/shallow";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import type { LiveAssistantMessage } from "@/stores/chats/chat-session-store";
import type {
  OpenAssistantMessage,
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/persistence/epic/open-harness-records";

// The focused transcript omits streaming draft prose and reasoning. Retain
// the row until a block changes state or gains a visible stamp.
function sameDraft(before: OpenContentBlock, after: OpenContentBlock): boolean {
  if (before === after) return true;
  if (before.status !== "streaming" || after.status !== "streaming")
    return false;
  if (before.type === "reasoning" && after.type === "reasoning")
    return before.blockId === after.blockId;
  if (before.type !== "text" || after.type !== "text") return false;
  if (after.externalReply || after.providerNotice || after.browserSession)
    return false;
  return shallow(
    { ...before, text: after.text, timestamp: after.timestamp },
    after,
  );
}

function sameFocusedMessage(
  before: LiveAssistantMessage | OpenAssistantMessage | null,
  after: LiveAssistantMessage | OpenAssistantMessage | null,
): boolean {
  if (!before || !after || before.blocks.length !== after.blocks.length)
    return false;
  return (
    shallow(
      {
        ...before,
        blocks: after.blocks,
        ...("blocksVersion" in after
          ? { blocksVersion: after.blocksVersion }
          : {}),
        timestamp: after.timestamp,
      },
      after,
    ) && before.blocks.every((block, i) => sameDraft(block, after.blocks[i]))
  );
}

export function useFocusedLiveMessage(
  message: LiveAssistantMessage | null,
  focused: boolean,
): LiveAssistantMessage | null {
  const projected = useStableValue<LiveAssistantMessage | null>(
    focused ? message : null,
    sameFocusedMessage,
  );
  return focused ? projected : message;
}

export interface TurnMessageUpdate {
  readonly turnId: string;
  readonly rest?: object;
  readonly indices: readonly number[];
}

interface MessageIndex {
  readonly messages: readonly OpenMessage[];
  readonly turnId: string;
  readonly rest: object | undefined;
}

function sameTurnDraft(
  held: MessageIndex,
  messages: readonly OpenMessage[],
  update: TurnMessageUpdate | undefined,
): boolean {
  if (held.messages === messages) return true;
  if (held.messages.length !== messages.length) return false;
  const sameAt = (index: number) => {
    const a = held.messages[index];
    const b = messages[index];
    return (
      a === b ||
      (a.role === "assistant" &&
        b.role === "assistant" &&
        a.turnId === held.turnId &&
        sameFocusedMessage(a, b))
    );
  };
  // Only the window can certify that no other slot changed, including
  // across publications that React skipped.
  if (
    update?.rest &&
    update.turnId === held.turnId &&
    update.rest === held.rest
  )
    return update.indices.every(sameAt);
  return messages.every((_, i) => sameAt(i));
}

// Neither the other turns nor transcript-wide lookups consume draft tokens.
// The caller decides whether to show them on the changing turn itself.
export function useMessageIndex(
  messages: readonly OpenMessage[],
  turnId: string | null,
  update: TurnMessageUpdate | undefined,
): readonly OpenMessage[] {
  const [held, setHeld] = useState<MessageIndex | null>(null);
  if (turnId === null) {
    if (held) setHeld(null);
    return messages;
  }
  const indexed =
    held?.turnId === turnId && sameTurnDraft(held, messages, update)
      ? held.messages
      : messages;
  // Remember the window's first delta token even if the draft was hidden.
  const rest = update?.rest;
  if (
    held?.messages !== indexed ||
    held.turnId !== turnId ||
    held.rest !== rest
  )
    setHeld({ messages: indexed, turnId, rest });
  return indexed;
}
