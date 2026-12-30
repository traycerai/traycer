import { useCallback } from "react";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { courierPeerNameIn } from "@/components/courier/courier-peer-name";
import { makeAgentConversationTileRef } from "@/stores/epics/canvas/tile-schema/agent-conversation-tile";
import {
  useAgentConversationFocus,
  type ConversationReceipt,
} from "@/components/agent-conversation/agent-conversation-focus";

/**
 * Opens the tab of the conversation between chat `from` and chat `to` of task
 * `epicId`, or focuses it when it is open, at the message `messageId` (the
 * receiver's message id a line stands for) when one is known.
 */
export function useOpenAgentConversation(): (input: {
  readonly epicId: string;
  readonly from: string;
  readonly to: string;
  readonly messageId?: string | null;
  readonly receipt?: ConversationReceipt | null;
}) => void {
  const { openTile } = useEpicTileNavigation();
  const focus = useAgentConversationFocus((state) => state.focus);
  return useCallback(
    ({ epicId, from, to, messageId, receipt }) => {
      const ref = makeAgentConversationTileRef({
        epicId,
        fromChatId: from,
        toChatId: to,
        name: `${chatName(epicId, from)} ⇄ ${chatName(epicId, to)}`,
      });
      focus(ref.id, receipt ?? messageId ?? null);
      openTile(tileIntent(ref, { epicId }, "explicit", "direct_ui"), "user");
    },
    [focus, openTile],
  );
}

function chatName(epicId: string, chatId: string): string {
  const handle = getOpenEpicRegistry().peek(epicId);
  return courierPeerNameIn(handle?.store.getState() ?? null, chatId);
}
