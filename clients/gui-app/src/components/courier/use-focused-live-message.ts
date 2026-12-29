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

export type TurnDraft = ReadonlyMap<number, OpenAssistantMessage>;

interface MessageIndex {
  readonly messages: readonly OpenMessage[];
  readonly drafts: ReadonlyMap<string, TurnDraft>;
}

interface Publication {
  readonly messages: readonly OpenMessage[];
  readonly hiddenTurn: string | null;
  readonly update: TurnMessageUpdate | undefined;
}

interface HeldPublication extends Publication {
  readonly index: MessageIndex;
}

const NO_DRAFTS: ReadonlyMap<string, TurnDraft> = new Map();

function advanceIndex(held: HeldPublication, next: Publication): MessageIndex {
  const { messages, update, hiddenTurn } = next;
  const changed = new Map<string, Map<number, OpenAssistantMessage>>();
  const checkSlot = (slot: number) => {
    const before = held.messages[slot];
    const after = messages[slot];
    if (before === after) return true;
    if (
      before.role !== "assistant" ||
      after.role !== "assistant" ||
      after.turnId === null ||
      !sameFocusedMessage(before, after)
    )
      return false;
    if (after.turnId === hiddenTurn) return true;
    let draft = changed.get(after.turnId);
    if (!draft) {
      draft = new Map(held.index.drafts.get(after.turnId));
      changed.set(after.turnId, draft);
    }
    draft.set(slot, after);
    return true;
  };
  // Only the window can certify that no other slot changed, including
  // across publications that React skipped. On a switch compare identities
  // against the last publication, not the older transcript index.
  const sameRest =
    update?.rest &&
    update.turnId === held.update?.turnId &&
    update.rest === held.update.rest;
  const draftsOnly = sameRest
    ? update.indices.every(checkSlot)
    : messages.every((_, slot) => checkSlot(slot));
  if (!draftsOnly) return { messages, drafts: NO_DRAFTS };
  if (!changed.size) return held.index;
  return {
    messages: held.index.messages,
    drafts: new Map([...held.index.drafts, ...changed]),
  };
}

// Transcript-wide lookups don't consume draft words. Keep one index and
// replace only the drafts that changed since the last draw.
export function useMessageIndex(
  messages: readonly OpenMessage[],
  records: boolean,
  hiddenTurn: string | null,
  update: TurnMessageUpdate | undefined,
): MessageIndex {
  const [held, setHeld] = useState<HeldPublication | null>(null);
  if (!records) {
    if (held) setHeld(null);
    return { messages, drafts: NO_DRAFTS };
  }
  if (
    held?.messages === messages &&
    held.hiddenTurn === hiddenTurn &&
    held.update?.turnId === update?.turnId &&
    held.update?.rest === update?.rest
  )
    return held.index;
  const next = { messages, hiddenTurn, update };
  const index =
    held &&
    held.hiddenTurn === hiddenTurn &&
    held.messages.length === messages.length
      ? advanceIndex(held, next)
      : { messages, drafts: NO_DRAFTS };
  setHeld({ ...next, index });
  return index;
}
