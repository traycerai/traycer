import { shallow } from "zustand/shallow";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import type { LiveAssistantMessage } from "@/stores/chats/chat-session-store";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";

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
  before: LiveAssistantMessage | null,
  after: LiveAssistantMessage | null,
): boolean {
  if (!before || !after || before.blocks.length !== after.blocks.length)
    return false;
  return (
    shallow(
      {
        ...before,
        blocks: after.blocks,
        blocksVersion: after.blocksVersion,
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
  const projected = useStableValue(
    focused ? message : null,
    sameFocusedMessage,
  );
  return focused ? projected : message;
}
